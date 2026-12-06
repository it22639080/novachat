import { Worker } from "bullmq";
import { env } from "../../config/env.js";
import { WebPushService, pushConfigured } from "../../application/services/web-push-service.js";
import { webPushQueue } from "./queue.js";
import { logger } from "../logger/logger.js";

export async function scheduleWebPushScan() {
  if (!pushConfigured()) return;
  await webPushQueue.add("scan", {}, { jobId: "scan-notifications", repeat: { every: 15_000 } });
}
export function startWebPushWorker() {
  const url = new URL(env.REDIS_URL);
  const worker = new Worker("web-push", () => new WebPushService().scan(), {
    connection: { host: url.hostname, port: Number(url.port || 6379), username: url.username || undefined, password: url.password || undefined, maxRetriesPerRequest: null }, concurrency: 1
  });
  worker.on("failed", () => logger.error("Phone notification scan failed; it will retry."));
  worker.on("error", () => logger.error("Phone notification worker connection failed."));
  return worker;
}
