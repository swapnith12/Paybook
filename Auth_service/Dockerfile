# Auth is an ESM project (NodeNext, .js import specifiers) that runs on tsx,
# the same runtime as `npm run dev`, so the image runs the TypeScript directly.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN DATABASE_URL="mongodb://build-placeholder:27017/db" npx prisma generate
ENV NODE_ENV=production PORT=3001
USER node
EXPOSE 3001
CMD ["node", "--import", "tsx", "src/index.ts"]
