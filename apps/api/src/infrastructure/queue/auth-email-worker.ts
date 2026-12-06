import { Worker } from "bullmq";
import { env } from "../../config/env.js";
import { deliverAuthEmail, type AuthEmailJob } from "../../application/services/auth-email-service.js";
import { logger } from "../logger/logger.js";

export function startAuthEmailWorker() {
  const url = new URL(env.REDIS_URL);
  const worker = new Worker<AuthEmailJob>("auth-email", job => deliverAuthEmail(job.data), {
    connection: { host: url.hostname, port: Number(url.port || 6379), username: url.username || undefined, password: url.password || undefined, maxRetriesPerRequest: null },
    concurrency: 2
  });
  worker.on("failed", job => logger.warn({ jobId: job?.id, attempts: job?.attemptsMade }, "Authentication email delivery failed; resend remains available"));
  worker.on("error", () => logger.error("Authentication email worker connection failed"));
  return worker;
}
