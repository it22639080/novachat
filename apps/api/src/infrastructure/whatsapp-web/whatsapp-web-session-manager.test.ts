import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: {
    whatsAppWebSession: {
      findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn()
    },
    whatsAppAccount: { upsert: vi.fn() }
  },
  redis: { set: vi.fn(), del: vi.fn(), expire: vi.fn(), incr: vi.fn(), eval: vi.fn() },
  flush: vi.fn(), deleteAuth: vi.fn(),
  attachment: vi.fn(),
  makeSocket: vi.fn(),
  createAuthStore: vi.fn(),
  getLeaseClient: vi.fn(), closeLeaseClient: vi.fn(), fetchVersion: vi.fn(),
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), child: vi.fn() }
}));

vi.mock("@novachat/database", () => ({
  prisma: mocks.db,
  Prisma: { PrismaClientKnownRequestError: class extends Error {} }
}));
vi.mock("../../config/env.js", () => ({ env: {
  ENABLE_EXPERIMENTAL_WHATSAPP_WEB: true,
  WHATSAPP_WEB_MAX_SESSIONS_PER_INSTANCE: 5,
  WHATSAPP_WEB_MAX_RECONNECT_ATTEMPTS: 5,
  WHATSAPP_WEB_QR_TTL_SECONDS: 60
} }));
vi.mock("../redis/redis.js", () => ({ redisConnection: mocks.redis }));
vi.mock("./whatsapp-web-lease-client.js", () => ({ getWhatsAppWebLeaseClient: mocks.getLeaseClient, closeWhatsAppWebLeaseClient: mocks.closeLeaseClient }));
vi.mock("../logger/logger.js", () => ({ logger: mocks.logger }));
vi.mock("../realtime/realtime.js", () => ({ publishTenantEvent: vi.fn(), publishTenantUserEvent: vi.fn() }));
vi.mock("./whatsapp-web-auth-store.js", () => ({ WhatsAppWebAuthStore: { create: mocks.createAuthStore } }));
vi.mock("@whiskeysockets/baileys", () => ({
  default: mocks.makeSocket,
  Browsers: { appropriate: () => ["NovaChat", "Desktop", "1"] },
  DisconnectReason: { loggedOut: 401, badSession: 500, forbidden: 403, connectionReplaced: 440, multideviceMismatch: 411 },
  fetchLatestBaileysVersion: mocks.fetchVersion,
  jidNormalizedUser: (value: string) => value,
  extractMessageContent: (value: unknown) => value
}));
vi.mock("../../application/services/ai-assistant-engine-service.js", () => ({ AiAssistantEngineService: class {} }));
vi.mock("../../application/services/message-processing-service.js", () => ({ MessageProcessingService: class {} }));
vi.mock("../../application/services/usage-service.js", () => ({ UsageService: class {} }));
vi.mock("../http/public-attachment.js", () => ({ fetchPublicAttachment: mocks.attachment }));

const sessionRef = { id: "connection", tenantId: "tenant" };
let manager: typeof import("./whatsapp-web-session-manager.js").whatsAppWebSessionManager;
let events: EventEmitter;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-26T00:00:00Z"));
  events = new EventEmitter();
  const row = { ...sessionRef, status: "CONNECTED", explicitDisconnect: false, reconnectAttempts: 0, encryptedSessionState: "encrypted" };
  mocks.db.whatsAppWebSession.findMany.mockImplementation(async () => row.explicitDisconnect ? [] : [sessionRef]);
  mocks.db.whatsAppWebSession.findFirst.mockResolvedValue(row);
  mocks.db.whatsAppWebSession.updateMany.mockImplementation(async ({ data }) => { Object.assign(row, data); return { count: 1 }; });
  mocks.db.whatsAppWebSession.update.mockResolvedValue({});
  mocks.redis.set.mockResolvedValue("OK");
  mocks.redis.del.mockResolvedValue(1);
  mocks.redis.expire.mockResolvedValue(1);
  mocks.redis.eval.mockResolvedValue(1);
  mocks.getLeaseClient.mockResolvedValue(mocks.redis);
  mocks.fetchVersion.mockResolvedValue({ version: [2, 3000, 1], isLatest: true });
  mocks.flush.mockResolvedValue(undefined);
  mocks.deleteAuth.mockResolvedValue(undefined);
  mocks.createAuthStore.mockResolvedValue({ authenticationState: {}, updateCredentials: vi.fn().mockResolvedValue(undefined), flush: mocks.flush, delete: mocks.deleteAuth });
  mocks.makeSocket.mockImplementation(() => {
    events = new EventEmitter();
    return { ev: events, end: vi.fn(), logout: vi.fn().mockResolvedValue(undefined), user: { id: "94771234567@s.whatsapp.net" }, ws: { isClosed: false, isOpen: true } };
  });
  mocks.db.whatsAppAccount.upsert.mockResolvedValue({ id: "account" });
  manager = (await import("./whatsapp-web-session-manager.js")).whatsAppWebSessionManager;
});

describe("WhatsApp Web connection recovery", () => {
  const input = { tenantId: "tenant", connectionId: "connection" };
  async function close(code = 408) {
    events.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: code } } } });
    await vi.advanceTimersByTimeAsync(0);
  }

  it("recovers a connection handshake that never completes", async () => {
    await manager.connect(input);
    const socket = mocks.makeSocket.mock.results[0]!.value;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(socket.end).toHaveBeenCalledWith(expect.objectContaining({ message: "WhatsApp connection handshake timed out" }));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(2);
    expect(mocks.deleteAuth).not.toHaveBeenCalled();
  });

  it("detects a closed transport even if no close event was delivered", async () => {
    await manager.connect(input);
    const socket = mocks.makeSocket.mock.results[0]!.value;
    socket.ws.isClosed = true;
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(2);
  });

  it("does not recycle a healthy connection simply because no customer messages arrived", async () => {
    await manager.connect(input);
    events.emit("connection.update", { connection: "open" });
    await vi.advanceTimersByTimeAsync(360_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
    expect(mocks.makeSocket.mock.results[0]!.value.end).not.toHaveBeenCalled();
  });

  it("does not treat waiting for a QR scan as a stalled authenticated handshake", async () => {
    await manager.connect(input);
    events.emit("connection.update", { qr: "synthetic-test-qr" });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
    expect(mocks.makeSocket.mock.results[0]!.value.end).not.toHaveBeenCalled();
  });

  it("drops an unverified socket on Redis failure and automatically recovers", async () => {
    await manager.connect(input);
    const socket = mocks.makeSocket.mock.results[0]!.value;
    mocks.redis.eval.mockRejectedValueOnce(new Error("Command timed out"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.end).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(2);
    expect(mocks.deleteAuth).not.toHaveBeenCalled();
  });

  it("does not pile up heartbeat operations while a database update is pending", async () => {
    await manager.connect(input);
    mocks.db.whatsAppWebSession.updateMany.mockClear();
    let finish!: () => void;
    mocks.db.whatsAppWebSession.updateMany.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ count: 1 }); }));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mocks.redis.eval).toHaveBeenCalledTimes(1);
    expect(mocks.db.whatsAppWebSession.updateMany).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
  });

  it("reuses the checked WhatsApp version across repeated reconnects", async () => {
    await manager.connect(input);
    await manager.reconnect(input);
    await manager.reconnect(input);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(3);
    expect(mocks.fetchVersion).toHaveBeenCalledTimes(1);
  });

  it("reuses saved credentials after pairing's required socket restart", async () => {
    await manager.connect(input);
    const firstAuth = mocks.makeSocket.mock.calls[0]![0].auth;
    await close(515);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(2);
    expect(mocks.makeSocket.mock.calls[1]![0].auth).toBe(firstAuth);
    expect(mocks.deleteAuth).not.toHaveBeenCalled();
  });

  it("continues slow retries after the quick retry budget is exhausted", async () => {
    await manager.connect(input);
    for (const delay of [3_000, 6_000, 12_000, 24_000, 48_000]) {
      await close();
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(mocks.makeSocket).toHaveBeenCalledTimes(6);
    await close();
    await vi.advanceTimersByTimeAsync(299_999);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(7);
  });

  it("resets retry delay after a successful connection", async () => {
    await manager.connect(input);
    await close();
    await vi.advanceTimersByTimeAsync(3_000);
    events.emit("connection.update", { connection: "open" });
    await vi.advanceTimersByTimeAsync(0);
    await close();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(3);
  });

  it.each([401, 403, 411, 440, 500])("does not automatically reconnect terminal disconnect %s", async code => {
    await manager.restoreEligibleSessions();
    await close(code);
    await vi.advanceTimersByTimeAsync(360_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
  });

  it("cancels an outstanding reconnect when the user disconnects", async () => {
    await manager.connect(input);
    await close();
    await manager.disconnect(input);
    await vi.advanceTimersByTimeAsync(360_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
  });

  it("cancels an outstanding reconnect during API shutdown", async () => {
    await manager.connect(input);
    await close();
    await manager.shutdown();
    await vi.advanceTimersByTimeAsync(360_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
  });

  it("cleans up its lease and retries a socket initialization failure", async () => {
    mocks.makeSocket.mockImplementationOnce(() => { throw new Error("Temporary network error"); });
    await manager.restoreEligibleSessions();
    expect(mocks.redis.eval).toHaveBeenCalledWith(expect.stringContaining("'del'"), 1, "whatsapp-web:session-lock:connection", expect.any(String));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(2);
  });

  it("handles a failed automatic reconnect and tries again", async () => {
    await manager.connect(input);
    await close();
    mocks.redis.set.mockRejectedValueOnce(new Error("Redis unavailable"));
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(2);
  });

  it("serializes simultaneous connect requests into one socket", async () => {
    await Promise.all([manager.connect(input), manager.connect(input), manager.connect(input)]);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
  });

  it("ignores late events from a replaced local socket", async () => {
    await manager.connect(input);
    const oldEvents = events;
    await manager.reconnect(input);
    oldEvents.emit("connection.update", { connection: "close" });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(2);
    expect(events.listenerCount("messages.upsert")).toBe(1);
  });

  it("does not announce or persist an old owner's disconnect after hosting handover", async () => {
    await manager.connect(input);
    mocks.db.whatsAppWebSession.updateMany.mockImplementation(async ({ where }) => ({ count: where.connectedInstanceId === "new-api-instance" ? 1 : 0 }));
    await close(440);
    const { publishTenantEvent } = await import("../realtime/realtime.js");
    expect(publishTenantEvent).not.toHaveBeenCalled();
    expect(mocks.deleteAuth).not.toHaveBeenCalled();
  });

  it("stops the socket if its Redis lease has been lost", async () => {
    await manager.connect(input);
    const socket = mocks.makeSocket.mock.results[0]!.value;
    mocks.redis.eval.mockResolvedValueOnce(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.end).toHaveBeenCalled();
    expect(socket.ev.listenerCount("messages.upsert")).toBe(0);
    expect(mocks.redis.del).not.toHaveBeenCalled();
  });

  it("does not let an outbound job re-enable an explicitly disconnected session", async () => {
    mocks.db.whatsAppWebSession.findFirst.mockResolvedValue({ ...sessionRef, explicitDisconnect: true, status: "DISCONNECTED" });
    await expect(manager.sendText({ ...input, recipient: "94771234567", text: "hello", internalMessageId: "message" }))
      .rejects.toMatchObject({ code: "WHATSAPP_WEB_SESSION_NOT_RUNNING" });
    expect(mocks.makeSocket).not.toHaveBeenCalled();
  });

  it("checks tenant ownership before acquiring a lease or opening a socket", async () => {
    mocks.db.whatsAppWebSession.findFirst.mockResolvedValue(null);
    await expect(manager.connect({ ...input, tenantId: "other-tenant" })).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.redis.set).not.toHaveBeenCalled();
    expect(mocks.makeSocket).not.toHaveBeenCalled();
  });

  it("waits for credential persistence before shutting down", async () => {
    await manager.connect(input);
    let finish!: () => void;
    mocks.flush.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const shutdown = manager.shutdown();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.redis.eval).not.toHaveBeenCalled();
    finish();
    await shutdown;
    expect(mocks.redis.eval).toHaveBeenCalled();
  });
});

afterEach(async () => {
  await manager.shutdown();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("WhatsApp Web restoration after API restart", () => {
  it.each(["INITIALIZING", "CONNECTING"])("restores saved credentials after a restart interrupted %s", async status => {
    mocks.db.whatsAppWebSession.findFirst.mockResolvedValue({ ...sessionRef, status, explicitDisconnect: false, reconnectAttempts: 0 });
    await manager.restoreEligibleSessions();
    expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
    expect(mocks.db.whatsAppWebSession.findMany.mock.lastCall![0].where.status.in).toContain(status);
  });

  it("recovers from a temporary database failure during restoration", async () => {
    mocks.db.whatsAppWebSession.findMany.mockRejectedValueOnce(new Error("Database unavailable"));
    await manager.restoreEligibleSessions();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
  });

  it("retries a locked saved session and attaches the inbound listener once the lock is available", async () => {
    mocks.redis.set.mockResolvedValueOnce(null);
    await manager.restoreEligibleSessions();
    expect(mocks.makeSocket).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
    expect(events.listenerCount("messages.upsert")).toBe(1);
    expect(mocks.createAuthStore).toHaveBeenCalledWith("tenant", "connection", expect.any(String));
    expect(mocks.db.whatsAppWebSession.findMany.mock.lastCall?.[0].where).toMatchObject({
      deletedAt: null, explicitDisconnect: false, encryptedSessionState: { not: null }
    });
  });

  it("rechecks eligibility so a user-disconnected session is not restored by a pending retry", async () => {
    mocks.redis.set.mockResolvedValueOnce(null);
    await manager.restoreEligibleSessions();
    mocks.db.whatsAppWebSession.findMany.mockResolvedValue([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mocks.makeSocket).not.toHaveBeenCalled();
  });

  it("does not reconnect a session that the user already restored before the retry", async () => {
    mocks.redis.set.mockResolvedValueOnce(null);
    await manager.restoreEligibleSessions();
    await manager.connect({ tenantId: "tenant", connectionId: "connection" });
    mocks.db.whatsAppWebSession.updateMany.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mocks.makeSocket).toHaveBeenCalledTimes(1);
    expect(mocks.db.whatsAppWebSession.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "CONNECTING" })
    }));
  });

  it("cancels pending restoration during shutdown", async () => {
    mocks.redis.set.mockResolvedValueOnce(null);
    await manager.restoreEligibleSessions();
    await manager.shutdown();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(mocks.makeSocket).not.toHaveBeenCalled();
    expect(mocks.db.whatsAppWebSession.findMany).toHaveBeenCalledTimes(1);
  });

  it("stops heartbeats when the socket closes", async () => {
    await manager.connect({ tenantId: "tenant", connectionId: "connection" });
    events.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await vi.advanceTimersByTimeAsync(0);
    mocks.db.whatsAppWebSession.updateMany.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.redis.expire).not.toHaveBeenCalled();
    expect(mocks.db.whatsAppWebSession.updateMany).not.toHaveBeenCalled();
  });
});

describe("WhatsApp Web status", () => {
  it.each(["image", "document"] as const)("sends checked %s bytes to the linked device", async type => {
    mocks.redis.incr.mockResolvedValue(1);
    const sendMessage = vi.fn().mockResolvedValue({ key: { id: "sent-id", remoteJid: "94771234567@s.whatsapp.net" } });
    mocks.makeSocket.mockReturnValue({ ev: events, end: vi.fn(), sendMessage });
    mocks.db.whatsAppWebSession.findFirst.mockResolvedValue({ ...sessionRef, status: "CONNECTED", explicitDisconnect: false });
    const data = Buffer.from("checked-media");
    mocks.attachment.mockResolvedValue({ data, mimeType: type === "image" ? "image/png" : "application/pdf" });
    const result = await manager.sendText({ tenantId: "tenant", connectionId: "connection", recipient: "94771234567", internalMessageId: "message", text: "Caption", media: { type, url: "https://example.com/file" } });
    expect(sendMessage).toHaveBeenCalledWith("94771234567@s.whatsapp.net", expect.objectContaining({ [type]: data, caption: "Caption" }));
    expect(result.providerMessageId).toBe("sent-id");
  });
  function storedSession(lastHeartbeatAt: Date | null) {
    return { ...sessionRef, status: "CONNECTED", lastHeartbeatAt,
      createdAt: new Date(), updatedAt: new Date(), whatsappAccount: null };
  }

  it("shows a stopped session as disconnected without deleting stored credentials", async () => {
    mocks.db.whatsAppWebSession.findFirst.mockResolvedValue(storedSession(new Date(Date.now() - 20 * 60_000)));
    const { WhatsAppWebService } = await import("../../application/services/whatsapp-web-service.js");
    const result = await new WhatsAppWebService().status("tenant");
    expect(result.session).toMatchObject({ status: "DISCONNECTED", failureReason: expect.stringContaining("automatically") });
    expect(mocks.db.whatsAppWebSession.updateMany).not.toHaveBeenCalled();
    expect(mocks.db.whatsAppWebSession.update).not.toHaveBeenCalled();
  });

  it("preserves connected status while the heartbeat is recent", async () => {
    mocks.db.whatsAppWebSession.findFirst.mockResolvedValue(storedSession(new Date(Date.now() - 15_000)));
    const { WhatsAppWebService } = await import("../../application/services/whatsapp-web-service.js");
    expect((await new WhatsAppWebService().status("tenant")).session?.status).toBe("CONNECTED");
  });
});
