# BookStream backend

Microservices backend for **BookStream**, an online e-book library where readers browse a catalog and read PDFs in the browser, and admins upload and manage books.

Four Node.js/TypeScript services sit behind an API gateway. They use Redis for sessions and caching and Kafka for events. The stack is containerized with Docker and deployed to AWS ECS Fargate by GitHub Actions.

Frontend: [swapnith12/ebook-stream](https://github.com/swapnith12/ebook-stream)

## Architecture

```mermaid
flowchart LR
    U([Browser]) -->|app.domain| CF[CloudFront] --> S3[(S3<br/>React build)]
    U -->|api.domain| R53[Route 53] --> ALB[Application<br/>Load Balancer]
    ALB --> GW[api-gateway<br/>:3000]

    subgraph ECS[ECS Fargate cluster]
        GW --> AUTH[auth-service<br/>:3001]
        GW --> BOOK[book-service<br/>:3002]
        GW --> STREAM[stream-service<br/>:3003]
        REDIS[(Redis)]
        KAFKA[[Kafka]]
    end

    GW -. session lookup .-> REDIS
    AUTH -. sessions .-> REDIS
    BOOK -. catalog cache .-> REDIS
    BOOK -- book-catalog-events --> KAFKA
    KAFKA -- cache re-warm --> BOOK
    STREAM -- book-events --> KAFKA

    AUTH --> MONGO[(MongoDB Atlas)]
    BOOK --> MONGO
    STREAM --> MONGO
    BOOK --> CLD[(Cloudinary<br/>PDF storage)]
    STREAM --> CLD
```

| Service | Port | Responsibility |
|---|---|---|
| **api-gateway** | 3000 | Single entry point. Routes `/api/v1/*` to services, checks the session cookie against Redis, enforces admin-only writes, rate-limits per client IP. |
| **auth-service** | 3001 | Login (email/password demo accounts and Google OAuth), logout, `/me`, promote to admin. Sessions live in Redis as an httpOnly `sessionId` cookie. |
| **book-service** | 3002 | Book catalog CRUD. PDFs are uploaded to Cloudinary; metadata is stored in MongoDB. Reads go through a Redis cache that Kafka events keep warm. |
| **stream-service** | 3003 | Streams PDFs to the reader with HTTP `Range` support (page-by-page loading) and publishes a `BOOK_STREAM` event to Kafka for each read. |

**Tech stack:** Node.js 22, TypeScript, Express 5, Prisma (MongoDB), Redis (ioredis), Kafka (kafkajs), Passport, Cloudinary, Docker, AWS (ECS Fargate, ECR, ALB, Route 53, ACM, Cloud Map, Secrets Manager, S3, CloudFront), CloudFormation, GitHub Actions.

## Caching and events

The book catalog is the most frequently read data, so `book-service` caches it with the **cache-aside** pattern:

1. **Read:** `GET /books/allBooks` or `/books/:id` checks Redis first. On a hit, it returns the stored JSON without touching MongoDB. On a miss, it loads from MongoDB and caches the result for 5 minutes.
2. **Write:** an upload, update or delete removes the affected keys from Redis before responding, so no request can read stale data. It then publishes a `BOOK_CREATED`, `BOOK_UPDATED` or `BOOK_DELETED` event to the `book-catalog-events` topic.
3. **Re-warm:** a Kafka consumer in `book-service` rebuilds the cache entries from that event, so the first read after a write is still a cache hit. The write request doesn't wait for it.
4. **Failure handling:** if Redis or Kafka is down, requests fall back to MongoDB, and the service keeps reconnecting in the background.

Every catalog response carries `X-Cache: HIT | MISS | BYPASS` and a `Server-Timing` header, so you can see which path served it in Postman or browser dev tools.

## Measuring the cache: p95 benchmark

To measure what the cache is worth, `book-service` also exposes the same data **without Redis or Kafka**:

| Cached (Redis + Kafka) | Direct (MongoDB only) |
|---|---|
| `GET /api/v1/books/allBooks` | `GET /api/v1/books/direct/allBooks` |
| `GET /api/v1/books/:id` | `GET /api/v1/books/direct/:id` |

Both variants run identical queries and return identical payloads. [`benchmark/p95.mjs`](benchmark/p95.mjs) simulates concurrent users who call both variants in random order on every iteration, so network conditions affect them equally. It reports p50, p95 and p99 latency, measured to the last byte as a client sees it.

```bash
node benchmark/p95.mjs --base https://api.<your-domain> --users 4 --iterations 100
```

The run writes JSON and Markdown reports to `benchmark/results/`. It refuses to report if the cached route never served a cache hit, because the comparison would be meaningless.

Other ways to run it:

- **GitHub Actions:** the *Benchmark p95* workflow (run it from the Actions tab). The results table goes into the job summary and is attached as an artifact.
- **After every deploy:** the CI pipeline runs the benchmark with 4 concurrent users as a load test.
- **Postman:** import [`benchmark/bookstream-p95.postman_collection.json`](benchmark/bookstream-p95.postman_collection.json) and run it in the Collection Runner. The last iteration prints p50, p95 and p99 per request.

## API reference

All routes go through the gateway at `/api/v1`.

| Method | Path | Access | Description |
|---|---|---|---|
| POST | `/auth/login` | public | Email/password login, sets the `sessionId` cookie |
| GET | `/auth/google` | public | Start Google OAuth |
| GET | `/auth/me` | session | Current user |
| POST | `/auth/logout` | session | Destroy the session |
| POST | `/auth/makeAdmin` | session | Promote a user to admin |
| GET | `/books/allBooks` | public | Catalog (cached) |
| GET | `/books/:id` | public | One book (cached) |
| GET | `/books/direct/allBooks` | public | Catalog straight from MongoDB (benchmark baseline) |
| GET | `/books/direct/:id` | public | One book straight from MongoDB (benchmark baseline) |
| POST | `/books/upload` | admin | Multipart upload: `file` (PDF, max 100 MB), `title`, optional metadata |
| PUT | `/books/update/:id` | admin | Update metadata and optionally replace the file |
| DELETE | `/books/delete/:id` | admin | Delete the book and its Cloudinary asset |
| GET | `/stream/:id` | session | Stream the PDF (supports `Range`) |
| GET | `/health` | public | Gateway health check |

## Running locally

**Requirements:** Node.js 22, Docker, a MongoDB connection string (for example a free Atlas cluster) and a Cloudinary account.

1. Create the env files. Each service reads its own `.env`; see `api-gateway/.env.example` for the gateway's variables. The root `.env` holds `REDIS_PASSWORD`, and that same value must appear in the gateway, auth and book `.env` files.

2. **Option A: everything in Docker** (the same images that run on ECS):

   ```bash
   docker compose --profile apps up --build
   ```

   **Option B: infrastructure in Docker, services with hot reload:**

   ```bash
   docker compose up -d            # Redis, Kafka, ZooKeeper
   cd api-gateway    && npm i && npm run dev
   cd Auth_service   && npm i && npm run dev
   cd book-service   && npm i && npm run dev
   cd stream-service && npm i && npm run dev
   ```

3. The gateway is at `http://localhost:3000`. Run the [frontend](https://github.com/swapnith12/ebook-stream) with `npm run dev`; it proxies `/api` to the gateway.

Development login accounts are `user@example.com` / `user123` (reader) and `admin@example.com` / `admin123` (admin). Turn them off with `ENABLE_DUMMY_LOGIN=false`.

## Deployment (AWS)

Infrastructure is defined as code in [`infra/`](infra/):

| Stack | What it creates |
|---|---|
| [`backend.yml`](infra/backend.yml) | VPC, ALB with an HTTPS certificate, `api.<domain>` DNS record, ECS cluster with 6 Fargate services (gateway, auth, book, stream, Redis, Kafka), Cloud Map DNS for service discovery, secrets from Secrets Manager |
| [`frontend.yml`](infra/frontend.yml) | Private S3 bucket, CloudFront distribution, certificate, `app.<domain>` DNS record |

**CI/CD** ([`.github/workflows/`](.github/workflows/)): every pull request is type-checked and builds all four Docker images. Every push to `main` then:

1. Pushes the images to ECR, tagged with the commit SHA.
2. Deploys the CloudFormation stack. ECS rolls out the new tasks and automatically rolls back any service whose new version fails its health check.
3. Runs a smoke test through Route 53, the ALB and the gateway, then a load test with 4 concurrent users.

GitHub Actions signs in to AWS with OIDC, so no AWS access keys are stored in GitHub.

The one-time setup (secret, IAM role, repo variables), deploy order, costs and teardown are in [`infra/README.md`](infra/README.md).

## Project structure

```
api-gateway/        Express gateway: proxy, session auth, rate limiting
Auth_service/       Login, Google OAuth, Redis sessions
book-service/       Catalog CRUD, Redis cache, Kafka producer + cache-warming consumer
stream-service/     PDF range streaming, Kafka analytics events
benchmark/          p95 benchmark script and Postman collection
infra/              CloudFormation stacks and deployment guide
docker-compose.yml  Local Redis + Kafka (+ all services with --profile apps)
```

## License

[MIT](LICENSE)
