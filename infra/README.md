# Deploying BookStream to AWS

```
                 Route 53
        ┌───────────┴────────────┐
 app.<domain>                api.<domain>
      │                           │
  CloudFront                 ALB (HTTPS, ACM)
      │                           │
  S3 (private, OAC)        ECS Fargate: api-gateway
                                  │   Cloud Map DNS (*.bookstream.local)
               ┌──────────────┬───┴──────────┬──────────────┐
          auth-service    book-service   stream-service
               │            │      │           │
               └── Redis ───┘      └── Kafka ──┘        MongoDB Atlas, Cloudinary
```

- **Backend** (`infra/backend.yml`): VPC, ALB, ACM certificate, `api.<domain>` record, ECS cluster, 6 Fargate services (gateway, auth, book, stream, Redis, Kafka). Deploy it in the region closest to your MongoDB Atlas cluster.
- **Frontend** (`infra/frontend.yml`): private S3 bucket, CloudFront distribution, ACM certificate, `app.<domain>` record. Must be in **us-east-1**.
- **CI/CD**: GitHub Actions authenticates to AWS with OIDC (no stored access keys). Images go to ECR tagged with the commit SHA; CloudFormation rolls them out and the ECS circuit breaker rolls back failed deployments.

## 1. One-time AWS setup

You need the AWS CLI, an AWS account, and a domain with a **Route 53 public hosted zone**. Note its hosted zone ID (`Z…`).

### 1a. Application secret

Create one Secrets Manager secret holding every credential as JSON. Put the real values in a local file, create the secret, then delete the file. Never commit it.

```bash
cat > /tmp/bookstream-secret.json <<'EOF'
{
  "DATABASE_URL": "mongodb+srv://USER:PASSWORD@CLUSTER/DB",
  "REDIS_PASSWORD": "generate-a-long-random-string",
  "AUTH_JWT_SECRET": "generate-a-long-random-string",
  "GATEWAY_JWT_SECRET": "generate-a-long-random-string",
  "CLOUDINARY_NAME": "...",
  "CLOUDINARY_API_KEY": "...",
  "CLOUDINARY_API_SECRET": "...",
  "GOOGLE_CLIENT_ID": "",
  "GOOGLE_CLIENT_SECRET": ""
}
EOF
aws secretsmanager create-secret --region <BACKEND_REGION> \
  --name bookstream/prod --secret-string file:///tmp/bookstream-secret.json
rm /tmp/bookstream-secret.json
```

Copy the returned `ARN`. Generate random strings with `openssl rand -hex 32`.

**MongoDB Atlas network access:** Fargate tasks use changing public IPs, so allow `0.0.0.0/0` in Atlas Network Access (authentication still applies). For a fixed IP, add a NAT gateway with an Elastic IP (about $35/month extra).

### 1b. GitHub OIDC provider and deploy role

```bash
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com
```

Trust policy (`trust.json`). Only the `main` branch of your two repos can assume the role:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
      "StringLike": {
        "token.actions.githubusercontent.com:sub": [
          "repo:swapnith12/Paybook:ref:refs/heads/main",
          "repo:swapnith12/ebook-stream:ref:refs/heads/main"
        ]
      }
    }
  }]
}
```

```bash
aws iam create-role --role-name bookstream-github-deploy \
  --assume-role-policy-document file://trust.json
aws iam attach-role-policy --role-name bookstream-github-deploy \
  --policy-arn arn:aws:iam::aws:policy/PowerUserAccess
```

`PowerUserAccess` covers everything except IAM. The backend stack creates one IAM role (the ECS task execution role), so also add this inline policy:

```bash
aws iam put-role-policy --role-name bookstream-github-deploy --policy-name stack-iam \
  --policy-document '{
    "Version": "2012-10-17",
    "Statement": [{
      "Effect": "Allow",
      "Action": ["iam:CreateRole","iam:DeleteRole","iam:GetRole","iam:PassRole","iam:TagRole",
                 "iam:AttachRolePolicy","iam:DetachRolePolicy","iam:PutRolePolicy",
                 "iam:DeleteRolePolicy","iam:GetRolePolicy"],
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:role/bookstream-backend-*"
    }]
  }'
```

## 2. GitHub configuration

**Both repos** → Settings → Secrets and variables → Actions:

| Kind | Name | Example |
|---|---|---|
| Secret | `AWS_DEPLOY_ROLE_ARN` | `arn:aws:iam::<ACCOUNT_ID>:role/bookstream-github-deploy` |
| Variable | `API_DOMAIN` | `api.example.com` |

**Paybook** only:

| Variable | Example |
|---|---|
| `AWS_REGION` | Backend region, e.g. `ap-south-1` (match Atlas) |
| `APP_DOMAIN` | `app.example.com` |
| `HOSTED_ZONE_ID` | `Z0123456789ABC` |
| `APP_SECRET_ARN` | ARN from step 1a |
| `ENABLE_GOOGLE_LOGIN` | `false` (set `true` once Google keys are in the secret) |

**ebook-stream** only (from the frontend stack outputs, step 3):

| Variable | Example |
|---|---|
| `FRONTEND_S3_BUCKET` | `bookstream-frontend-<ACCOUNT_ID>` |
| `CLOUDFRONT_DISTRIBUTION_ID` | `E1ABC…` |

## 3. Deploy order

1. **Paybook → Actions → "Frontend infra" → Run workflow.** Takes about 5–15 minutes while CloudFront and certificate validation complete. Copy `BucketName` and `DistributionId` from the job summary into the ebook-stream variables.
2. **Push Paybook to `main`.** Runs type-check → build 4 images → push to ECR → deploy the backend stack → smoke test → 4-user load test. The first run creates the whole stack (about 15–20 minutes).
3. **Push ebook-stream to `main`.** Runs test → build → S3 sync → CloudFront invalidation.
4. Open `https://app.<domain>` and log in (demo accounts are on while `EnableDummyLogin=true`).
5. Upload at least one book as admin. The benchmark needs a non-empty catalog.

After that, every push to `main` redeploys only through CI.

## 4. Proving p95 (cached vs direct)

The book service exposes the same data two ways, both through the gateway:

| Endpoint | Path |
|---|---|
| `GET /api/v1/books/allBooks`, `GET /api/v1/books/:id` | Redis cache-aside (`X-Cache: HIT`/`MISS`); Kafka `book-catalog-events` re-warms the cache after every upload/update/delete |
| `GET /api/v1/books/direct/allBooks`, `GET /api/v1/books/direct/:id` | MongoDB only. No Redis, no Kafka (`X-Cache: NONE`) |

Ways to measure:

- **GitHub Actions → "Benchmark p95" → Run workflow** (4 users × 100 iterations). The p50/p95/p99 table lands in the job summary and as a downloadable artifact. This is your reproducible evidence.
- **Locally:** `node benchmark/p95.mjs --base https://api.<domain> --users 4 --iterations 100`
- **Postman:** import `benchmark/bookstream-p95.postman_collection.json`, set `baseUrl` and `bookId`, and run the collection with 101 iterations. The last iteration prints p50/p95/p99 per request. For 4 concurrent users, use Postman's Performance tab with 4 virtual users.

Quote the numbers the run actually produces. Latency depends on how far the ECS region is from Atlas and from where you run the test.

## 5. Cost and teardown

Approximate, us-east-1 / ap-south-1 pricing, running 24×7:

| Item | ≈ per month |
|---|---|
| Fargate: 5 × (0.25 vCPU, 0.5 GB) + Kafka (0.5 vCPU, 1 GB) | $65 |
| Application Load Balancer | $18 |
| Public IPv4 addresses (6 tasks + ALB) | $30 |
| Route 53 zone, CloudFront, S3, Secrets Manager, logs | $2–3 |
| **Total** | **≈ $115** |

Delete everything when you've captured your results:

```bash
aws cloudformation delete-stack --stack-name bookstream-backend --region <BACKEND_REGION>
aws s3 rm s3://bookstream-frontend-<ACCOUNT_ID> --recursive
aws cloudformation delete-stack --stack-name bookstream-frontend --region us-east-1
# ECR repositories (bookstream/*) are created by CI and are not part of the stacks:
for r in api-gateway auth-service book-service stream-service; do
  aws ecr delete-repository --repository-name bookstream/$r --force --region <BACKEND_REGION>; done
```

Redis and Kafka run as single containers with no persistent storage, which is fine for a demo: a restart clears cached books (re-filled on the next read) and logs users out. For production, point `REDIS_HOST` at ElastiCache and `KAFKA_BROKER` at Amazon MSK.
