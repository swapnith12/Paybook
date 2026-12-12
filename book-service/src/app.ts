import "dotenv/config";
import express from "express";
import cors from "cors";
import router from "./routes/book.routes";
import redis from "./config/redis";
import { startKafka, stopKafka } from "./config/kafka";
import { warmFromEvent } from "./cache/bookCache";

const PORT = Number(process.env.PORT) || 3002;

const app = express();
app.use(express.json());
app.use(cors());

app.get("/health", (_req, res) => {
  res.json({ status: "ok", redis: redis.status });
});

app.use("/api/v1/books", router);

const server = app.listen(PORT, () => {
  console.log(`Server now listening at http://localhost:${PORT}`);
});

// Kafka connects in the background; the API serves (uncached-warm) meanwhile.
void startKafka(warmFromEvent);

const shutdown = async () => {
  server.close();
  await stopKafka();
  redis.disconnect();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
