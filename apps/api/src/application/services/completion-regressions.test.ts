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

const smtp = vi.hoisted(() => ({ sendMail: vi.fn(), close: vi.fn(), createTransport: vi.fn() }));
vi.mock("nodemailer", () => ({ default: { createTransport: smtp.createTransport } }));
vi.mock("../../infrastructure/logger/logger.js", async () => ({ logger: (await import("pino")).default({ enabled: false }) }));
import { env } from "../../config/env.js";
import { authEmailContent, deliverAuthEmail, enqueueAuthEmail, assertAuthEmailAvailable } from "./auth-email-service.js";
import { authEmailQueue, whatsappOutboundQueue } from "../../infrastructure/queue/queue.js";
import { decryptSecret, encryptSecret } from "../../infrastructure/crypto/secret-crypto.js";
import { TokenService } from "../../infrastructure/auth/token-service.js";
import { PasswordHasher } from "../../infrastructure/auth/password-hasher.js";
import { AuthService } from "./auth-service.js";
import { AiAgentService } from "./ai-agent-service.js";
import { AiAssistantEngineService } from "./ai-assistant-engine-service.js";
import { ChatbotService } from "./chatbot-service.js";
import { ConversationActionService } from "./conversation-action-service.js";
import { CommerceService } from "./commerce-service.js";
import { AppointmentService } from "./appointment-service.js";
import { AppointmentReminderService } from "./appointment-reminder-service.js";
import { allowedAgentTools, executeAgentTool } from "./agent-tool-runtime.js";
import { whatsAppOutboundService } from "./whatsapp-outbound-service.js";
import { OpenAiProvider } from "../../infrastructure/ai/openai-provider.js";
import { UsageService } from "./usage-service.js";
import { KnowledgeService } from "./knowledge-service.js";
import { appointmentInputSchema } from "@novachat/shared-types";

const tenantId = "11111111-1111-4111-8111-111111111111";
const conversationId = "22222222-2222-4222-8222-222222222222";
const productId = "33333333-3333-4333-8333-333333333333";
const customerId = "44444444-4444-4444-8444-444444444444";
const agentId = "55555555-5555-4555-8555-555555555555";
const serviceId = "66666666-6666-4666-8666-666666666666";
const staffId = "77777777-7777-4777-8777-777777777777";
const future = () => new Date(Date.now() + 3600_000);
const conversation = () => ({ id: conversationId, tenantId, customerId, aiEnabled: true, humanHandover: false, whatsappAccountId: "account", customer: { id: customerId, name: "Test Customer", phone: "+94770000000", status: "ACTIVE", deletedAt: null }, tenant: { timezone: "Asia/Colombo" }, whatsappAccount: { id: "account", onboardingMethod: "MANUAL", phoneNumberId: "123" }, messages: [{ direction: "INBOUND", text: "hello" }] });
const origin = { type: "flow" as const, id: "flow", nodeId: "order" };
const envBefore = { ...env };
beforeEach(() => {
  vi.restoreAllMocks();
  for (const { fn, name } of mocks.calls) fn.mockReset().mockImplementation(() => { throw new Error("Unexpected database access: " + name); });
  mocks.redisData.clear();
  vi.clearAllMocks();
  Object.assign(env, envBefore, { SMTP_HOST: "smtp.example.test", EMAIL_FROM: "test@example.test", SMTP_USER: "test", SMTP_PASS: "synthetic-password", NODE_ENV: "test" });
  smtp.createTransport.mockReturnValue({ sendMail: smtp.sendMail, close: smtp.close });
  smtp.sendMail.mockResolvedValue({ accepted: ["customer@example.test"], rejected: [] });
  mocks.db.$transaction.mockImplementation(async (value: any) => typeof value === "function" ? value(mocks.db) : Promise.all(value));
  mocks.db.$executeRaw.mockResolvedValue(1);
  mocks.db.tenantAiSettings.findUnique.mockResolvedValue(null);
  mocks.db.tenantMember.findMany.mockResolvedValue([{ userId: staffId }]);
  mocks.db.notification.createMany.mockResolvedValue({ count: 1 });
  mocks.db.tenant.findFirst.mockResolvedValue({ status: "ACTIVE" });
  mocks.db.subscription.findFirst.mockResolvedValue({ status: "ACTIVE", endAt: future(), currentPeriodEnd: future() });
  mocks.db.conversation.findFirst.mockResolvedValue(conversation());
});
afterEach(() => { Object.assign(env, envBefore); vi.restoreAllMocks(); });

describe("SMTP and account recovery", () => {
  it("queues encrypted tokens and creates a fragment link", async () => {
    const add = vi.spyOn(authEmailQueue, "add").mockResolvedValue({} as any);
    await expect(enqueueAuthEmail("reset", customerId, "secret-reset-token")).resolves.toBe("queued");
    const job = add.mock.calls[0]![1];
    expect(JSON.stringify(job)).not.toContain("secret-reset-token");
    expect(decryptSecret(job.encryptedToken)).toBe("secret-reset-token");
    const content = authEmailContent("reset", "secret-reset-token");
    expect(content.text).toContain("/reset-password#token=secret-reset-token");
    expect(content.text).not.toContain("?token=");
  });
  it("delivers to the token owner with verified TLS and no secret logging", async () => {
    mocks.db.emailVerificationToken.findUnique.mockResolvedValue({ userId: customerId, usedAt: null, expiresAt: future(), user: { email: "customer@example.test", deletedAt: null, emailVerifiedAt: null } });
    await expect(deliverAuthEmail({ kind: "verify", userId: customerId, encryptedToken: encryptSecret("token") })).resolves.toEqual({ sent: true });
    expect(smtp.sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: "customer@example.test", text: expect.stringContaining("/verify-email#token=token") }));
    expect(smtp.createTransport).toHaveBeenCalledWith(expect.objectContaining({ tls: { rejectUnauthorized: true }, logger: false, disableFileAccess: true }));
    expect(smtp.close).toHaveBeenCalledOnce();
  });
  it.each(["expired", "used", "deleted", "wrong-owner", "already-verified"])("skips %s verification jobs", async state => {
    mocks.db.emailVerificationToken.findUnique.mockResolvedValue({ userId: state === "wrong-owner" ? "other" : customerId, usedAt: state === "used" ? new Date() : null, expiresAt: state === "expired" ? new Date(0) : future(), user: { email: "customer@example.test", deletedAt: state === "deleted" ? new Date() : null, emailVerifiedAt: state === "already-verified" ? new Date() : null } });
    expect(await deliverAuthEmail({ kind: "verify", userId: customerId, encryptedToken: encryptSecret("token") })).toEqual({ skipped: true });
    expect(smtp.sendMail).not.toHaveBeenCalled();
  });
  it("sanitizes SMTP failure details for retry", async () => {
    mocks.db.passwordResetToken.findUnique.mockResolvedValue({ userId: customerId, usedAt: null, expiresAt: future(), user: { email: "customer@example.test", deletedAt: null } });
    smtp.sendMail.mockRejectedValue(new Error("private SMTP response"));
    await expect(deliverAuthEmail({ kind: "reset", userId: customerId, encryptedToken: encryptSecret("token") })).rejects.toThrow("SMTP delivery failed; check the configured mail provider.");
    expect(smtp.close).toHaveBeenCalledOnce();
  });
  it("fails closed in production without email configuration", () => {
    env.NODE_ENV = "production"; env.SMTP_HOST = undefined;
    expect(() => assertAuthEmailAvailable()).toThrow("Email delivery is temporarily unavailable");
  });
  it("resends without exposing a token, invalidates older links, and applies cooldown", async () => {
    mocks.db.user.findFirst.mockResolvedValue({ id: customerId });
    mocks.db.emailVerificationToken.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.emailVerificationToken.create.mockResolvedValue({});
    const add = vi.spyOn(authEmailQueue, "add").mockResolvedValue({} as any);
    const service = new AuthService();
    expect(await service.resendVerification({ email: "customer@example.test" })).toEqual({ verificationToken: null });
    expect(await service.resendVerification({ email: "customer@example.test" })).toEqual({ verificationToken: null });
    expect(add).toHaveBeenCalledOnce();
    expect(mocks.db.emailVerificationToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: customerId, usedAt: null } }));
  });
  it("rejects a concurrent reset-token reuse before changing password", async () => {
    vi.spyOn(PasswordHasher.prototype, "hash").mockResolvedValue("hash");
    mocks.db.passwordResetToken.findUnique.mockResolvedValue({ id: "token-id", userId: customerId, usedAt: null, expiresAt: future(), user: { deletedAt: null } });
    mocks.db.passwordResetToken.updateMany.mockResolvedValue({ count: 0 });
    await expect(new AuthService().resetPassword({ token: "token", password: "NewPassword123!" })).rejects.toThrow("Invalid or expired");
    expect(mocks.db.user.update).not.toHaveBeenCalled();
  });
  it("consumes the reset token and revokes sessions on success", async () => {
    vi.spyOn(PasswordHasher.prototype, "hash").mockResolvedValue("hash");
    mocks.db.passwordResetToken.findUnique.mockResolvedValue({ id: "token-id", userId: customerId, usedAt: null, expiresAt: future(), user: { deletedAt: null } });
    mocks.db.passwordResetToken.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.user.update.mockResolvedValue({}); mocks.db.refreshToken.updateMany.mockResolvedValue({ count: 2 });
    await new AuthService().resetPassword({ token: "token", password: "NewPassword123!" });
    expect(mocks.db.user.update).toHaveBeenCalledWith({ where: { id: customerId }, data: { passwordHash: "hash" } });
    expect(mocks.db.refreshToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: customerId, revokedAt: null } }));
  });
});

describe("active agent routing and permitted tools", () => {
  it("prefers the matching channel agent over the workspace default", async () => {
    mocks.db.aiAgent.findMany.mockResolvedValue([{ id: "default", assignedWhatsappAccountId: null }, { id: agentId, assignedWhatsappAccountId: "account" }]);
    expect(await new AiAgentService().liveAgent(tenantId, "account")).toMatchObject({ id: agentId });
    expect(mocks.db.aiAgent.findMany.mock.calls[0][0].where).toMatchObject({ tenantId, status: "ACTIVE", deletedAt: null });
  });
  it("refuses ambiguous workspace defaults", async () => {
    mocks.db.aiAgent.findMany.mockResolvedValue([{ id: "one", assignedWhatsappAccountId: null }, { id: "two", assignedWhatsappAccountId: null }]);
    await expect(new AiAgentService().liveAgent(tenantId, null)).rejects.toThrow("Multiple active agents");
  });
  it("routes live messages to an active agent even when the legacy assistant is disabled", async () => {
    mocks.db.aiAgent.findMany.mockResolvedValue([{ id: agentId, assignedWhatsappAccountId: "account", assignedChatbotId: null }]);
    mocks.db.tenantAiSettings.upsert.mockResolvedValue({ isEnabled: false, modelName: "gpt-4o-mini", handoverKeywords: [] });
    const reply = vi.spyOn(AiAgentService.prototype, "replyForConversation").mockResolvedValue({ reply: "Agent answer", mode: "live", agentId });
    const flow = vi.spyOn(ChatbotService.prototype, "executePublishedFlow");
    const send = vi.spyOn(whatsAppOutboundService, "enqueueConversationText").mockResolvedValue({ queued: true } as any);
    expect(await new AiAssistantEngineService().handleIncomingMessage({ tenantId, conversationId, source: "whatsapp" })).toMatchObject({ source: "ai_agent", agentId });
    expect(reply).toHaveBeenCalled(); expect(flow).not.toHaveBeenCalled(); expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: "Agent answer" }));
  });
  it("runs only the agent's assigned chatbot before agent fallback", async () => {
    mocks.db.aiAgent.findMany.mockResolvedValue([{ id: agentId, assignedWhatsappAccountId: "account", assignedChatbotId: "flow-chatbot" }]);
    mocks.db.tenantAiSettings.upsert.mockResolvedValue({ isEnabled: false, modelName: "gpt-4o-mini", handoverKeywords: [] });
    const flow = vi.spyOn(ChatbotService.prototype, "executePublishedFlow").mockResolvedValue({ handled: true, replies: ["Flow answer"], handover: false } as any);
    vi.spyOn(whatsAppOutboundService, "enqueueConversationText").mockResolvedValue({ queued: true } as any);
    const reply = vi.spyOn(AiAgentService.prototype, "replyForConversation");
    await new AiAssistantEngineService().handleIncomingMessage({ tenantId, conversationId, source: "whatsapp" });
    expect(flow).toHaveBeenCalledWith(tenantId, "hello", conversationId, "flow-chatbot"); expect(reply).not.toHaveBeenCalled();
  });
  it("requires an allowed action as well as a tool permission", async () => {
    const agent = { id: agentId, toolPermissions: ["create_draft_order", "confirm_order"], allowedActions: [], knowledgeDocumentIds: [] };
    expect(allowedAgentTools(agent)).toEqual([]);
    await expect(executeAgentTool(tenantId, agent, "create_draft_order", { productId })).rejects.toThrow("cannot use");
  });
  it("keeps playground mutations as previews", async () => {
    const agent = { id: agentId, toolPermissions: ["create_draft_order"], allowedActions: ["create_draft_order"], knowledgeDocumentIds: [] };
    const prepare = vi.spyOn(ConversationActionService.prototype, "prepare");
    expect(await executeAgentTool(tenantId, agent, "create_draft_order", { productId })).toMatchObject({ stop: true, reply: expect.stringContaining("Preview only") });
    expect(prepare).not.toHaveBeenCalled(); expect(mocks.db.order.create).not.toHaveBeenCalled();
  });
  it("scopes product lookups to listed products in the current tenant", async () => {
    mocks.db.product.findMany.mockResolvedValue([]);
    await executeAgentTool(tenantId, { id: agentId, toolPermissions: ["search_products"], allowedActions: [], knowledgeDocumentIds: [] }, "search_products", { query: "plan" });
    expect(mocks.db.product.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId, status: { in: ["ACTIVE", "OUT_OF_STOCK"] }, isActive: true, deletedAt: null }) }));
  });
  it("feeds actual read-tool results into the next model turn", async () => {
    mocks.db.tenantAiSettings.findUnique.mockResolvedValue({ businessCategory: "SALON", businessName: "Test salon", businessDescription: "Salon appointments", services: ["Haircuts"], policies: ["Confirm availability before booking"] });
    mocks.db.aiAgent.findFirst.mockResolvedValue({ id: agentId, name: "Sales", status: "ACTIVE", provider: "OPENAI", modelName: "gpt-4o-mini", temperature: 0.2, systemPrompt: "Help customers", supportedLanguages: ["English"], toolPermissions: ["search_products"], allowedActions: [], knowledgeDocumentIds: [], handoverRules: [] });
    mocks.db.aiAgent.update.mockResolvedValue({}); mocks.db.aiLog.create.mockResolvedValue({});
    mocks.db.product.findMany.mockResolvedValue([{ id: productId, name: "NovaTech", price: 7500, currency: "LKR" }]);
    vi.spyOn(KnowledgeService.prototype, "semanticSearch").mockResolvedValue([]);
    vi.spyOn(UsageService.prototype, "reserveAiReply").mockResolvedValue({ modelName: "gpt-4o-mini" } as any);
    const usage = vi.spyOn(UsageService.prototype, "recordAiUsage").mockResolvedValue(undefined as any);
    const generate = vi.spyOn(OpenAiProvider.prototype, "generateReply")
      .mockResolvedValueOnce({ text: "", promptTokens: 20, outputTokens: 5, confidence: 1, toolCalls: [{ id: "tool1", type: "function", function: { name: "search_products", arguments: '{"query":"NovaTech"}' } }] })
      .mockImplementationOnce(async input => {
        expect(input.messages).toContainEqual(expect.objectContaining({ role: "tool", tool_call_id: "tool1", content: expect.stringContaining('"price":7500') }));
        return { text: "NovaTech is LKR 7,500.", promptTokens: 25, outputTokens: 6, confidence: 1 };
      });
    expect(await new AiAgentService().test(tenantId, agentId, { message: "How much?" })).toMatchObject({ mode: "preview", reply: "NovaTech is LKR 7,500." });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[0]?.[0].messages[0]?.content).toContain("Haircuts");
    expect(generate.mock.calls[0]?.[0].messages[0]?.content).not.toMatch(/budget range|software project|campus|viva/i);
    expect(usage).toHaveBeenCalledWith(expect.objectContaining({ promptTokens: 45, outputTokens: 11 }));
  });
  it("refuses activation when another active agent owns the same scope", async () => {
    mocks.db.aiAgent.findFirst.mockResolvedValueOnce({ id: agentId, provider: "OPENAI", assignedWhatsappAccountId: null }).mockResolvedValueOnce({ id: "other" });
    await expect(new AiAgentService().setStatus(tenantId, agentId, "ACTIVE")).rejects.toThrow("Another active agent");
    expect(mocks.db.aiAgent.update).not.toHaveBeenCalled();
  });
  it("refuses activation of an unimplemented provider", async () => {
    mocks.db.aiAgent.findFirst.mockResolvedValue({ id: agentId, provider: "GEMINI", assignedWhatsappAccountId: null });
    await expect(new AiAgentService().setStatus(tenantId, agentId, "ACTIVE")).rejects.toThrow("implemented OpenAI provider");
    expect(mocks.db.aiAgent.update).not.toHaveBeenCalled();
  });
});

describe("confirmed conversation actions", () => {
  beforeEach(() => {
    mocks.db.product.findFirst.mockResolvedValue({ id: productId, name: "NovaTech package", price: 7500, currency: "LKR", stockQuantity: 50 });
    mocks.db.order.findFirst.mockResolvedValue(null); mocks.db.appointment.findFirst.mockResolvedValue(null);
  });
  it("waits for confirmation, binds the real customer, and does not create twice", async () => {
    const create = vi.spyOn(CommerceService.prototype, "createOrder").mockResolvedValue({ id: "saved", orderNumber: "N-1", currency: "LKR", totalAmount: 7500 } as any);
    const actions = new ConversationActionService();
    expect(await actions.prepare(tenantId, conversationId, { kind: "order", productId }, origin)).toMatchObject({ done: false, reply: expect.stringContaining("LKR 7500.00") });
    expect(create).not.toHaveBeenCalled();
    expect(await actions.respond(tenantId, conversationId, "maybe", origin)).toMatchObject({ done: false });
    expect(create).not.toHaveBeenCalled();
    const result = await actions.respond(tenantId, conversationId, "YES", origin);
    expect(result).toMatchObject({ done: true, recordId: "saved" });
    expect(create).toHaveBeenCalledWith(tenantId, expect.objectContaining({ customerId, conversationId, status: "DRAFT", paymentStatus: "PENDING", currency: "LKR" }), { userId: null }, expect.any(String), { productId, price: 7500, currency: "LKR" });
    await actions.respond(tenantId, conversationId, "YES", origin);
    expect(create).toHaveBeenCalledOnce();
  });
  it("requires fresh confirmation if price changes", async () => {
    const actions = new ConversationActionService();
    await actions.prepare(tenantId, conversationId, { kind: "order", productId }, origin);
    mocks.db.product.findFirst.mockResolvedValue({ id: productId, name: "Package", price: 8000, currency: "LKR", stockQuantity: 50 });
    const create = vi.spyOn(CommerceService.prototype, "createOrder");
    expect(await actions.respond(tenantId, conversationId, "YES", origin)).toMatchObject({ done: false, reply: expect.stringContaining("8000.00") });
    expect(create).not.toHaveBeenCalled();
  });
  it("recovers a committed record before revalidating availability on retry", async () => {
    const actions = new ConversationActionService();
    await actions.prepare(tenantId, conversationId, { kind: "order", productId }, origin);
    mocks.db.order.findFirst.mockResolvedValue({ id: "already-saved" });
    mocks.db.product.findFirst.mockRejectedValue(new Error("must not revalidate"));
    expect(await actions.respond(tenantId, conversationId, "YES", origin)).toMatchObject({ done: true, recordId: "already-saved" });
  });
  it("cancel and expired confirmations never write", async () => {
    const actions = new ConversationActionService();
    const create = vi.spyOn(CommerceService.prototype, "createOrder");
    await actions.prepare(tenantId, conversationId, { kind: "order", productId }, origin);
    expect(await actions.respond(tenantId, conversationId, "CANCEL", origin)).toMatchObject({ done: true, reply: expect.stringContaining("No order") });
    await actions.prepare(tenantId, conversationId, { kind: "order", productId }, origin);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 700_000);
    expect(await actions.respond(tenantId, conversationId, "YES", origin)).toMatchObject({ done: true, reply: expect.stringContaining("expired") });
    expect(create).not.toHaveBeenCalled();
  });
  it("blocks confirmation after subscription expiry", async () => {
    const actions = new ConversationActionService();
    await actions.prepare(tenantId, conversationId, { kind: "order", productId }, origin);
    mocks.db.subscription.findFirst.mockResolvedValue(null);
    await expect(actions.respond(tenantId, conversationId, "YES", origin)).rejects.toMatchObject({ code: "SUBSCRIPTION_INACTIVE" });
    expect(mocks.db.order.create).not.toHaveBeenCalled();
  });
  it("saves a booking only for a real available slot after confirmation", async () => {
    const startsAt = future().toISOString();
    mocks.db.serviceOffering.findFirst.mockResolvedValue({ id: serviceId, name: "Consultation" });
    mocks.db.tenantMember.findFirst.mockResolvedValue({ userId: staffId });
    vi.spyOn(AppointmentService.prototype, "availability").mockResolvedValue({ slots: [{ startsAt, available: true }] } as any);
    const create = vi.spyOn(AppointmentService.prototype, "createAppointment").mockResolvedValue({ id: "booking", startsAt, timezone: "Asia/Colombo" } as any);
    const actions = new ConversationActionService();
    await actions.prepare(tenantId, conversationId, { kind: "booking", serviceId, staffUserId: staffId, startsAt }, origin);
    expect(create).not.toHaveBeenCalled();
    expect(await actions.respond(tenantId, conversationId, "YES", origin)).toMatchObject({ recordId: "booking", done: true });
    expect(create).toHaveBeenCalledWith(tenantId, expect.objectContaining({ customerId, conversationId, status: "CONFIRMED", staffUserId: staffId }), { userId: null }, expect.any(String));
  });
  it("rechecks overlapping bookings inside the database transaction", async () => {
    mocks.db.serviceOffering.findFirst.mockResolvedValue({ id: serviceId, name: "Consultation", durationMinutes: 30 });
    mocks.db.tenantMember.findFirst.mockResolvedValue({ id: staffId });
    mocks.db.customer.findFirst.mockResolvedValue({ id: customerId });
    mocks.db.appointment.findFirst.mockResolvedValue({ id: "existing-booking" });
    await expect(new AppointmentService().createAppointment(tenantId, appointmentInputSchema.parse({ title: "Consultation", customerId, serviceId, staffUserId: staffId, startsAt: future(), timezone: "Asia/Colombo" }), { userId: null })).rejects.toThrow("already has an appointment");
    expect(mocks.db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
    expect(mocks.db.appointment.create).not.toHaveBeenCalled();
  });
  it("runs a published order node through confirmation and resumes the flow", async () => {
    const graph = { nodes: [ { id: "start", type: "start", position: { x: 0, y: 0 }, data: { label: "Start" } }, { id: "order", type: "create_order", position: { x: 0, y: 1 }, data: { label: "Order", productId, quantity: 1 } }, { id: "end", type: "end", position: { x: 0, y: 2 }, data: { label: "End", message: "Thank you" } } ], edges: [{ id: "a", source: "start", target: "order" }, { id: "b", source: "order", target: "end" }] };
    mocks.db.chatbot.findFirst.mockResolvedValue({ flows: [{ id: "flow", graph }] });
    const create = vi.spyOn(CommerceService.prototype, "createOrder").mockResolvedValue({ id: "saved", orderNumber: "N-1", currency: "LKR", totalAmount: 7500 } as any);
    const service = new ChatbotService();
    expect(await service.executePublishedFlow(tenantId, "order", conversationId)).toMatchObject({ reason: "waiting_for_customer" });
    expect(create).not.toHaveBeenCalled();
    const done = await service.executePublishedFlow(tenantId, "YES", conversationId);
    expect(done.replies.join(" ")).toContain("Draft order N-1 was saved");
    expect(done.reason).toBe("ended"); expect(create).toHaveBeenCalledOnce();
    await service.executePublishedFlow(tenantId, "order again", conversationId);
    const cancelled = await service.executePublishedFlow(tenantId, "CANCEL", conversationId);
    expect(cancelled.reason).toBe("action_cancelled");
    expect(cancelled.replies.join(" ")).not.toContain("Thank you");
    expect(create).toHaveBeenCalledOnce();
  });
});

describe("appointment reminder delivery", () => {
  const appointmentId = productId, eventId = serviceId;
  const reference = { appointmentId, eventId };
  let appointment: any, event: any;
  beforeEach(() => {
    appointment = { id: appointmentId, tenantId, conversationId, customerId, staffUserId: staffId, title: "Consultation", timezone: "Asia/Colombo", status: "CONFIRMED", startsAt: future(), reminderScheduledAt: new Date(Date.now() - 1000), reminderSentAt: null };
    event = { id: eventId, metadata: { channel: "WHATSAPP", message: "Reminder", startsAt: appointment.startsAt.toISOString(), scheduledAt: appointment.reminderScheduledAt.toISOString(), state: "SCHEDULED" } };
    mocks.db.appointment.findFirst.mockImplementation(async () => appointment);
    mocks.db.appointmentTimelineEvent.findFirst.mockImplementation(async () => event);
    mocks.db.appointmentTimelineEvent.update.mockResolvedValue({});
    mocks.db.appointment.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.message.findFirst.mockResolvedValue({ createdAt: new Date() });
    mocks.db.message.upsert.mockResolvedValue({ id: eventId });
    mocks.db.whatsAppOutboundJob.upsert.mockResolvedValue({ id: eventId });
  });
  it("queues customer reminders with stable IDs, never marking sent at schedule time", async () => {
    const add = vi.spyOn(whatsappOutboundQueue, "add").mockResolvedValue({} as any);
    const reminders = new AppointmentReminderService();
    await reminders.dispatch(tenantId, reference); await reminders.dispatch(tenantId, reference);
    expect(add).toHaveBeenCalledTimes(2);
    for (const call of add.mock.calls) expect(call).toEqual(["send-reminder", expect.objectContaining({ tenantId, reminder: reference, internalMessageId: eventId, outboundJobId: eventId }), { jobId: eventId, attempts: 3 }]);
    expect(mocks.db.appointment.updateMany).not.toHaveBeenCalled();
  });
  it.each(["cancelled", "rescheduled", "replaced", "past", "sent"])("blocks %s reminders before queueing", async state => {
    if (state === "cancelled") appointment.status = "CANCELLED";
    if (state === "rescheduled") appointment.startsAt = new Date(Date.now() + 7200_000);
    if (state === "replaced") event.id = "new-event";
    if (state === "past") appointment.startsAt = new Date(0);
    if (state === "sent") appointment.reminderSentAt = new Date();
    const add = vi.spyOn(whatsappOutboundQueue, "add");
    await expect(new AppointmentReminderService().dispatch(tenantId, reference)).rejects.toMatchObject({ code: "REMINDER_BLOCKED" });
    expect(add).not.toHaveBeenCalled();
  });
  it("refuses cross-customer conversation references", async () => {
    appointment.customerId = "other-customer";
    await expect(new AppointmentReminderService().dispatch(tenantId, reference)).rejects.toThrow("this customer's linked conversation");
    expect(mocks.db.message.upsert).not.toHaveBeenCalled();
  });
  it("requires an approved template outside the customer reply window", async () => {
    mocks.db.message.findFirst.mockResolvedValue({ createdAt: new Date(0) });
    await expect(new AppointmentReminderService().dispatch(tenantId, reference)).rejects.toThrow("reply window has closed");
  });
  it("uses a tenant-scoped approved template with the reminder body", async () => {
    event.metadata.templateId = agentId;
    mocks.db.whatsAppTemplate.findFirst.mockResolvedValue({ name: "appointment_reminder", languageCode: "en_US", bodyText: "Notice: {{1}}", components: [{ type: "BODY" }] });
    const add = vi.spyOn(whatsappOutboundQueue, "add").mockResolvedValue({} as any);
    await new AppointmentReminderService().dispatch(tenantId, reference);
    expect(add.mock.calls[0]![1].template).toEqual({ name: "appointment_reminder", languageCode: "en_US", bodyParameters: ["Reminder"] });
    expect(mocks.db.whatsAppTemplate.findFirst).toHaveBeenCalledWith({ where: { id: agentId, tenantId, deletedAt: null, status: "APPROVED" } });
  });
  it("creates an internal notification before marking the reminder sent", async () => {
    event.metadata.channel = "INTERNAL";
    mocks.db.notification.upsert.mockResolvedValue({});
    await new AppointmentReminderService().dispatch(tenantId, reference);
    expect(mocks.db.notification.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: [expect.objectContaining({ tenantId, userId: staffId, title: "Appointment reminder" })], skipDuplicates: true }));
    expect(mocks.db.appointment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { reminderSentAt: expect.any(Date) } }));
  });
  it("saves a schedule without claiming delivery", async () => {
    event.createdAt = new Date(Date.now() - 1000);
    mocks.db.appointment.update.mockResolvedValue({});
    mocks.db.appointmentTimelineEvent.create.mockResolvedValue({});
    const result = await new AppointmentReminderService().schedule(tenantId, appointmentId, { channel: "WHATSAPP" }, staffId);
    expect(result).toMatchObject({ scheduled: true, channel: "WHATSAPP" });
    expect(mocks.db.appointment.update).toHaveBeenCalledWith({ where: { id: appointmentId }, data: { reminderScheduledAt: expect.any(Date), reminderSentAt: null } });
    expect(mocks.db.appointmentTimelineEvent.create.mock.calls[0][0].data.metadata).toMatchObject({ state: "SCHEDULED", channel: "WHATSAPP" });
  });
  it("marks delivery failures without setting reminderSentAt", async () => {
    await new AppointmentReminderService().finish(tenantId, reference, false, "Provider unavailable");
    expect(mocks.db.appointmentTimelineEvent.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ message: "Reminder failed: Provider unavailable" }) }));
    expect(mocks.db.appointment.updateMany).toHaveBeenCalledWith({ where: { id: appointmentId, tenantId }, data: { reminderScheduledAt: null } });
  });
  it("records an incomplete legacy reminder as failed without poisoning the scan", async () => {
    event.metadata = null;
    mocks.db.appointment.findMany.mockResolvedValueOnce([appointment]).mockResolvedValueOnce([]);
    expect(await new AppointmentReminderService().scan()).toEqual({ checked: 1 });
    expect(mocks.db.appointmentTimelineEvent.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ metadata: { state: "FAILED" } }) }));
    expect(mocks.db.message.upsert).not.toHaveBeenCalled();
  });
});


