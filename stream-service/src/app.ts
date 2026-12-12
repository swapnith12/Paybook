import "dotenv/config";
import express from "express";
import bookRoutes from "./routes/stream.route";
import kafka from "./config/kafka";

const app = express();

app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use("/api/v1/stream", bookRoutes);

const PORT = Number(process.env.PORT) || 3003;

app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
});

/**
 * Streaming does not depend on Kafka (events are fire-and-forget), so start
 * serving immediately and keep retrying the broker in the background.
 */
const connectKafka = async (attempt = 1): Promise<void> => {
  try {
    await kafka.connectProducer();
  } catch (err) {
    const delay = Math.min(attempt * 2000, 30_000);
    console.warn(`Kafka not ready (${(err as Error).message}), retry in ${delay}ms`);
    setTimeout(() => void connectKafka(attempt + 1), delay);
  }
};
void connectKafka();
