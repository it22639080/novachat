import { prisma } from "@novachat/database";
import { env } from "./config/env.js";
import { logger } from "./infrastructure/logger/logger.js";
import { startCampaignWorker } from "./infrastructure/queue/campaign-worker.js";
import { scheduleAppointmentReminderScan, startAppointmentReminderWorker } from "./infrastructure/queue/appointment-reminder-worker.js";
import { startAuthEmailWorker } from "./infrastructure/queue/auth-email-worker.js";
import { scheduleWebPushScan, startWebPushWorker } from "./infrastructure/queue/web-push-worker.js";
import { requeuePendingKnowledgeDocuments, startKnowledgeWorker } from "./infrastructure/queue/knowledge-worker.js";
import { closeQueues } from "./infrastructure/queue/queue.js";
import { scheduleUsageJobs, startUsageWorker } from "./infrastructure/queue/usage-worker.js";
import { startWhatsAppOutboundWorker } from "./infrastructure/queue/whatsapp-outbound-worker.js";
import { waitForDatabase, waitForRedis } from "./infrastructure/startup/startup-checks.js";
import { whatsAppWebSessionManager } from "./infrastructure/whatsapp-web/whatsapp-web-session-manager.js";

async function bootstrapWorker() {
  await waitForDatabase();
  await waitForRedis();

  const workers: Array<{ close: () => Promise<void> }> = [
    startKnowledgeWorker(),
    startUsageWorker(),
    startCampaignWorker(),
    startAuthEmailWorker(),
    startWebPushWorker(),
    startAppointmentReminderWorker(),
  ];
  if (env.ENABLE_EXPERIMENTAL_WHATSAPP_WEB) {
    logger.info("WhatsApp Web outbound queue is owned by the API process while experimental sessions are enabled");
  } else {
    workers.push(startWhatsAppOutboundWorker());
  }
  let isShuttingDown = false;

  async function shutdown(signal: NodeJS.Signals) {
    if (isShuttingDown) {
      return;
    }

    isShuttingDown = true;
    logger.info({ signal }, "NovaChat worker shutting down");
    await Promise.all(workers.map((worker) => worker.close()));
    await whatsAppWebSessionManager.shutdown();
    await closeQueues();
    await prisma.$disconnect();
    logger.info("NovaChat worker shutdown complete");
  }

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM").then(() => process.exit(0)).catch((error) => {
      logger.error({ err: error }, "NovaChat worker shutdown failed");
      process.exit(1);
    });
  });

  process.once("SIGINT", () => {
    void shutdown("SIGINT").then(() => process.exit(0)).catch((error) => {
      logger.error({ err: error }, "NovaChat worker shutdown failed");
      process.exit(1);
    });
  });

  await scheduleUsageJobs();
  await scheduleAppointmentReminderScan();
  await scheduleWebPushScan();
  await requeuePendingKnowledgeDocuments();
  if (!env.ENABLE_EXPERIMENTAL_WHATSAPP_WEB) {
    await whatsAppWebSessionManager.restoreEligibleSessions();
  }

  logger.info("NovaChat worker started");
  logger.info("Usage reset jobs scheduled: monthly usage reset and daily AI cost reset");
}

void bootstrapWorker().catch((error) => {
  logger.fatal({ err: error }, "NovaChat worker failed to start");
  process.exit(1);
});
