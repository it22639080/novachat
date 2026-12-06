import { Redis } from "ioredis";
import { env } from "../../config/env.js";
import { serviceUnavailable } from "../../shared/errors/app-error.js";
import { logger } from "../logger/logger.js";

let client: Redis | undefined;
let connecting: Promise<void> | undefined;

// BullMQ needs unlimited Redis retries. Session ownership needs bounded commands:
// a queued heartbeat must never block socket cleanup throughout a Redis outage.
export async function getWhatsAppWebLeaseClient() {
  if (!client) {
    client = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 5_000,
      commandTimeout: 5_000,
      autoResendUnfulfilledCommands: false
    });
    client.on("error", () => logger.warn("WhatsApp Web ownership connection is unavailable; sessions will recover when Redis is ready"));
  }
  const active = client;
  if (active.status === "wait" && !connecting) {
    connecting = active.connect().finally(() => { connecting = undefined; });
  }
  if (connecting) await connecting;
  if (active.status !== "ready") {
    throw serviceUnavailable("WHATSAPP_WEB_LEASE_UNAVAILABLE", "WhatsApp connection recovery is waiting for Redis.");
  }
  return active;
}

export function closeWhatsAppWebLeaseClient() {
  client?.disconnect();
  client = undefined;
  connecting = undefined;
}
