import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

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

import { createApp } from "../../app.js";
import { tenantContext } from "../../presentation/middleware/tenant-context.js";
import { requireActiveSubscription } from "../../presentation/middleware/account-access.js";
import { AuthService } from "./auth-service.js";
import { TokenService } from "../../infrastructure/auth/token-service.js";
import { authCookieNames, clearAuthCookies, setAuthCookies } from "../../shared/http/cookies.js";
import { BillingService } from "./billing-service.js";
import { ChatbotService } from "./chatbot-service.js";
import { DashboardService } from "./dashboard-service.js";
import { MessageProcessingService } from "./message-processing-service.js";
import { CommerceService } from "./commerce-service.js";
import { AppointmentService } from "./appointment-service.js";
import { PrismaMembershipRepository } from "../../infrastructure/repositories/prisma-membership-repository.js";
import { orderInputSchema, type PlatformRole, type ChatbotFlowGraph } from "@novachat/shared-types";

const tenantId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const foreignId = "33333333-3333-4333-8333-333333333333";
const user = { id: userId, email: "test@example.test", name: "Test", isSuperAdmin: false };
const meta = { ipAddress: undefined, userAgent: undefined };
const now = new Date();
const tokens = new TokenService();

beforeEach(() => {
  for (const { fn, name } of mocks.calls) fn.mockReset().mockImplementation(() => { throw new Error(`Unexpected database access: ${name}`); });
  mocks.redisData.clear();
  vi.clearAllMocks();
  mocks.db.$transaction.mockImplementation(async (value: any) => typeof value === "function" ? value(mocks.db) : Promise.all(value));
  mocks.db.tenantMember.findMany.mockResolvedValue([]);
  mocks.db.rolePermission.findMany.mockResolvedValue([]);
});
afterEach(() => vi.restoreAllMocks());

function activeMember(role: PlatformRole = "OWNER") {
  mocks.db.tenantMember.findFirst.mockResolvedValue({ tenantId, role });
  mocks.db.tenant.findFirst.mockResolvedValue({ status: "ACTIVE", rejectionReason: null });
}
function middlewareRequest() {
  return { user, tenant: { id: tenantId, role: "OWNER", permissions: ["*"] }, params: {}, header: () => undefined } as any;
}
function runTenantContext(req: any) {
  return new Promise((resolve) => tenantContext(req, {} as any, resolve));
}

describe("dashboard access and chatbot deletion", () => {
  it("requires authentication for the dashboard", async () => {
    const overview = vi.spyOn(DashboardService.prototype, "overview").mockResolvedValue({} as any);
    expect((await request(createApp()).get("/api/v1/dashboard/overview")).status).toBe(401);
    expect(overview).not.toHaveBeenCalled();
  });

  it("serves current workspace data to a viewer without caching it publicly", async () => {
    activeMember("VIEWER");
    const overview = vi.spyOn(DashboardService.prototype, "overview").mockResolvedValue({ totals: { customers: 4 } } as any);
    const token = tokens.createAccessToken({ user, tenant: { id: tenantId, role: "VIEWER", permissions: [] } });
    const response = await request(createApp()).get("/api/v1/dashboard/overview").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(overview).toHaveBeenCalledWith(tenantId);
    expect(response.body.data).toEqual({ totals: { customers: 4 } });
  });

  it("rejects a dashboard request for a tenant the user cannot access", async () => {
    mocks.db.tenantMember.findFirst.mockResolvedValue(null);
    const overview = vi.spyOn(DashboardService.prototype, "overview").mockResolvedValue({} as any);
    const token = tokens.createAccessToken({ user, tenant: { id: tenantId, role: "OWNER", permissions: ["*"] } });
    const response = await request(createApp()).get("/api/v1/dashboard/overview").set("Authorization", `Bearer ${token}`).set("x-tenant-id", foreignId);
    expect(response.status).toBe(403);
    expect(overview).not.toHaveBeenCalled();
  });

  it("allows authorized chatbot deletion and disables only its tenant's flows", async () => {
    activeMember();
    mocks.db.chatbot.findFirst.mockResolvedValue({ id: foreignId });
    mocks.db.chatbot.update.mockResolvedValue({ id: foreignId });
    const token = tokens.createAccessToken({ user, tenant: { id: tenantId, role: "OWNER", permissions: ["*"] } });
    const response = await request(createApp()).delete(`/api/v1/chatbots/${foreignId}`).set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ deleted: true });
    expect(mocks.db.chatbot.update).toHaveBeenCalledWith({
      where: { id: foreignId, tenantId, deletedAt: null },
      data: { status: "ARCHIVED", deletedAt: expect.any(Date), flows: { updateMany: {
        where: { tenantId, deletedAt: null }, data: { isActive: false, deletedAt: expect.any(Date) }
      } } }
    });
  });

  it("does not mutate a chatbot that belongs to another tenant or was already deleted", async () => {
    mocks.db.chatbot.findFirst.mockResolvedValue(null);
    await expect(new ChatbotService().deleteChatbot(tenantId, foreignId)).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.db.chatbot.findFirst).toHaveBeenCalledWith({ where: { id: foreignId, tenantId, deletedAt: null }, select: { id: true } });
    expect(mocks.db.chatbot.update).not.toHaveBeenCalled();
  });

  it.each(["VIEWER", "AGENT"] as const)("prevents %s chatbot deletion", async (role) => {
    activeMember(role);
    const remove = vi.spyOn(ChatbotService.prototype, "deleteChatbot").mockResolvedValue({ deleted: true });
    const token = tokens.createAccessToken({ user, tenant: { id: tenantId, role: "OWNER", permissions: ["*"] } });
    const response = await request(createApp()).delete(`/api/v1/chatbots/${foreignId}`).set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(403);
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("current tenant access and billing authorization", () => {
  it.each(["PENDING_EMAIL_VERIFICATION", "PENDING_ADMIN_APPROVAL", "SUSPENDED", "REJECTED", "EXPIRED"])("rejects a tenant token after status becomes %s", async (status) => {
    activeMember();
    mocks.db.tenant.findFirst.mockResolvedValue({ status });
    expect(await runTenantContext(middlewareRequest())).toMatchObject({ statusCode: 403 });
  });
  it("rejects a removed membership even if JWT still says OWNER", async () => {
    mocks.db.tenantMember.findFirst.mockResolvedValue(null);
    expect(await runTenantContext(middlewareRequest())).toMatchObject({ statusCode: 403 });
  });
  it("replaces stale role and permissions with current membership", async () => {
    activeMember("VIEWER");
    const req = middlewareRequest();
    expect(await runTenantContext(req)).toBeUndefined();
    expect(req.tenant).toEqual({ id: tenantId, role: "VIEWER", permissions: [] });
  });
  it("excludes deleted memberships, users and tenants in the repository", async () => {
    mocks.db.tenantMember.findFirst.mockResolvedValue(null);
    await new PrismaMembershipRepository().findMembership(userId, tenantId);
    expect(mocks.db.tenantMember.findFirst.mock.calls[0][0].where).toMatchObject({
      userId, tenantId, status: "ACTIVE", deletedAt: null, user: { deletedAt: null }, tenant: { deletedAt: null }
    });
  });
  it.each(["/billing/cancel", "/billing/subscribe", "/billing/upgrade"])("denies VIEWER mutation at %s before reaching a service", async (path) => {
    activeMember("VIEWER");
    // Even a stale token claiming OWNER/* must not grant access.
    const token = tokens.createAccessToken({ user, tenant: { id: tenantId, role: "OWNER", permissions: ["*"] } });
    const response = await request(createApp()).post(`/api/v1${path}`).set("Authorization", `Bearer ${token}`).send({});
    expect(response.status).toBe(403);
  });
  it.each(["OWNER", "ADMIN"] as const)("keeps cancellation available to %s", async (role) => {
    activeMember(role);
    const cancel = vi.spyOn(BillingService.prototype, "cancel").mockResolvedValue({} as any);
    const token = tokens.createAccessToken({ user, tenant: { id: tenantId, role } });
    const response = await request(createApp()).post("/api/v1/billing/cancel").set("Authorization", `Bearer ${token}`).send({ cancelAtPeriodEnd: true });
    expect(response.status).toBe(200);
    expect(cancel).toHaveBeenCalledWith(tenantId, { cancelAtPeriodEnd: true });
  });
});

function prepareRefresh(role: PlatformRole = "MANAGER", status = "ACTIVE") {
  mocks.db.refreshToken.findUnique.mockResolvedValue({ id: "refresh", userId, revokedAt: null, expiresAt: new Date(Date.now() + 60000), user });
  mocks.db.refreshToken.update.mockResolvedValue({});
  mocks.db.refreshToken.create.mockResolvedValue({});
  mocks.db.tenantMember.findMany.mockResolvedValue([{
    role, tenant: { id: tenantId, name: "Workspace", slug: "workspace", status, subscriptions: [], createdAt: now }
  }]);
}

describe("tenant session refresh", () => {
  it("preserves selection while recomputing current role/permissions", async () => {
    prepareRefresh("VIEWER");
    const result = await new AuthService().refresh("synthetic-refresh", meta, tenantId);
    expect(tokens.verifyAccessToken(result.accessToken)).toMatchObject({ sub: userId, tenantId, role: "VIEWER", permissions: ["conversations.read"] });
    expect(result.activeTenant?.id).toBe(tenantId);
  });
  it.each([foreignId, undefined])("does not invent access for an unknown/missing selection (%s)", async (selection) => {
    prepareRefresh();
    const result = await new AuthService().refresh("synthetic-refresh", meta, selection);
    expect(tokens.verifyAccessToken(result.accessToken).tenantId).toBeUndefined();
    expect(result.activeTenant).toBeNull();
  });
  it("clears tenant context if the membership is removed", async () => {
    prepareRefresh();
    mocks.db.tenantMember.findMany.mockResolvedValue([]);
    const result = await new AuthService().refresh("synthetic-refresh", meta, tenantId);
    expect(result.activeTenant).toBeNull();
  });
  it.each(["SUSPENDED", "PENDING_ADMIN_APPROVAL"])("does not renew access to a %s tenant", async (status) => {
    prepareRefresh("OWNER", status);
    const result = await new AuthService().refresh("synthetic-refresh", meta, tenantId);
    expect(tokens.verifyAccessToken(result.accessToken).tenantId).toBeUndefined();
  });
  it("rejects revoked refresh tokens", async () => {
    prepareRefresh();
    mocks.db.refreshToken.findUnique.mockResolvedValue({ revokedAt: now });
    await expect(new AuthService().refresh("revoked", meta, tenantId)).rejects.toMatchObject({ statusCode: 401 });
    expect(mocks.db.refreshToken.create).not.toHaveBeenCalled();
  });
  it("uses an HttpOnly workspace preference and clears it on logout", () => {
    const res = { cookie: vi.fn(), clearCookie: vi.fn() } as any;
    setAuthCookies(res, { accessToken: "synthetic", tenantId });
    expect(res.cookie).toHaveBeenCalledWith(authCookieNames.tenantId, tenantId, expect.objectContaining({ httpOnly: true, path: "/" }));
    clearAuthCookies(res);
    expect(res.clearCookie).toHaveBeenCalledWith(authCookieNames.tenantId, expect.anything());
  });
  it("refresh route preserves workspace after access cookie expires", async () => {
    prepareRefresh();
    const response = await request(createApp()).post("/api/v1/auth/refresh")
      .set("Cookie", [`${authCookieNames.refreshToken}=synthetic-refresh; ${authCookieNames.tenantId}=${tenantId}`])
      .set("x-novachat-csrf", "same-origin").send({});
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ activeTenant: { id: tenantId, role: "MANAGER" } });
    const cookies = response.headers["set-cookie"] as string[];
    const accessCookie = cookies.find((cookie) => cookie.startsWith(`${authCookieNames.accessToken}=`))!;
    const token = decodeURIComponent(accessCookie.split(";")[0]!.split("=")[1]!);
    expect(tokens.verifyAccessToken(token).tenantId).toBe(tenantId);
  });
});

describe("order tenant references", () => {
  beforeEach(() => {
    mocks.db.tenantMember.findMany.mockResolvedValue([]);
    mocks.db.order.findFirst.mockResolvedValue({ id: "order", customerId: null, conversationId: null });
    mocks.db.customer.findFirst.mockResolvedValue({ id: foreignId });
    mocks.db.conversation.findFirst.mockResolvedValue({ id: foreignId });
    mocks.db.order.count.mockResolvedValue(0);
    mocks.db.order.create.mockResolvedValue({ id: "order" });
    mocks.db.order.update.mockResolvedValue({ id: "order" });
    mocks.db.orderItem.createMany.mockResolvedValue({});
    mocks.db.orderTimelineEvent.create.mockResolvedValue({});
    mocks.db.order.findUniqueOrThrow.mockResolvedValue({ id: "order", customer: null, items: [], timeline: [], createdAt: now, updatedAt: now });
  });
  it.each(["customer", "conversation"] as const)("rejects a foreign %s on both create and update", async (model) => {
    mocks.db[model].findFirst.mockResolvedValue(null);
    const reference = { [`${model}Id`]: foreignId };
    const service = new CommerceService();
    await expect(service.createOrder(tenantId, orderInputSchema.parse({ ...reference, items: [{ name: "Manual", quantity: 1, unitPrice: 10 }] }), { userId })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.updateOrder(tenantId, "order", reference, { userId })).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.db.order.create).not.toHaveBeenCalled();
    expect(mocks.db.order.update).not.toHaveBeenCalled();
    expect(mocks.db[model].findFirst.mock.calls[0][0].where).toEqual({ id: foreignId, tenantId, deletedAt: null });
  });
  it("allows same-tenant references and manual orders without references", async () => {
    const service = new CommerceService();
    const input = orderInputSchema.parse({ customerId: foreignId, conversationId: foreignId, items: [{ name: "Manual", quantity: 1, unitPrice: 10 }] });
    await expect(service.createOrder(tenantId, input, { userId })).resolves.toMatchObject({ id: "order" });
    await expect(service.updateOrder(tenantId, "order", { customerId: foreignId }, { userId })).resolves.toMatchObject({ id: "order" });
    await expect(service.createOrder(tenantId, orderInputSchema.parse({ items: [{ name: "Manual", quantity: 1, unitPrice: 10 }] }), { userId })).resolves.toMatchObject({ id: "order" });
  });
});

describe("customer data and channel isolation", () => {
  it("preserves custom fields and creates separate threads per WhatsApp/simulator account", async () => {
    const customer = { id: "customer", phone: "+15550000001", name: "Customer", whatsappWaId: "real-id", customFields: { source: "crm", optedOut: true, vip: true } };
    mocks.db.customer.upsert.mockImplementation(async ({ update }: any) => Object.assign(customer, update));
    mocks.db.whatsAppAccount.findFirstOrThrow.mockImplementation(async ({ where }: any) => ({ id: where.id }));
    mocks.db.whatsAppAccount.upsert.mockResolvedValue({ id: "simulator-account" });
    const conversations: any[] = [];
    mocks.db.conversation.findFirst.mockImplementation(async ({ where }: any) => conversations.find((item) => item.tenantId === where.tenantId && item.customerId === where.customerId && item.whatsappAccountId === where.whatsappAccountId) ?? null);
    mocks.db.conversation.create.mockImplementation(async ({ data }: any) => {
      const item = { ...data, id: `conversation-${conversations.length}` };
      conversations.push(item);
      return item;
    });
    mocks.db.conversation.update.mockResolvedValue({});
    mocks.db.message.create.mockImplementation(async ({ data }: any) => ({ ...data, id: "message", createdAt: now }));
    const service = new MessageProcessingService();
    await service.findOrCreateCustomer({ tenantId, phone: customer.phone });
    const send = (account: string) => service.processIncoming({ tenantId, phone: customer.phone, source: "whatsapp", whatsappAccountId: account, type: "text", text: "Hello" });
    const first = await send("account-A");
    const second = await send("account-B");
    const repeat = await send("account-A");
    const simulator = await service.processIncoming({ tenantId, phone: customer.phone, source: "simulator", type: "text", text: "Hello" });
    expect(customer.customFields).toEqual({ source: "crm", optedOut: true, vip: true });
    expect(customer.whatsappWaId).toBe("real-id");
    expect(first.conversation.id).not.toBe(second.conversation.id);
    expect(repeat.conversation.id).toBe(first.conversation.id);
    expect(simulator.conversation.id).not.toBe(first.conversation.id);
    expect(conversations).toHaveLength(3);
  });
});

function graph(nodes: Array<{ id: string; type: ChatbotFlowGraph["nodes"][number]["type"]; data?: Record<string, unknown> }>, edges?: ChatbotFlowGraph["edges"]): ChatbotFlowGraph {
  return {
    nodes: nodes.map((node) => ({ ...node, data: node.data ?? {}, position: { x: 0, y: 0 } })),
    edges: edges ?? nodes.slice(1).map((node, index) => ({ id: String(index), source: nodes[index]!.id, target: node.id, data: {} }))
  };
}
function published(flowGraph: ChatbotFlowGraph, id = "flow-1") {
  mocks.db.chatbot.findFirst.mockResolvedValue({ flows: [{ id, graph: flowGraph }] });
  mocks.db.conversation.findFirst.mockResolvedValue({ id: "conversation" });
}

describe("chatbot conversation continuation", () => {
  it("hands over legacy webhook flows without claiming an external action succeeded", async () => {
    published(graph([{ id: "start", type: "start" }, { id: "hook", type: "api_webhook", data: { fallbackMessage: "Your external order is confirmed." } }, { id: "end", type: "end" }]));
    const result = await new ChatbotService().executePublishedFlow(tenantId, "Confirm", "conversation");
    expect(result).toMatchObject({ handled: true, handover: true, reason: "webhook_unsupported", visitedNodeIds: [] });
    expect(result.replies).toEqual(["A team member needs to help with this request. No external action has been performed."]);
    expect(mocks.redisData.size).toBe(0);
  });
  it("resumes two questions across service instances, then clears the completed cursor", async () => {
    published(graph([{ id: "start", type: "start" }, { id: "name", type: "question", data: { message: "Name?" } }, { id: "email", type: "collect_info", data: { prompt: "Email?" } }, { id: "end", type: "end", data: { message: "Thanks" } }]));
    expect((await new ChatbotService().executePublishedFlow(tenantId, "Hi", "conversation")).replies).toEqual(["Name?"]);
    const second = await new ChatbotService().executePublishedFlow(tenantId, "Alice", "conversation");
    expect(second.replies).toEqual(["Email?"]);
    expect(second.state?.answers).toEqual({ name: "Alice" });
    const third = await new ChatbotService().executePublishedFlow(tenantId, "alice@example.test", "conversation");
    expect(third.replies).toEqual(["Thanks"]);
    expect(third.reason).toBe("ended");
    expect(mocks.redisData.size).toBe(0);
  });
  it("isolates waiting states between tenants and conversations", async () => {
    published(graph([{ id: "start", type: "start" }, { id: "q", type: "question", data: { message: "Question?" } }, { id: "end", type: "end" }]));
    const service = new ChatbotService();
    await service.executePublishedFlow(tenantId, "Hi", "conversation");
    expect((await service.executePublishedFlow(foreignId, "Hi", "conversation")).replies).toEqual(["Question?"]);
    expect((await service.executePublishedFlow(tenantId, "Hi", "other-conversation")).replies).toEqual(["Question?"]);
    expect((await service.executePublishedFlow(tenantId, "answer", "conversation")).reason).toBe("ended");
  });
  it("rejects a conversation outside the tenant before reading state", async () => {
    mocks.db.conversation.findFirst.mockResolvedValue(null);
    await expect(new ChatbotService().executePublishedFlow(tenantId, "Hi", foreignId)).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.redis.get).not.toHaveBeenCalled();
  });
  it("starts the new version when the published flow changes", async () => {
    const flow = graph([{ id: "start", type: "start" }, { id: "q", type: "question", data: { message: "Question?" } }, { id: "end", type: "end" }]);
    published(flow);
    const service = new ChatbotService();
    await service.executePublishedFlow(tenantId, "Hi", "conversation");
    published(flow, "flow-2");
    expect((await service.executePublishedFlow(tenantId, "answer", "conversation")).replies).toEqual(["Question?"]);
  });
  it("waits for a button selection and chooses the matching branch on reply", async () => {
    published(graph([
      { id: "start", type: "start" }, { id: "choice", type: "buttons", data: { buttons: ["Sales", "Support"] } },
      { id: "sales", type: "end", data: { message: "Sales selected" } }, { id: "support", type: "end", data: { message: "Support selected" } }
    ], [
      { id: "a", source: "start", target: "choice", data: {} },
      { id: "b", source: "choice", target: "sales", label: "Sales", data: {} },
      { id: "c", source: "choice", target: "support", label: "Support", data: {} }
    ]));
    const service = new ChatbotService();
    expect((await service.executePublishedFlow(tenantId, "Hi", "conversation")).reason).toBe("waiting_for_customer");
    expect((await service.executePublishedFlow(tenantId, "Support", "conversation")).replies).toEqual(["Support selected"]);
  });
  it("supports continuation in the preview without creating live conversation state", async () => {
    const flowGraph = graph([{ id: "start", type: "start" }, { id: "q", type: "question", data: { message: "Question?" } }, { id: "end", type: "end" }]);
    const flow = { id: "flow", graph: flowGraph, isActive: true, createdAt: now, updatedAt: now };
    mocks.db.chatbot.findFirst.mockResolvedValue({ flows: [flow], createdAt: now, updatedAt: now });
    const service = new ChatbotService();
    const first = await service.test(tenantId, "chatbot", { message: "Hi" });
    const second = await service.test(tenantId, "chatbot", { message: "Answer", state: first.result.state });
    expect(second.result.reason).toBe("ended");
    expect(mocks.redis.set).not.toHaveBeenCalled();
  });
});

describe("billing plan defaults", () => {
  it("seeds missing plans without overwriting edited or disabled plans", async () => {
    const plans = new Map<string, any>([["starter", { code: "starter", name: "Custom", priceMonthly: 999, limits: { custom: true }, isActive: false, deletedAt: now }]]);
    mocks.db.plan.upsert.mockImplementation(async ({ where, update, create }: any) => {
      const existing = plans.get(where.code);
      if (existing) return Object.assign(existing, update);
      plans.set(where.code, create);
      return create;
    });
    mocks.db.plan.findMany.mockResolvedValue([]);
    await new BillingService().plans();
    expect(plans.get("starter")).toEqual({ code: "starter", name: "Custom", priceMonthly: 999, limits: { custom: true }, isActive: false, deletedAt: now });
    expect(plans.size).toBeGreaterThan(1);
    for (const [{ update }] of mocks.db.plan.upsert.mock.calls) expect(update).toEqual({});
  });
});

describe("subscription renewal", () => {
  it.each([null, new Date("2026-01-01T00:00:00Z")])("keeps an expired trial blocked until an administrator renews it (%s)", async (endAt) => {
    mocks.db.subscription.findFirst.mockResolvedValue({ status: "TRIALING", endAt, currentPeriodEnd: new Date("2026-01-01T00:00:00Z") });
    const checkAccess = () => new Promise<any>((resolve) => requireActiveSubscription(middlewareRequest(), {} as any, resolve));
    expect(await checkAccess()).toMatchObject({ code: "SUBSCRIPTION_INACTIVE" });
    await expect(new BillingService().upgrade(tenantId, { planCode: "starter", provider: "manual" })).rejects.toMatchObject({ statusCode: 403 });
    expect(await checkAccess()).toMatchObject({ code: "SUBSCRIPTION_INACTIVE" });
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
    expect(mocks.db.subscription.create).not.toHaveBeenCalled();
    expect(mocks.db.payment.create).not.toHaveBeenCalled();
  });
  it("denies a tenant owner the platform subscription renewal endpoint", async () => {
    activeMember("OWNER");
    const token = tokens.createAccessToken({ user, tenant: { id: tenantId, role: "OWNER", permissions: ["*"] } });
    const response = await request(createApp()).post(`/api/v1/admin/tenants/${tenantId}/subscription/renew`).set("Authorization", `Bearer ${token}`).send({});
    expect(response.status).toBe(403);
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
  });
});

describe("appointment availability timezone", () => {
  function window(timezone: string, dayOfWeek: number, startsAt: string, endsAt: string) {
    mocks.db.staffAvailability.findMany.mockResolvedValue([{ staffUserId: userId, staff: { name: "Staff" }, timezone, dayOfWeek, startsAt, endsAt }]);
    mocks.db.appointment.findFirst.mockResolvedValue(null);
  }
  it("converts Colombo 09:00 to 03:30Z and uses that instant for conflicts", async () => {
    window("Asia/Colombo", 4, "09:00", "09:30");
    mocks.db.appointment.findFirst.mockResolvedValue({ id: "busy" });
    const result = await new AppointmentService().availability(tenantId, { date: "2026-09-17", timezone: "Asia/Colombo" });
    expect(result.slots).toEqual([{ staffUserId: userId, staffName: "Staff", startsAt: "2026-09-17T03:30:00.000Z", endsAt: "2026-09-17T04:00:00.000Z", available: false }]);
    expect(mocks.db.appointment.findFirst.mock.calls[0][0].where).toMatchObject({ tenantId, startsAt: { lt: new Date("2026-09-17T04:00Z") }, endsAt: { gt: new Date("2026-09-17T03:30Z") } });
  });
  it("includes a previous staff-local date when it falls on the requested viewer day", async () => {
    window("America/Los_Angeles", 3, "23:00", "23:30");
    const result = await new AppointmentService().availability(tenantId, { date: "2026-09-17", timezone: "Asia/Colombo" });
    expect(result.slots[0]?.startsAt).toBe("2026-09-17T06:00:00.000Z");
  });
  it("skips nonexistent spring-forward times", async () => {
    window("America/New_York", 0, "02:00", "03:30");
    const result = await new AppointmentService().availability(tenantId, { date: "2026-03-08", timezone: "America/New_York" });
    expect(result.slots.map((slot) => slot.startsAt)).toEqual(["2026-03-08T07:00:00.000Z"]);
  });
  it("returns both distinct fall-back slots without merging them", async () => {
    window("America/New_York", 0, "01:00", "02:00");
    const result = await new AppointmentService().availability(tenantId, { date: "2026-11-01", timezone: "America/New_York" });
    expect(result.slots.map((slot) => slot.startsAt)).toEqual(["2026-11-01T05:00:00.000Z", "2026-11-01T05:30:00.000Z", "2026-11-01T06:00:00.000Z", "2026-11-01T06:30:00.000Z"]);
  });
});

