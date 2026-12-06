import { randomUUID } from "node:crypto";
import { fetchPublicAttachment } from "../http/public-attachment.js";
import type { OutboundMedia } from "../../application/whatsapp/whatsapp-provider.js";
import { Prisma, prisma } from "@novachat/database";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  extractMessageContent,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  type ConnectionState,
  type WAMessage,
  type WASocket
} from "@whiskeysockets/baileys";
import { env } from "../../config/env.js";
import { AiAssistantEngineService } from "../../application/services/ai-assistant-engine-service.js";
import { MessageProcessingService } from "../../application/services/message-processing-service.js";
import { UsageService } from "../../application/services/usage-service.js";
import { AppError, badRequest, notFound, serviceUnavailable } from "../../shared/errors/app-error.js";
import { logger } from "../logger/logger.js";
import { publishTenantEvent, publishTenantUserEvent } from "../realtime/realtime.js";
import { redisConnection } from "../redis/redis.js";
import { WhatsAppWebAuthStore } from "./whatsapp-web-auth-store.js";
import { closeWhatsAppWebLeaseClient, getWhatsAppWebLeaseClient } from "./whatsapp-web-lease-client.js";

type ManagedSession = {
  tenantId: string;
  connectionId: string;
  ownerUserId: string | undefined;
  socket: WASocket;
  authStore: WhatsAppWebAuthStore;
  leaseToken: string;
  reconnectAttempts: number;
  heartbeat?: NodeJS.Timeout;
  heartbeatPending: boolean;
  phase: "connecting" | "qr" | "open";
  phaseStartedAt: number;
  shuttingDown: boolean;
};

type ConnectInput = { tenantId: string; connectionId: string; userId?: string; automatic?: boolean; reconnectAttempts?: number };

type IncomingWebMessage = {
  externalMessageId: string;
  remoteJid: string;
  senderPhone: string;
  text: string;
  timestamp: Date;
};

const instanceId = `${process.env.RAILWAY_DEPLOYMENT_ID ?? "local"}:${process.pid}:${randomUUID()}`;
const messageProcessingService = new MessageProcessingService();
const aiAssistantEngineService = new AiAssistantEngineService();
const usageService = new UsageService();

function lockKey(connectionId: string) {
  return `whatsapp-web:session-lock:${connectionId}`;
}

function messageLockKey(connectionId: string, messageId: string) {
  return `whatsapp-web:message:${connectionId}:${messageId}`;
}

function rateLimitKey(tenantId: string, connectionId: string) {
  const minute = Math.floor(Date.now() / 60_000);
  return `whatsapp-web:send-rate:${tenantId}:${connectionId}:${minute}`;
}

function normalizePhone(value: string) {
  return value.replace(/@s\.whatsapp\.net$/i, "").replace(/[^\d+]/g, "");
}

function recipientJid(recipient: string) {
  if (recipient.includes("@")) {
    return recipient;
  }

  return `${normalizePhone(recipient)}@s.whatsapp.net`;
}

function maskRecipient(value: string) {
  const normalized = normalizePhone(value);
  if (normalized.length <= 4) {
    return "****";
  }

  return `${"*".repeat(Math.max(normalized.length - 4, 0))}${normalized.slice(-4)}`;
}

function extractText(message: WAMessage) {
  const content = extractMessageContent(message.message);
  if (!content) return null;

  return (
    content.conversation ??
    content.extendedTextMessage?.text ??
    content.imageMessage?.caption ??
    content.videoMessage?.caption ??
    null
  );
}

function shouldIgnoreMessage(message: WAMessage) {
  return Boolean(getMessageIgnoreReason(message));
}

function getMessageIgnoreReason(message: WAMessage) {
  const remoteJid = message.key.remoteJid ?? "";

  if (message.key.fromMe) return "from_self";
  if (!remoteJid) return "missing_remote_jid";
  if (remoteJid === "status@broadcast") return "status_broadcast";
  if (remoteJid.endsWith("@g.us")) return "group_message";
  if (remoteJid.endsWith("@newsletter")) return "newsletter_message";
  if (remoteJid.includes("broadcast")) return "broadcast_message";
  if (message.messageStubType) return "system_message";
  if (!message.message) return "empty_message";

  return null;
}

function statusFromDisconnectCode(code: number | undefined) {
  if (code === DisconnectReason.loggedOut) return "SESSION_EXPIRED";
  if (code === DisconnectReason.badSession || code === DisconnectReason.forbidden || code === DisconnectReason.multideviceMismatch) return "AUTH_FAILURE";
  if (code === DisconnectReason.connectionReplaced) return "ERROR";
  return "RECONNECTING";
}

function safeErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "WhatsApp Web provider failed";
}

export class WhatsAppWebSessionManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private readonly authStores = new Map<string, WhatsAppWebAuthStore>();
  private readonly operations = new Map<string, Promise<void>>();
  private readonly reconnectTimers = new Map<string, NodeJS.Timeout>();
  private restoreRetryTimer: NodeJS.Timeout | undefined;
  private shuttingDown = false;
  private versionCache: { version: [number, number, number]; expiresAt: number } | undefined;
  private versionRequest: Promise<[number, number, number]> | undefined;

  async getOrCreateTenantSession(tenantId: string) {
    const existing = await prisma.whatsAppWebSession.findFirst({
      where: { tenantId, deletedAt: null },
      orderBy: { createdAt: "desc" }
    });

    if (existing) return existing;

    return prisma.whatsAppWebSession.create({
      data: {
        tenantId,
        status: "DISCONNECTED",
        explicitDisconnect: true
      }
    });
  }

  async connect(input: ConnectInput) {
    return this.exclusive(input.connectionId, () => this.connectSession(input));
  }

  private async connectSession(input: ConnectInput) {
    this.assertEnabled();
    if (this.shuttingDown) return;

    const persisted = await prisma.whatsAppWebSession.findFirst({
      where: { id: input.connectionId, tenantId: input.tenantId, deletedAt: null }
    });
    if (!persisted) throw notFound("WhatsApp Web session not found");
    if (input.automatic && (persisted.explicitDisconnect || ["SESSION_EXPIRED", "AUTH_FAILURE"].includes(persisted.status))) {
      this.cancelReconnect(input.connectionId);
      return;
    }

    if (this.sessions.has(input.connectionId)) {
      return;
    }

    if (this.sessions.size >= env.WHATSAPP_WEB_MAX_SESSIONS_PER_INSTANCE) {
      throw serviceUnavailable(
        "WHATSAPP_WEB_SESSION_LIMIT",
        "This API instance reached its local WhatsApp Web session limit."
      );
    }

    const leaseToken = `${instanceId}:${randomUUID()}`;
    const leaseClient = await getWhatsAppWebLeaseClient();
    const lockAcquired = await leaseClient.set(lockKey(input.connectionId), leaseToken, "EX", 90, "NX");
    if (lockAcquired !== "OK") {
      throw serviceUnavailable("WHATSAPP_WEB_SESSION_LOCKED", "This WhatsApp Web session is already running.");
    }

    this.cancelReconnect(input.connectionId);
    try {
      await prisma.whatsAppWebSession.updateMany({
        where: { id: input.connectionId, tenantId: input.tenantId, deletedAt: null },
        data: {
          status: "INITIALIZING",
          explicitDisconnect: false,
          connectedInstanceId: instanceId,
          failureReason: null
        }
      });

      const authStore = this.authStores.get(input.connectionId) ?? await WhatsAppWebAuthStore.create(input.tenantId, input.connectionId, instanceId);
      this.authStores.set(input.connectionId, authStore);
      await authStore.flush();
      const version = await this.getSocketVersion();

      const socket = makeWASocket({
        auth: authStore.authenticationState,
        browser: Browsers.appropriate("NovaChat AI"),
        printQRInTerminal: false,
        syncFullHistory: false,
        markOnlineOnConnect: false,
        keepAliveIntervalMs: 30_000,
        connectTimeoutMs: 20_000,
        version,
        logger: logger.child({ provider: "whatsapp-web-experimental" }) as never
      });

      const managed: ManagedSession = {
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        ownerUserId: input.userId,
        socket,
        authStore,
        leaseToken,
        reconnectAttempts: input.automatic ? Math.max(input.reconnectAttempts ?? 0, persisted.reconnectAttempts) : 0,
        heartbeatPending: false,
        phase: "connecting",
        phaseStartedAt: Date.now(),
        shuttingDown: false
      };

      this.sessions.set(input.connectionId, managed);
      this.startHeartbeat(managed);

      socket.ev.on("creds.update", (update) => {
        void authStore.updateCredentials(update).catch((error) => {
          logger.error({ err: error, tenantId: input.tenantId, connectionId: input.connectionId }, "Failed to persist WhatsApp Web credentials");
        });
      });

      socket.ev.on("connection.update", (update) => {
        void this.exclusive(input.connectionId, () => this.handleConnectionUpdate(managed, update)).catch((error) => {
          logger.error({ err: error, tenantId: input.tenantId, connectionId: input.connectionId }, "WhatsApp Web connection update failed");
        });
      });

      socket.ev.on("messages.upsert", (event) => {
        if (managed.shuttingDown || this.sessions.get(input.connectionId) !== managed) return;
        void Promise.all(event.messages.map((message) => this.handleIncomingMessage(managed, message))).catch((error) => {
          logger.error({ err: error, tenantId: input.tenantId, connectionId: input.connectionId }, "WhatsApp Web incoming message failed");
        });
      });
    } catch (error) {
      await this.releaseLease(input.connectionId, leaseToken).catch(() => undefined);
      await this.updateStatus(input.tenantId, input.connectionId, "RECONNECTING", safeErrorMessage(error)).catch(() => undefined);
      this.scheduleReconnect(input, (input.reconnectAttempts ?? persisted.reconnectAttempts) + 1);
      throw error;
    }
  }

  async reconnect(input: { tenantId: string; connectionId: string; userId?: string }) {
    await this.exclusive(input.connectionId, async () => {
      await this.disconnectSession({ ...input, preserveExplicitDisconnect: true });
      await this.connectSession(input);
    });
  }

  async disconnect(input: {
    tenantId: string;
    connectionId: string;
    deleteSession?: boolean;
    preserveExplicitDisconnect?: boolean;
  }) {
    return this.exclusive(input.connectionId, () => this.disconnectSession(input));
  }

  private async disconnectSession(input: {
    tenantId: string;
    connectionId: string;
    deleteSession?: boolean;
    preserveExplicitDisconnect?: boolean;
  }) {
    const managed = this.sessions.get(input.connectionId);
    if (managed && managed.tenantId !== input.tenantId) throw notFound("WhatsApp Web session not found");
    this.cancelReconnect(input.connectionId);
    if (managed) {
      this.detachSocket(managed);
      try {
        if (input.deleteSession) {
          await managed.socket.logout().catch(() => undefined);
          await managed.authStore.delete();
        } else {
          managed.socket.end(undefined);
          await managed.authStore.flush().then(() => {
            this.authStores.delete(input.connectionId);
          }).catch((error) => {
            logger.error({ err: error, connectionId: input.connectionId }, "WhatsApp Web session flush failed");
          });
        }
      } finally {
        this.sessions.delete(input.connectionId);
        if (input.deleteSession) this.authStores.delete(input.connectionId);
        await this.releaseLease(input.connectionId, managed.leaseToken).catch((error) => {
          logger.warn({ err: error, connectionId: input.connectionId }, "WhatsApp Web lease release failed");
        });
      }
    }
    if (input.deleteSession && !managed) {
      await this.authStores.get(input.connectionId)?.delete();
      this.authStores.delete(input.connectionId);
    }

    const updateData: Prisma.WhatsAppWebSessionUncheckedUpdateManyInput = {
      status: input.deleteSession ? "SESSION_EXPIRED" : "DISCONNECTED",
      connectedInstanceId: null,
      lastDisconnectedAt: new Date()
    };
    if (!input.preserveExplicitDisconnect) {
      updateData.explicitDisconnect = true;
    }
    if (input.deleteSession) {
      updateData.encryptedSessionState = null;
      updateData.whatsappAccountId = null;
    }

    const changed = await prisma.whatsAppWebSession.updateMany({
      where: { id: input.connectionId, tenantId: input.tenantId, deletedAt: null,
        ...(managed && input.preserveExplicitDisconnect ? { connectedInstanceId: instanceId } : {}) },
      data: updateData
    });

    if (changed.count) publishTenantEvent(input.tenantId, "whatsapp.web.disconnected", {
      connectionId: input.connectionId,
      status: input.deleteSession ? "SESSION_EXPIRED" : "DISCONNECTED"
    });
  }

  async getStatus(input: { tenantId: string; connectionId: string }) {
    const session = await prisma.whatsAppWebSession.findFirst({
      where: { id: input.connectionId, tenantId: input.tenantId, deletedAt: null }
    });

    if (!session) throw notFound("WhatsApp Web session not found");

    return session.status;
  }

  async sendText(input: {
    tenantId: string;
    connectionId: string;
    recipient: string;
    text: string;
    internalMessageId: string;
    media?: OutboundMedia;
  }) {
    this.assertEnabled();
    await this.assertSendRateLimit(input.tenantId, input.connectionId);
    let managed = this.sessions.get(input.connectionId);

    if (!managed) {
      await this.connect({ tenantId: input.tenantId, connectionId: input.connectionId, automatic: true });
      managed = this.sessions.get(input.connectionId);
    }

    if (!managed) {
      throw serviceUnavailable("WHATSAPP_WEB_SESSION_NOT_RUNNING", "WhatsApp Web session is not running.");
    }

    const sessionStatus = await this.getStatus(input);
    if (sessionStatus !== "CONNECTED") {
      throw serviceUnavailable("WHATSAPP_WEB_NOT_CONNECTED", "WhatsApp Web session is not connected.");
    }

    const jid = recipientJid(input.recipient);

    logger.info(
      {
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        internalMessageId: input.internalMessageId,
        recipient: maskRecipient(input.recipient),
        textLength: input.text.length
      },
      "WhatsApp Web outbound send started"
    );

    const attachment = input.media ? await fetchPublicAttachment(input.media.url, input.media.type) : null;
    const response = await managed.socket.sendMessage(jid, attachment ? (
      input.media?.type === "image" ? { image: attachment.data, caption: input.text, mimetype: attachment.mimeType } :
        { document: attachment.data, caption: input.text, mimetype: attachment.mimeType, fileName: "document.pdf" }
    ) : { text: input.text });

    logger.info(
      {
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        internalMessageId: input.internalMessageId,
        providerMessageId: response?.key.id ?? null,
        recipient: maskRecipient(input.recipient)
      },
      "WhatsApp Web outbound send completed"
    );

    return {
      providerMessageId: response?.key.id ?? null,
      rawResponse: {
        jid: response?.key.remoteJid,
        messageId: response?.key.id
      }
    };
  }

  async restoreEligibleSessions() {
    if (!env.ENABLE_EXPERIMENTAL_WHATSAPP_WEB || this.shuttingDown) {
      return;
    }

    let sessions: Array<{ id: string; tenantId: string }>;

    try {
      sessions = await prisma.whatsAppWebSession.findMany({
        where: {
          deletedAt: null,
          encryptedSessionState: { not: null },
          explicitDisconnect: false,
          status: { in: ["INITIALIZING", "CONNECTING", "CONNECTED", "RECONNECTING", "ERROR", "DISCONNECTED"] }
        },
        take: env.WHATSAPP_WEB_MAX_SESSIONS_PER_INSTANCE
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2021") {
        logger.warn(
          { table: error.meta?.table },
          "WhatsApp Web session restoration skipped because database migration is not applied"
        );
        return;
      }

      logger.error({ err: error }, "WhatsApp Web session restoration failed; will retry");
      this.scheduleRestoration();
      return;
    }

    for (const session of sessions) {
      if (this.shuttingDown) break;
      if (this.sessions.has(session.id) || this.reconnectTimers.has(session.id)) continue;
      await this.connect({ tenantId: session.tenantId, connectionId: session.id, automatic: true }).catch((error) => {
        if (error instanceof AppError && error.code === "WHATSAPP_WEB_SESSION_LOCKED") {
          return;
        }
        logger.error({ err: error, tenantId: session.tenantId, connectionId: session.id }, "Failed to restore WhatsApp Web session");
      });
    }

    this.scheduleRestoration();
  }

  private scheduleRestoration() {
    if (!this.shuttingDown && !this.restoreRetryTimer) {
      this.restoreRetryTimer = setTimeout(() => {
        this.restoreRetryTimer = undefined;
        void this.restoreEligibleSessions().catch((error) => {
          logger.error({ err: error }, "WhatsApp Web restoration retry failed");
        });
      }, 30_000);
      this.restoreRetryTimer.unref();
    }
  }

  async shutdown() {
    this.shuttingDown = true;
    for (const connectionId of this.reconnectTimers.keys()) this.cancelReconnect(connectionId);
    if (this.restoreRetryTimer) {
      clearTimeout(this.restoreRetryTimer);
      this.restoreRetryTimer = undefined;
    }
    await Promise.all(this.operations.values());
    await Promise.all(
      Array.from(this.sessions.values()).map((session) =>
        this.disconnect({
          tenantId: session.tenantId,
          connectionId: session.connectionId,
          preserveExplicitDisconnect: true
        }).catch((error) => {
          logger.error({ err: error, connectionId: session.connectionId }, "WhatsApp Web session shutdown failed");
        })
      )
    );
    await Promise.all(Array.from(this.authStores.entries()).map(async ([connectionId, store]) => {
      await store.flush().catch((error) => {
        logger.error({ err: error, connectionId }, "WhatsApp Web pending credentials could not be saved during shutdown");
      });
    }));
    closeWhatsAppWebLeaseClient();
  }

  private async handleConnectionUpdate(managed: ManagedSession, update: Partial<ConnectionState>) {
    if (managed.shuttingDown || this.shuttingDown || this.sessions.get(managed.connectionId) !== managed) return;
    if (update.qr) {
      managed.phase = "qr";
      managed.phaseStartedAt = Date.now();
      await this.updateStatus(managed.tenantId, managed.connectionId, "QR_REQUIRED", null);
      if (managed.ownerUserId) {
        publishTenantUserEvent(managed.tenantId, managed.ownerUserId, "whatsapp.web.qr", {
          connectionId: managed.connectionId,
          qr: update.qr,
          expiresAt: new Date(Date.now() + env.WHATSAPP_WEB_QR_TTL_SECONDS * 1000).toISOString()
        });
      }
      return;
    }

    if (update.connection === "connecting") {
      if (managed.phase !== "connecting") managed.phaseStartedAt = Date.now();
      managed.phase = "connecting";
      await this.updateStatus(managed.tenantId, managed.connectionId, "CONNECTING", null);
      return;
    }

    if (update.connection === "open") {
      managed.phase = "open";
      managed.phaseStartedAt = Date.now();
      managed.reconnectAttempts = 0;
      const normalizedJid = jidNormalizedUser(managed.socket.user?.id);
      const displayNumber = normalizePhone(normalizedJid);
      const displayName = managed.socket.user?.name ?? "WhatsApp Web";
      const account = await this.upsertLinkedAccount(managed.tenantId, managed.connectionId, displayNumber, displayName);

      const connected = await prisma.whatsAppWebSession.updateMany({
        where: { id: managed.connectionId, tenantId: managed.tenantId, deletedAt: null, connectedInstanceId: instanceId, explicitDisconnect: false },
        data: {
          status: "CONNECTED",
          displayNumber,
          displayName,
          whatsappAccountId: account.id,
          connectedInstanceId: instanceId,
          lastConnectedAt: new Date(),
          lastHeartbeatAt: new Date(),
          reconnectAttempts: 0,
          failureReason: null
        }
      });

      if (!connected.count) {
        this.authStores.delete(managed.connectionId);
        await this.disconnectSession({ tenantId: managed.tenantId, connectionId: managed.connectionId, preserveExplicitDisconnect: true });
        return;
      }

      publishTenantEvent(managed.tenantId, "whatsapp.web.connected", {
        connectionId: managed.connectionId,
        status: "CONNECTED",
        displayNumber,
        displayName
      });
      return;
    }

    if (update.connection === "close") {
      this.detachSocket(managed);
      const code = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
      const status = statusFromDisconnectCode(code);
      const errorMessage = safeErrorMessage(update.lastDisconnect?.error);

      const terminal = status === "SESSION_EXPIRED" || status === "AUTH_FAILURE" || code === DisconnectReason.connectionReplaced;
      try {
        if (status === "SESSION_EXPIRED") {
          await managed.authStore.delete();
          this.authStores.delete(managed.connectionId);
        } else {
          await managed.authStore.flush().then(() => {
            this.authStores.delete(managed.connectionId);
          }).catch((error) => {
            logger.error({ err: error, connectionId: managed.connectionId }, "WhatsApp Web credentials will be flushed before reconnecting");
          });
        }
        const changed = await prisma.whatsAppWebSession.updateMany({
          where: { id: managed.connectionId, tenantId: managed.tenantId, deletedAt: null, connectedInstanceId: instanceId },
          data: {
            status,
            failureReason: errorMessage,
            connectedInstanceId: null,
            lastDisconnectedAt: new Date(),
            ...(terminal ? { explicitDisconnect: true } : { reconnectAttempts: Math.min(managed.reconnectAttempts + 1, 1_000_000) })
          }
        });
        if (changed.count) this.publishStatus(managed.tenantId, managed.connectionId, status, errorMessage);
      } finally {
        this.sessions.delete(managed.connectionId);
        await this.releaseLease(managed.connectionId, managed.leaseToken).catch((error) => {
          logger.warn({ err: error, connectionId: managed.connectionId }, "WhatsApp Web lease release failed");
        });
        if (!terminal) {
          this.scheduleReconnect({ tenantId: managed.tenantId, connectionId: managed.connectionId,
            ...(managed.ownerUserId ? { userId: managed.ownerUserId } : {}) }, managed.reconnectAttempts + 1);
        }
      }
    }
  }

  private exclusive(connectionId: string, action: () => Promise<void>) {
    const result = (this.operations.get(connectionId) ?? Promise.resolve()).then(action);
    const settled = result.then(() => undefined, () => undefined);
    this.operations.set(connectionId, settled);
    void settled.then(() => {
      if (this.operations.get(connectionId) === settled) this.operations.delete(connectionId);
    });
    return result;
  }

  private cancelReconnect(connectionId: string) {
    const timer = this.reconnectTimers.get(connectionId);
    if (timer) clearTimeout(timer);
    this.reconnectTimers.delete(connectionId);
  }

  private scheduleReconnect(input: ConnectInput, attempts: number) {
    if (this.shuttingDown || this.reconnectTimers.has(input.connectionId)) return;
    // After the quick retries, keep trying at a low rate through long outages.
    const delay = attempts > env.WHATSAPP_WEB_MAX_RECONNECT_ATTEMPTS
      ? 300_000 : Math.min(3_000 * 2 ** Math.min(Math.max(attempts - 1, 0), 5), 60_000);
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(input.connectionId);
      void this.connect({ ...input, automatic: true, reconnectAttempts: attempts }).catch((error) => {
        logger.warn({ err: error, connectionId: input.connectionId, attempts }, "WhatsApp Web reconnect failed; will retry");
        if (!(error instanceof AppError && error.statusCode === 404)) this.scheduleReconnect(input, attempts + 1);
      });
    }, delay);
    timer.unref();
    this.reconnectTimers.set(input.connectionId, timer);
  }

  private detachSocket(managed: ManagedSession) {
    managed.shuttingDown = true;
    if (managed.heartbeat) clearInterval(managed.heartbeat);
    managed.socket.ev.removeAllListeners("connection.update");
    managed.socket.ev.removeAllListeners("messages.upsert");
    managed.socket.ev.removeAllListeners("creds.update");
  }

  private async releaseLease(connectionId: string, leaseToken: string) {
    const client = await getWhatsAppWebLeaseClient();
    await client.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1, lockKey(connectionId), leaseToken
    );
  }

  private async getSocketVersion(): Promise<[number, number, number]> {
    if (this.versionCache && this.versionCache.expiresAt > Date.now()) return this.versionCache.version;
    if (!this.versionRequest) {
      this.versionRequest = fetchLatestBaileysVersion({ timeout: 10_000 })
        .catch(() => ({ version: [2, 3000, 1023223821] as [number, number, number], isLatest: false }))
        .then(({ version, isLatest }) => {
          this.versionCache = { version, expiresAt: Date.now() + (isLatest ? 6 * 60 * 60_000 : 60_000) };
          return version;
        }).finally(() => { this.versionRequest = undefined; });
    }
    return this.versionRequest;
  }

  private async handleIncomingMessage(managed: ManagedSession, message: WAMessage) {
    logger.info(
      {
        tenantId: managed.tenantId,
        connectionId: managed.connectionId,
        providerMessageId: message.key.id ?? null,
        remoteJid: message.key.remoteJid ?? null,
        fromSelf: Boolean(message.key.fromMe)
      },
      "WhatsApp Web message event received"
    );

    const normalized = this.normalizeIncomingMessage(message);
    if (!normalized) {
      logger.info(
        {
          tenantId: managed.tenantId,
          connectionId: managed.connectionId,
          providerMessageId: message.key.id ?? null,
          remoteJid: message.key.remoteJid ?? null,
          ignoreReason: getMessageIgnoreReason(message) ?? "unsupported_or_empty_text"
        },
        "WhatsApp Web message event ignored"
      );
      return;
    }

    const lockAcquired = await redisConnection.set(
      messageLockKey(managed.connectionId, normalized.externalMessageId),
      "processing",
      "EX",
      86_400,
      "NX"
    );
    if (lockAcquired !== "OK") return;

    const account = await this.upsertLinkedAccount(managed.tenantId, managed.connectionId);
    const existing = await prisma.message.findFirst({
      where: {
        tenantId: managed.tenantId,
        externalId: `waweb:${managed.connectionId}:${normalized.externalMessageId}`
      },
      select: { id: true }
    });
    if (existing) {
      logger.info(
        {
          tenantId: managed.tenantId,
          connectionId: managed.connectionId,
          providerMessageId: normalized.externalMessageId,
          messageId: existing.id
        },
        "WhatsApp Web duplicate incoming message ignored"
      );
      return;
    }

    const processed = await messageProcessingService.processIncoming({
      tenantId: managed.tenantId,
      whatsappAccountId: account.id,
      phone: normalized.senderPhone,
      whatsappWaId: normalized.remoteJid,
      type: "text",
      text: normalized.text,
      source: "whatsapp",
      providerName: "whatsapp-web-experimental",
      externalId: `waweb:${managed.connectionId}:${normalized.externalMessageId}`,
      rawPayload: {
        remoteJid: normalized.remoteJid,
        messageTimestamp: normalized.timestamp.toISOString()
      }
    });

    await usageService.recordWhatsappMessage(managed.tenantId, {
      direction: "INBOUND",
      source: "whatsapp_web_experimental",
      connectionId: managed.connectionId,
      conversationId: processed.conversation.id,
      providerMessageId: normalized.externalMessageId,
      from: normalized.senderPhone
    });

    await aiAssistantEngineService.handleIncomingMessage({
      tenantId: managed.tenantId,
      conversationId: processed.conversation.id,
      incomingMessageId: processed.message.id,
      source: "whatsapp"
    });

    logger.info(
      {
        tenantId: managed.tenantId,
        connectionId: managed.connectionId,
        providerMessageId: normalized.externalMessageId,
        conversationId: processed.conversation.id,
        messageId: processed.message.id
      },
      "WhatsApp Web incoming message stored"
    );
  }

  private normalizeIncomingMessage(message: WAMessage): IncomingWebMessage | null {
    if (shouldIgnoreMessage(message)) return null;
    const remoteJid = message.key.remoteJid ?? "";
    const id = message.key.id;
    const text = extractText(message)?.trim();
    if (!id || !text) return null;

    const timestampSeconds =
      typeof message.messageTimestamp === "number"
        ? message.messageTimestamp
        : Number(message.messageTimestamp ?? Math.floor(Date.now() / 1000));

    return {
      externalMessageId: id,
      remoteJid,
      senderPhone: normalizePhone(remoteJid),
      text,
      timestamp: new Date(timestampSeconds * 1000)
    };
  }

  private async upsertLinkedAccount(
    tenantId: string,
    connectionId: string,
    displayNumber = "unknown",
    displayName = "WhatsApp Web"
  ) {
    return prisma.whatsAppAccount.upsert({
      where: {
        tenantId_phoneNumberId: {
          tenantId,
          phoneNumberId: `waweb:${connectionId}`
        }
      },
      update: {
        displayPhoneNumber: displayNumber,
        displayName,
        status: "CONNECTED",
        onboardingMethod: "WHATSAPP_WEB_EXPERIMENTAL",
        connectedAt: new Date()
      },
      create: {
        tenantId,
        businessAccountId: "whatsapp-web-experimental",
        phoneNumberId: `waweb:${connectionId}`,
        displayPhoneNumber: displayNumber,
        displayName,
        status: "CONNECTED",
        onboardingMethod: "WHATSAPP_WEB_EXPERIMENTAL",
        connectedAt: new Date()
      }
    });
  }

  private startHeartbeat(managed: ManagedSession) {
    managed.heartbeat = setInterval(() => {
      if (managed.heartbeatPending || managed.shuttingDown || this.shuttingDown) return;
      managed.heartbeatPending = true;
      void this.exclusive(managed.connectionId, async () => {
        if (managed.shuttingDown || this.sessions.get(managed.connectionId) !== managed) return;
        let renewed: unknown;
        try {
          const client = await getWhatsAppWebLeaseClient();
          renewed = await client.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], 90) else return 0 end",
          1, lockKey(managed.connectionId), managed.leaseToken
          );
        } catch (error) {
          logger.warn({ err: error, connectionId: managed.connectionId }, "WhatsApp Web ownership could not be renewed");
          renewed = 0;
        }
        if (!renewed) {
          this.detachSocket(managed);
          managed.socket.end(undefined);
          this.sessions.delete(managed.connectionId);
          this.authStores.delete(managed.connectionId);
          this.scheduleReconnect({ tenantId: managed.tenantId, connectionId: managed.connectionId }, 1);
          // Do not overwrite a newer owner's state after losing the lease.
          const changed = await prisma.whatsAppWebSession.updateMany({
            where: { id: managed.connectionId, tenantId: managed.tenantId, connectedInstanceId: instanceId, deletedAt: null, explicitDisconnect: false },
            data: { status: "RECONNECTING", connectedInstanceId: null, lastDisconnectedAt: new Date() }
          });
          if (changed.count) publishTenantEvent(managed.tenantId, "whatsapp.web.status", { connectionId: managed.connectionId, status: "RECONNECTING" });
          return;
        }
        const socketClosed = managed.socket.ws.isClosed || (managed.phase === "open" && !managed.socket.ws.isOpen);
        const handshakeStalled = managed.phase === "connecting" && Date.now() - managed.phaseStartedAt >= 120_000;
        if (socketClosed || handshakeStalled) {
          const error = new Error(socketClosed ? "WhatsApp transport closed without a connection event" : "WhatsApp connection handshake timed out");
          managed.socket.end(error);
          await this.handleConnectionUpdate(managed, { connection: "close", lastDisconnect: { error, date: new Date() } });
          return;
        }
        const updated = await prisma.whatsAppWebSession.updateMany({
          where: { id: managed.connectionId, tenantId: managed.tenantId, deletedAt: null, explicitDisconnect: false, connectedInstanceId: instanceId },
          data: { lastHeartbeatAt: new Date(), connectedInstanceId: instanceId }
        });
        if (!updated.count) {
          this.authStores.delete(managed.connectionId);
          await this.disconnectSession({ tenantId: managed.tenantId, connectionId: managed.connectionId, preserveExplicitDisconnect: true });
        }
      }).catch((error) => {
        logger.warn({ err: error, connectionId: managed.connectionId }, "WhatsApp Web heartbeat failed");
      }).finally(() => { managed.heartbeatPending = false; });
    }, 30_000);
    managed.heartbeat.unref();
  }

  private async updateStatus(
    tenantId: string,
    connectionId: string,
    status: "INITIALIZING" | "QR_REQUIRED" | "CONNECTING" | "CONNECTED" | "RECONNECTING" | "SESSION_EXPIRED" | "AUTH_FAILURE" | "ERROR",
    failureReason: string | null
  ) {
    const changed = await prisma.whatsAppWebSession.updateMany({
      where: { id: connectionId, tenantId, deletedAt: null, connectedInstanceId: instanceId },
      data: {
        status,
        failureReason,
        lastHeartbeatAt: new Date(),
        ...(status === "SESSION_EXPIRED" || status === "AUTH_FAILURE" || status === "ERROR"
          ? { lastDisconnectedAt: new Date() }
          : {})
      }
    });

    if (changed.count) this.publishStatus(tenantId, connectionId, status, failureReason);
  }

  private publishStatus(tenantId: string, connectionId: string, status: string, failureReason: string | null) {
    publishTenantEvent(tenantId, "whatsapp.web.status", {
      connectionId,
      status,
      failureReason
    });

    if (failureReason) {
      publishTenantEvent(tenantId, "whatsapp.web.error", {
        connectionId,
        status,
        message: failureReason
      });
    }
  }

  private assertEnabled() {
    if (!env.ENABLE_EXPERIMENTAL_WHATSAPP_WEB) {
      throw badRequest("WhatsApp Web experimental provider is disabled.");
    }
  }

  private async assertSendRateLimit(tenantId: string, connectionId: string) {
    const key = rateLimitKey(tenantId, connectionId);
    const count = await redisConnection.incr(key);
    if (count === 1) {
      await redisConnection.expire(key, 65);
    }

    if (count > env.WHATSAPP_WEB_MESSAGE_RATE_LIMIT_PER_MINUTE) {
      throw serviceUnavailable("WHATSAPP_WEB_RATE_LIMITED", "WhatsApp Web experimental send rate limit reached.");
    }
  }
}

export const whatsAppWebSessionManager = new WhatsAppWebSessionManager();
