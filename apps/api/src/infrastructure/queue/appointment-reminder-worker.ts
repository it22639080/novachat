import { Worker } from "bullmq";
import { env } from "../../config/env.js";
import { AppointmentReminderService } from "../../application/services/appointment-reminder-service.js";
import { appointmentReminderQueue } from "./queue.js";
import { logger } from "../logger/logger.js";

export async function scheduleAppointmentReminderScan() {
  await appointmentReminderQueue.add("scan", {}, { jobId: "scan-due", repeat: { every: 60_000 } });
  await appointmentReminderQueue.add("scan", {}, { jobId: `startup-${Date.now()}` });
}

export function startAppointmentReminderWorker() {
  const url = new URL(env.REDIS_URL);
  const worker = new Worker("appointment-reminder", () => new AppointmentReminderService().scan(), {
    connection: { host: url.hostname, port: Number(url.port || 6379), username: url.username || undefined, password: url.password || undefined, maxRetriesPerRequest: null }, concurrency: 1
  });
  worker.on("failed", job => logger.error({ jobId: job?.id }, "Appointment reminder scan failed; it will retry."));
  worker.on("error", () => logger.error("Appointment reminder queue connection failed."));
  return worker;
}
