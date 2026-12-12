import "dotenv/config";
import { Kafka, logLevel, type Consumer, type Producer } from "kafkajs";

export const CATALOG_TOPIC = "book-catalog-events";

export type CatalogEvent = {
  type: "BOOK_CREATED" | "BOOK_UPDATED" | "BOOK_DELETED";
  bookId: string;
  timestamp: number;
};

const kafka = new Kafka({
  clientId: "book-service",
  brokers: (process.env.KAFKA_BROKER || "localhost:9092").split(","),
  // kafkajs logs every reconnect attempt at ERROR; startKafka() logs one line per retry instead.
  logLevel: logLevel.NOTHING,
});

const describe = (err: unknown) => {
  const e = err as Error & { code?: string; cause?: Error };
  return e.message || e.code || e.cause?.message || e.name || "unknown error";
};

const producer: Producer = kafka.producer({ allowAutoTopicCreation: true });
let consumer: Consumer | null = null;
let producerReady = false;

/**
 * Publish without blocking or failing the HTTP request. Cache invalidation
 * already happened synchronously; the event only drives cache re-warming.
 */
export function publishCatalogEvent(event: CatalogEvent): void {
  if (!producerReady) return;
  producer
    .send({
      topic: CATALOG_TOPIC,
      messages: [{ key: event.bookId, value: JSON.stringify(event) }],
    })
    .catch((err: unknown) => console.warn("[book-service] Kafka publish failed:", describe(err)));
}

/**
 * Connect producer + consumer in the background, retrying until the broker
 * is reachable. The HTTP server starts without waiting for Kafka.
 */
export async function startKafka(onEvent: (event: CatalogEvent) => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await producer.connect();
      producerReady = true;

      consumer = kafka.consumer({ groupId: "book-service-cache-warmer" });
      await consumer.connect();
      await consumer.subscribe({ topic: CATALOG_TOPIC, fromBeginning: false });
      await consumer.run({
        eachMessage: async ({ message }) => {
          if (!message.value) return;
          try {
            await onEvent(JSON.parse(message.value.toString()) as CatalogEvent);
          } catch (err) {
            console.warn("[book-service] Cache warm failed:", (err as Error).message);
          }
        },
      });

      console.log("[book-service] Kafka producer + cache-warmer consumer connected");
      return;
    } catch (err) {
      producerReady = false;
      const delay = Math.min(attempt * 2000, 30_000);
      console.warn(`[book-service] Kafka not ready (${describe(err)}), retry in ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

export async function stopKafka(): Promise<void> {
  await Promise.allSettled([producer.disconnect(), consumer?.disconnect()]);
}
