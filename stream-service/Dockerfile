# ---- build: install all deps, generate the Linux Prisma engine, compile TS ----
FROM node:22-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# prisma generate only needs a syntactically valid URL; the real one comes from ECS secrets.
RUN DATABASE_URL="mongodb://build-placeholder:27017/db" npx prisma generate  && npx tsc -p .  && cp src/generated/prisma/*.node dist/generated/prisma/  && npm prune --omit=dev

# ---- runtime: compiled JS + production deps only ----
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production PORT=3003 KAFKAJS_NO_PARTITIONER_WARNING=1
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3003
CMD ["node", "dist/app.js"]
