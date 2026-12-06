import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const calls: Array<{ fn: any; name: string }> = [];
  const delegates = new Map();
  const makeCall = (name: string) => {
    const fn = vi.fn(() => { throw new Error(`Unexpected database access: ${name}`); });
    calls.push({ fn, name });
    return fn;
  };
  const db: any = new Proxy({}, { get(_target, model: string) {
    if (!delegates.has(model)) {
      const methods = new Map();
      delegates.set(model, model.startsWith("$") ? makeCall(model) : new Proxy({}, { get(_t, method: string) {
        if (!methods.has(method)) methods.set(method, makeCall(`${model}.${method}`));
        return methods.get(method);
      } }));
    }
    return delegates.get(model);
  } });
  const redisData = new Map<string, string>();
  const redis = {
    get: vi.fn(async (key: string) => redisData.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, _ex: string, _ttl: number, nx?: string) => {
      if (nx && redisData.has(key)) return null;
      redisData.set(key, value);
      return "OK";
    }),
    del: vi.fn(async (key: string) => Number(redisData.delete(key))),
    eval: vi.fn(async (_script: string, _count: number, key: string, token: string) => {
      if (redisData.get(key) === token) redisData.delete(key);
      return 1;
    })
  };
  return { db, calls, redis, redisData };
});
vi.mock("@novachat/database", async (load) => ({ ...await load<any>(), prisma: mocks.db }));
vi.mock("../../infrastructure/redis/redis.js", () => ({ redisConnection: mocks.redis }));
vi.mock("../../infrastructure/realtime/realtime.js", () => ({ publishTenantEvent: vi.fn(), publishTenantUserEvent: vi.fn() }));
vi.mock("../../infrastructure/whatsapp-web/whatsapp-web-session-manager.js", () => ({ whatsAppWebSessionManager: {} }));


const workerCapture = vi.hoisted(() => ({ process: null as any }));
vi.mock("bullmq", async (load) => ({ ...await load<any>(), Worker: class { constructor(_name: string, process: any) { workerCapture.process = process; } on() { return this; } } }));
vi.mock("../../infrastructure/logger/logger.js", async () => ({ logger: (await import("pino")).default({ enabled: false }) }));
import { AiAssistantEngineService } from "./ai-assistant-engine-service.js";
import { ChatbotService } from "./chatbot-service.js";
import { UsageService } from "./usage-service.js";
import { whatsAppOutboundService } from "./whatsapp-outbound-service.js";
import { MessageProcessingService } from "./message-processing-service.js";
import { startWhatsAppOutboundWorker } from "../../infrastructure/queue/whatsapp-outbound-worker.js";
import { whatsAppProviderRegistry } from "../whatsapp/whatsapp-provider-registry.js";
import { assertSubscriptionAccess } from "./subscription-billing.js";
import { AppointmentReminderService } from "./appointment-reminder-service.js";
import { AppError } from "../../shared/errors/app-error.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const conversationId = "22222222-2222-4222-8222-222222222222";
const inbound = { tenantId, conversationId, source: "whatsapp" as const };
const subscription = () => ({ status: "ACTIVE", endAt: new Date(Date.now() + 100000), currentPeriodEnd: new Date(Date.now() + 100000) });
const conversation = () => ({ id: conversationId, tenantId, aiEnabled: true, humanHandover: false, whatsappAccountId: "account", customer: { status: "ACTIVE", deletedAt: null, phone: "+94770000000" }, messages: [{ direction: "INBOUND", text: "hello" }] });

beforeEach(() => {
  for (const { fn, name } of mocks.calls) fn.mockReset().mockImplementation(() => { throw new Error("Unexpected database access: " + name); });
  vi.clearAllMocks();
  mocks.db.$transaction.mockImplementation(async (value: any) => typeof value === "function" ? value(mocks.db) : Promise.all(value));
  mocks.db.aiAgent.findMany.mockResolvedValue([]);
  mocks.db.tenant.findFirst.mockResolvedValue({ status: "ACTIVE" });
  mocks.db.subscription.findFirst.mockResolvedValue(subscription());
  mocks.db.conversation.findFirst.mockResolvedValue(conversation());
});
afterEach(() => vi.restoreAllMocks());

describe("live automation access", () => {
  it.each([null, "SUSPENDED", "EXPIRED", "REJECTED", "ARCHIVED", "PENDING_ADMIN_APPROVAL"])("skips ingress for unavailable tenant %s before flows, AI or queueing", async (status) => {
    mocks.db.tenant.findFirst.mockResolvedValue(status ? { status } : null);
    const flow = vi.spyOn(ChatbotService.prototype, "executePublishedFlow");
    const enqueue = vi.spyOn(whatsAppOutboundService, "enqueueConversationText");
    expect(await new AiAssistantEngineService().handleIncomingMessage(inbound)).toEqual({ skipped: true, reason: "tenant_inactive" });
    expect(flow).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(mocks.db.tenantAiSettings.upsert).not.toHaveBeenCalled();
  });

  it.each([null, "EXPIRED", "SUSPENDED", "PAST_DUE", "CANCELED", "CANCELLED"])("blocks subscription %s at ingress", async (status) => {
    mocks.db.subscription.findFirst.mockResolvedValue(status ? { ...subscription(), status } : null);
    expect(await new AiAssistantEngineService().handleIncomingMessage(inbound)).toEqual({ skipped: true, reason: "subscription_inactive" });
    expect(mocks.db.conversation.findFirst).not.toHaveBeenCalled();
  });

  it.each(["ACTIVE", "TRIAL", "TRIALING"])("rejects expired %s, even when cached usage says active", async (status) => {
    mocks.db.subscription.findFirst.mockResolvedValue({ ...subscription(), status, endAt: new Date(0) });
    await expect(assertSubscriptionAccess(tenantId)).rejects.toMatchObject({ code: "SUBSCRIPTION_INACTIVE" });
  });


  it("denies access at the exact subscription expiry boundary", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1000);
    mocks.db.subscription.findFirst.mockResolvedValue({ ...subscription(), endAt: new Date(1000) });
    await expect(assertSubscriptionAccess(tenantId)).rejects.toMatchObject({ code: "SUBSCRIPTION_INACTIVE" });
    mocks.db.subscription.findFirst.mockResolvedValue({ ...subscription(), endAt: new Date(1001) });
    await expect(assertSubscriptionAccess(tenantId)).resolves.toBeUndefined();
  });

  it.each(["BLOCKED", "ARCHIVED", "deleted"])("does not automate for %s customers", async (status) => {
    const row = conversation();
    mocks.db.conversation.findFirst.mockResolvedValue({ ...row, customer: { ...row.customer, status, deletedAt: status === "deleted" ? new Date() : null } });
    expect(await new AiAssistantEngineService().handleIncomingMessage(inbound)).toEqual({ skipped: true, reason: "customer_inactive" });
    expect(mocks.db.tenantAiSettings.upsert).not.toHaveBeenCalled();
  });

  it.each(["reserveAiReply", "reserveWhatsappMessage"] as const)("blocks %s for a suspended workspace before usage/credits", async method => {
    mocks.db.tenant.findFirst.mockResolvedValue({ status: "SUSPENDED" });
    await expect(new UsageService()[method](tenantId)).rejects.toMatchObject({ code: "TENANT_INACTIVE" });
    expect(mocks.db.tenantUsageLimit.upsert).not.toHaveBeenCalled();
    expect(mocks.db.tenantCreditBalance.upsert).not.toHaveBeenCalled();
  });

  it("stops before creating outbound records when access is revoked", async () => {
    mocks.db.subscription.findFirst.mockResolvedValue({ ...subscription(), endAt: new Date(0) });
    await expect(whatsAppOutboundService.enqueueConversationText({ ...inbound, text: "hello", origin: "AI" })).rejects.toMatchObject({ code: "SUBSCRIPTION_INACTIVE" });
    expect(mocks.db.whatsAppOutboundJob.create).not.toHaveBeenCalled();
    expect(mocks.db.message.create).not.toHaveBeenCalled();
  });

  it.each(["whatsapp", "simulator"] as const)("rechecks access after flow work for %s", async source => {
    mocks.db.tenantAiSettings.upsert.mockResolvedValue({ modelName: "gpt-4o-mini", handoverKeywords: [] });
    vi.spyOn(ChatbotService.prototype, "executePublishedFlow").mockImplementation(async () => {
      mocks.db.tenant.findFirst.mockResolvedValue({ status: "SUSPENDED" });
      return { handled: true, replies: ["reply"], handover: false } as any;
    });
    const enqueue = vi.spyOn(whatsAppOutboundService, "enqueueConversationText");
    const outgoing = vi.spyOn(MessageProcessingService.prototype, "processOutgoing");
    expect(await new AiAssistantEngineService().handleIncomingMessage({ ...inbound, source })).toEqual({ skipped: true, reason: "tenant_inactive" });
    expect(enqueue).not.toHaveBeenCalled();
    expect(outgoing).not.toHaveBeenCalled();
  });

  it("still replies for an approved workspace with a valid manually renewed subscription", async () => {
    mocks.db.tenant.findFirst.mockResolvedValue({ status: "APPROVED" });
    mocks.db.tenantAiSettings.upsert.mockResolvedValue({ modelName: "gpt-4o-mini", handoverKeywords: [] });
    vi.spyOn(ChatbotService.prototype, "executePublishedFlow").mockResolvedValue({ handled: true, replies: ["LKR 7,500 per month"], handover: false } as any);
    const enqueue = vi.spyOn(whatsAppOutboundService, "enqueueConversationText").mockResolvedValue({ queued: true } as any);
    expect(await new AiAssistantEngineService().handleIncomingMessage(inbound)).toMatchObject({ skipped: false, source: "chatbot_flow" });
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ tenantId, conversationId, origin: "AI" }));
  });
});

describe("queued WhatsApp dispatch", () => {
  const data = { tenantId, conversationId, outboundJobId: "job", internalMessageId: "message", connectionId: "connection", recipient: "+94770000000", text: "reply", origin: "AI" };
  it("rechecks stale reminders before reserving usage or sending", async () => {
    mocks.db.whatsAppOutboundJob.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.whatsAppOutboundJob.findFirst.mockResolvedValue({ status: "PROCESSING" });
    vi.spyOn(AppointmentReminderService.prototype, "assertDispatch").mockRejectedValue(new AppError({ statusCode: 409, code: "REMINDER_BLOCKED", message: "Appointment was cancelled" }));
    const finish = vi.spyOn(AppointmentReminderService.prototype, "finish").mockResolvedValue(undefined);
    vi.spyOn(whatsAppOutboundService, "markFailed").mockResolvedValue(undefined);
    const reserve = vi.spyOn(UsageService.prototype, "reserveWhatsappMessage");
    const provider = vi.spyOn(whatsAppProviderRegistry, "get");
    startWhatsAppOutboundWorker();
    const reminder = { appointmentId: "appointment", eventId: "event" };
    await expect(workerCapture.process({ id: "job", data: { ...data, providerType: "META_CLOUD", reminder }, attemptsMade: 0 })).resolves.toMatchObject({ failed: true });
    expect(reserve).not.toHaveBeenCalled(); expect(provider).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(tenantId, reminder, false, "Appointment was cancelled");
  });
  it("marks a reminder sent only after provider success and preserves template delivery", async () => {
    mocks.db.whatsAppOutboundJob.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.whatsAppOutboundJob.findFirst.mockResolvedValue({ status: "PROCESSING" });
    vi.spyOn(AppointmentReminderService.prototype, "assertDispatch").mockResolvedValue(undefined);
    const finish = vi.spyOn(AppointmentReminderService.prototype, "finish").mockResolvedValue(undefined);
    vi.spyOn(UsageService.prototype, "reserveWhatsappMessage").mockResolvedValue({ source: "plan" } as any);
    vi.spyOn(UsageService.prototype, "recordWhatsappMessage").mockResolvedValue(undefined);
    vi.spyOn(whatsAppOutboundService, "markSent").mockResolvedValue(undefined);
    const sendTemplate = vi.fn(async () => { expect(finish).not.toHaveBeenCalled(); return { providerMessageId: "external" }; });
    const sendText = vi.fn();
    vi.spyOn(whatsAppProviderRegistry, "get").mockReturnValue({ sendTemplate, sendText } as any);
    startWhatsAppOutboundWorker();
    const reminder = { appointmentId: "appointment", eventId: "event" };
    const template = { name: "reminder", languageCode: "en_US", bodyParameters: ["Reminder"] };
    await workerCapture.process({ id: "job", data: { ...data, providerType: "META_CLOUD", reminder, template }, attemptsMade: 0 });
    expect(sendText).not.toHaveBeenCalled(); expect(sendTemplate).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledWith(tenantId, reminder, true);
  });
  it("does not send a reminder again after an acknowledged delivery", async () => {
    mocks.db.whatsAppOutboundJob.updateMany.mockResolvedValue({ count: 0 });
    mocks.db.whatsAppOutboundJob.findFirst.mockResolvedValue({ status: "SENT" });
    const finish = vi.spyOn(AppointmentReminderService.prototype, "finish").mockResolvedValue(undefined);
    const provider = vi.spyOn(whatsAppProviderRegistry, "get");
    startWhatsAppOutboundWorker();
    const reminder = { appointmentId: "appointment", eventId: "event" };
    expect(await workerCapture.process({ id: "job", data: { ...data, providerType: "META_CLOUD", reminder }, attemptsMade: 1 })).toEqual({ alreadySent: true });
    expect(provider).not.toHaveBeenCalled(); expect(finish).toHaveBeenCalledWith(tenantId, reminder, true);
  });
  it.each(["META_CLOUD", "WHATSAPP_WEB_EXPERIMENTAL"])("blocks stale %s jobs and releases reservations without calling the provider", async providerType => {
    mocks.db.whatsAppOutboundJob.updateMany.mockResolvedValue({ count: 1 });
    const reservation = { source: "plan" } as any;
    vi.spyOn(UsageService.prototype, "reserveWhatsappMessage").mockImplementation(async () => {
      mocks.db.tenant.findFirst.mockResolvedValue({ status: "SUSPENDED" });
      return reservation;
    });
    const release = vi.spyOn(UsageService.prototype, "releaseWhatsappReservation").mockResolvedValue(undefined);
    const failed = vi.spyOn(whatsAppOutboundService, "markFailed").mockResolvedValue(undefined);
    const provider = vi.spyOn(whatsAppProviderRegistry, "get");
    startWhatsAppOutboundWorker();
    await expect(workerCapture.process({ id: "job", data: { ...data, providerType }, attemptsMade: 0 })).resolves.toMatchObject({ failed: true });
    expect(provider).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(tenantId, reservation);
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ blocked: true }));
  });

  it.each(["expired", "blocked-customer"])("blocks queued jobs when %s changed after enqueue", async changed => {
    mocks.db.whatsAppOutboundJob.updateMany.mockResolvedValue({ count: 1 });
    vi.spyOn(UsageService.prototype, "reserveWhatsappMessage").mockResolvedValue({ source: "plan" } as any);
    vi.spyOn(UsageService.prototype, "releaseWhatsappReservation").mockResolvedValue(undefined);
    vi.spyOn(whatsAppOutboundService, "markFailed").mockResolvedValue(undefined);
    if (changed === "expired") mocks.db.subscription.findFirst.mockResolvedValue({ ...subscription(), endAt: new Date(0) });
    else mocks.db.conversation.findFirst.mockResolvedValue({ customer: { status: "BLOCKED", deletedAt: null } });
    const provider = vi.spyOn(whatsAppProviderRegistry, "get");
    startWhatsAppOutboundWorker();
    await expect(workerCapture.process({ id: "job", data: { ...data, providerType: "META_CLOUD" }, attemptsMade: 0 })).resolves.toMatchObject({ failed: true });
    expect(provider).not.toHaveBeenCalled();
  });

  it.each(["META_CLOUD", "WHATSAPP_WEB_EXPERIMENTAL"])("dispatches permitted %s jobs normally", async providerType => {
    mocks.db.whatsAppOutboundJob.updateMany.mockResolvedValue({ count: 1 });
    vi.spyOn(UsageService.prototype, "reserveWhatsappMessage").mockResolvedValue({ source: "plan" } as any);
    vi.spyOn(UsageService.prototype, "recordWhatsappMessage").mockResolvedValue(undefined);
    const sent = vi.spyOn(whatsAppOutboundService, "markSent").mockResolvedValue(undefined);
    const sendText = vi.fn().mockResolvedValue({ providerMessageId: "external", rawResponse: {} });
    vi.spyOn(whatsAppProviderRegistry, "get").mockReturnValue({ sendText } as any);
    startWhatsAppOutboundWorker();
    await workerCapture.process({ id: "job", data: { ...data, providerType }, attemptsMade: 0 });
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledTimes(1);
  });
});
