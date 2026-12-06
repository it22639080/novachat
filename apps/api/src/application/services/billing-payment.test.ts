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

import { requireActiveSubscription } from "../../presentation/middleware/account-access.js";
import { BillingService } from "./billing-service.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const foreignId = "33333333-3333-4333-8333-333333333333";
const user = { id: userId, email: "test@example.test", name: "Test", isSuperAdmin: false };
const now = new Date();

beforeEach(() => {
  for (const { fn, name } of mocks.calls) fn.mockReset().mockImplementation(() => { throw new Error(`Unexpected database access: ${name}`); });
  mocks.redisData.clear();
  vi.clearAllMocks();
  mocks.db.$transaction.mockImplementation(async (value: any) => typeof value === "function" ? value(mocks.db) : Promise.all(value));
  mocks.db.rolePermission.findMany.mockResolvedValue([]);
  mocks.db.tenant.findFirst.mockResolvedValue({ id: tenantId, status: "ACTIVE" });
});
afterEach(() => vi.restoreAllMocks());

function middlewareRequest() {
  return { user, tenant: { id: tenantId, role: "OWNER", permissions: ["*"] }, params: {}, header: () => undefined } as any;
}

import { Prisma } from "@novachat/database";
import { AdminPlatformService } from "./admin-platform-service.js";
import { nextBillingMonth } from "./subscription-billing.js";
import { UsageService } from "./usage-service.js";
import { AiAssistantEngineService } from "./ai-assistant-engine-service.js";
import { adminRenewSubscriptionSchema } from "@novachat/shared-types";

const renewalInput = () => ({
  planId: foreignId, billingCycle: "MONTHLY" as const,
  endAt: new Date(Date.now() + 40 * 86_400_000).toISOString(),
  paymentReceived: true as const, bankReference: "BANK-TEST-001"
});

function setupRenewal(status: string | null = "EXPIRED") {
  let subscription: any = status ? {
    id: "subscription", tenantId, planId: "old-plan", status,
    endAt: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() - 86_400_000),
    trialEndsAt: now, trialEndAt: now, autoRenew: true, cancelAtPeriodEnd: true
  } : null;
  mocks.db.user.findFirst.mockResolvedValue({ id: userId });
  mocks.db.tenant.findFirst.mockResolvedValue({ id: tenantId, status: "ACTIVE" });
  mocks.db.plan.findFirst.mockResolvedValue({ id: foreignId, name: "NovaTech", limits: {
    aiResponses: 2500, monthlyMessages: 4500, seats: 5, whatsappAccounts: 2, knowledgeBaseStorageLimitBytes: 104857600
  } });
  mocks.db.subscription.findFirst.mockImplementation(async () => subscription);
  mocks.db.subscription.update.mockImplementation(async ({ data }: any) => (subscription = { ...subscription, ...data }));
  mocks.db.subscription.create.mockImplementation(async ({ data }: any) => (subscription = { id: "subscription", ...data }));
  for (const model of ["subscription", "invoice", "payment"]) mocks.db[model].updateMany.mockResolvedValue({ count: 0 });
  for (const model of ["tenantUsageLimit", "tenantUsageCounter", "tenantCreditBalance"]) mocks.db[model].upsert.mockResolvedValue({});
  mocks.db.auditLog.create.mockResolvedValue({});
  return { get subscription() { return subscription; } };
}

describe("platform admin bank transfer renewal", () => {
  it.each([null, "EXPIRED", "TRIALING", "CANCELED"])("activates %s with exact expiry, clears trial and syncs saved plan limits", async (status) => {
    setupRenewal(status);
    const input = renewalInput();
    const result = await new AdminPlatformService().renewTenantSubscription(tenantId, input, userId);
    expect(result).toMatchObject({ tenantId, planId: foreignId, status: "ACTIVE", endAt: new Date(input.endAt),
      currentPeriodEnd: new Date(input.endAt), autoRenew: false, cancelAtPeriodEnd: false, trialEndsAt: null, trialEndAt: null });
    expect(mocks.db.tenantUsageLimit.upsert.mock.calls[0][0]).toMatchObject({ where: { tenantId }, update: {
      billingStatus: "ACTIVE", aiMonthlyReplyLimit: 2500, whatsappMonthlyMessageLimit: 4500, billingCycleEnd: new Date(input.endAt)
    } });
    expect(mocks.db.tenantUsageCounter.upsert.mock.calls[0][0].update.aiRepliesUsedThisMonth).toBeUndefined();
    expect(mocks.db.tenantUsageLimit.upsert.mock.calls[0][0].update.dailyAiCostLimit).toBeUndefined();
    expect(mocks.db.tenantUsageLimit.upsert.mock.calls[0][0].update.monthlyAiCostLimit).toBeUndefined();
    expect(mocks.db.tenantCreditBalance.upsert.mock.calls[0][0].update).toEqual({});
    expect(mocks.db.auditLog.create.mock.calls[0][0].data).toMatchObject({ tenantId, actorUserId: userId,
      action: "admin.subscription_renewed", metadata: { bankReference: input.bankReference, endAt: input.endAt } });
    expect(mocks.db.$transaction.mock.calls[0][1]).toEqual({ isolationLevel: "Serializable" });
    expect(await new Promise<any>((resolve) => requireActiveSubscription(middlewareRequest(), {} as any, resolve))).toBeUndefined();
  });

  it("retries the same renewal without extending expiry or recording a second renewal", async () => {
    setupRenewal();
    const admin = new AdminPlatformService(), input = renewalInput();
    await admin.renewTenantSubscription(tenantId, input, userId);
    const second = await admin.renewTenantSubscription(tenantId, input, userId);
    expect(second.endAt).toEqual(new Date(input.endAt));
    expect(mocks.db.subscription.update).toHaveBeenCalledTimes(1);
    expect(mocks.db.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it("preserves remaining access and scopes replacement records to the selected tenant", async () => {
    const state = setupRenewal("ACTIVE");
    state.subscription.endAt = new Date(Date.now() + 20 * 86_400_000);
    await new AdminPlatformService().renewTenantSubscription(tenantId, renewalInput(), userId);
    expect(mocks.db.subscription.findFirst.mock.calls[0][0].where).toMatchObject({ tenantId, deletedAt: null });
    for (const model of ["subscription", "invoice", "payment"]) {
      expect(mocks.db[model].updateMany.mock.calls[0][0].where.tenantId).toBe(tenantId);
    }
    expect(mocks.db.subscription.updateMany.mock.calls[0][0].where.id).toEqual({ not: "subscription" });
  });

  it("rejects a stale renewal that would shorten active access", async () => {
    const state = setupRenewal("ACTIVE");
    state.subscription.endAt = new Date(Date.now() + 60 * 86_400_000);
    await expect(new AdminPlatformService().renewTenantSubscription(tenantId, renewalInput(), userId)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
  });

  it.each([undefined, foreignId])("rejects a missing or non-platform admin (%s)", async (actor) => {
    setupRenewal(); mocks.db.user.findFirst.mockResolvedValue(null);
    await expect(new AdminPlatformService().renewTenantSubscription(tenantId, renewalInput(), actor)).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
  });

  it.each(["missing business", "suspended business", "pending approval", "inactive plan"])("rejects %s", async (problem) => {
    setupRenewal();
    if (problem === "missing business") mocks.db.tenant.findFirst.mockResolvedValue(null);
    if (problem === "suspended business") mocks.db.tenant.findFirst.mockResolvedValue({ status: "SUSPENDED" });
    if (problem === "pending approval") mocks.db.tenant.findFirst.mockResolvedValue({ status: "PENDING_ADMIN_APPROVAL" });
    if (problem === "inactive plan") mocks.db.plan.findFirst.mockResolvedValue(null);
    await expect(new AdminPlatformService().renewTenantSubscription(tenantId, renewalInput(), userId)).rejects.toBeInstanceOf(Error);
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
  });

  it.each(["invalid", "2020-01-01T00:00:00Z"])("rejects invalid/past expiry (%s)", async (endAt) => {
    await expect(new AdminPlatformService().renewTenantSubscription(tenantId, { ...renewalInput(), endAt }, userId)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
  });

  it("requires bank payment confirmation in the schema and service", async () => {
    const input = { ...renewalInput(), paymentReceived: false };
    expect(adminRenewSubscriptionSchema.safeParse(input).success).toBe(false);
    expect(adminRenewSubscriptionSchema.safeParse({ ...renewalInput(), endAt: "invalid" }).success).toBe(false);
    await expect(new AdminPlatformService().renewTenantSubscription(tenantId, input as any, userId)).rejects.toMatchObject({ statusCode: 400 });
  });

  it("requires the selected business to belong to the user on the legacy user-plan endpoint", async () => {
    mocks.db.tenantMember.findFirst.mockResolvedValue(null);
    await expect(new AdminPlatformService().changeUserPlan(userId, { ...renewalInput(), tenantId }, userId)).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.db.tenantMember.findFirst.mock.calls[0][0].where).toMatchObject({ tenantId, userId, role: "OWNER" });
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
  });
});

function setupReview() {
  const limits = { whatsappAccounts: 1, teamMembers: 3, aiMonthlyReplies: 1000, monthlyConversations: 1000,
    monthlyCampaignSends: 1000, knowledgeBaseStorageMb: 250, chatbots: 2, advancedAnalytics: false,
    integrations: false, dailyAiCostLimit: 2, monthlyAiCostLimit: 30 };
  const invoice = { id: "invoice", tenantId, subscriptionId: "pending", status: "OPEN", total: new Prisma.Decimal(7500), currency: "LKR", deletedAt: null };
  const payment: any = { id: "payment", tenantId, subscriptionId: "pending", invoiceId: invoice.id,
    invoice, status: "PENDING", provider: "manual", amount: new Prisma.Decimal(7500), currency: "LKR" };
  const subscription: any = { id: "pending", tenantId, status: "PAST_DUE", endAt: new Date(0),
    plan: { name: "NovaTech", limits }, currentPeriodEnd: new Date(0) };
  mocks.db.user.findFirst.mockResolvedValue({ id: userId });
  mocks.db.payment.findFirst.mockImplementation(async () => payment);
  mocks.db.payment.update.mockImplementation(async ({ data }: any) => Object.assign(payment, data));
  mocks.db.subscription.findFirst.mockResolvedValue(subscription);
  mocks.db.subscription.update.mockImplementation(async ({ data }: any) => Object.assign(subscription, data));
  mocks.db.subscription.updateMany.mockResolvedValue({ count: 1 });
  mocks.db.invoice.update.mockImplementation(async ({ data }: any) => Object.assign(invoice, data));
  mocks.db.tenantUsageLimit.upsert.mockResolvedValue({});
  mocks.db.tenantUsageCounter.upsert.mockResolvedValue({});
  mocks.db.tenantCreditBalance.upsert.mockResolvedValue({});
  mocks.db.paymentProof.updateMany.mockResolvedValue({ count: 1 });
  mocks.db.auditLog.create.mockResolvedValue({});
  return { payment, invoice, subscription };
}

describe("bank transfer billing is managed by the platform admin", () => {
  it.each(["manual", "stripe", "payhere"] as const)("rejects customer subscribe and upgrade with %s without database changes", async (provider) => {
    const billing = new BillingService();
    await expect(billing.subscribe(tenantId, { planCode: "business", provider, trialDays: 90 })).rejects.toMatchObject({ statusCode: 403 });
    await expect(billing.upgrade(tenantId, { planCode: "business", provider })).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.db.subscription.create).not.toHaveBeenCalled();
    expect(mocks.db.tenantUsageLimit.upsert).not.toHaveBeenCalled();
    expect(mocks.db.payment.create).not.toHaveBeenCalled();
  });
  it.each(["stripe", "payhere"] as const)("rejects unconfigured %s callbacks", async (provider) => {
    await expect(new BillingService().webhook(provider, {} as any)).rejects.toMatchObject({ code: "PAYMENT_PROVIDER_UNAVAILABLE" });
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
  });
});

describe("trusted manual payment review", () => {
  it("activates the purchased plan and fresh dates atomically; duplicate approval is a no-op", async () => {
    const state = setupReview();
    const admin = new AdminPlatformService();
    const start = Date.now();
    await admin.approvePayment("payment", {}, userId);
    expect(state.payment.status).toBe("PAID");
    expect(state.invoice.status).toBe("PAID");
    expect(state.subscription.status).toBe("ACTIVE");
    expect(state.subscription.currentPeriodStart.getTime()).toBeGreaterThanOrEqual(start);
    expect(state.subscription.endAt).toEqual(nextBillingMonth(state.subscription.currentPeriodStart));
    expect(state.subscription.trialEndsAt).toBeNull();
    expect(mocks.db.tenantUsageLimit.upsert.mock.calls[0][0].update).toMatchObject({ billingStatus: "ACTIVE", aiMonthlyReplyLimit: 1000 });
    expect(mocks.db.tenantUsageCounter.upsert.mock.calls[0][0].update.aiRepliesUsedThisMonth).toBeUndefined();
    await admin.approvePayment("payment", {}, userId);
    expect(mocks.db.subscription.update).toHaveBeenCalledTimes(1);
    expect(mocks.db.auditLog.create).toHaveBeenCalledTimes(1);
    expect(mocks.db.$transaction.mock.calls[0][1]).toEqual({ isolationLevel: "Serializable" });
  });

  it.each([undefined, foreignId])("denies approval without a current platform admin (%s)", async (actor) => {
    setupReview();
    mocks.db.user.findFirst.mockResolvedValue(null);
    await expect(new AdminPlatformService().approvePayment("payment", {}, actor)).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
  });

  it.each(["wrong tenant", "wrong amount", "wrong currency", "void invoice", "wrong subscription", "failed payment", "suspended subscription"])("rejects %s before granting access", async (problem) => {
    const state = setupReview();
    if (problem === "wrong tenant") state.invoice.tenantId = foreignId;
    if (problem === "wrong amount") state.payment.amount = new Prisma.Decimal(1);
    if (problem === "wrong currency") state.payment.currency = "USD";
    if (problem === "void invoice") state.invoice.status = "VOID";
    if (problem === "wrong subscription") state.payment.subscriptionId = foreignId;
    if (problem === "failed payment") state.payment.status = "FAILED";
    if (problem === "suspended subscription") state.subscription.status = "SUSPENDED";
    await expect(new AdminPlatformService().approvePayment("payment", {}, userId)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
    expect(mocks.db.tenantUsageLimit.upsert).not.toHaveBeenCalled();
  });

  it("rejecting an unpaid payment grants no access and cannot reverse an approved payment", async () => {
    const state = setupReview();
    const admin = new AdminPlatformService();
    await admin.rejectPayment("payment", { rejectionReason: "Receipt did not match" }, userId);
    expect(state.payment.status).toBe("FAILED");
    expect(state.subscription.status).toBe("PAST_DUE");
    expect(mocks.db.subscription.update).not.toHaveBeenCalled();
    state.payment.status = "PAID";
    await expect(admin.rejectPayment("payment", {}, userId)).rejects.toMatchObject({ statusCode: 400 });
  });

  it("keeps month-end renewal dates in the next calendar month", () => {
    expect(nextBillingMonth(new Date("2026-01-31T12:30:00Z")).toISOString()).toBe("2026-02-28T12:30:00.000Z");
  });

  it("retries a transaction conflict without granting access twice", async () => {
    setupReview();
    mocks.db.$transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Conflict", {
      code: "P2034", clientVersion: "test"
    }));
    await new AdminPlatformService().approvePayment("payment", {}, userId);
    expect(mocks.db.$transaction).toHaveBeenCalledTimes(2);
    expect(mocks.db.subscription.update).toHaveBeenCalledTimes(1);
  });
});

describe("unpaid access cannot consume paid resources", () => {
  it.each(["reserveAiReply", "reserveWhatsappMessage"] as const)("blocks %s before consuming usage or credits", async (method) => {
    mocks.db.subscription.findFirst.mockResolvedValue(null);
    await expect(new UsageService()[method](tenantId)).rejects.toMatchObject({ code: "SUBSCRIPTION_INACTIVE" });
    expect(mocks.db.tenantUsageCounter.update).not.toHaveBeenCalled();
    expect(mocks.db.tenantCreditBalance.update).not.toHaveBeenCalled();
  });

  it("skips incoming automation before fetching knowledge or generating a reply", async () => {
    mocks.db.subscription.findFirst.mockResolvedValue(null);
    await expect(new AiAssistantEngineService().handleIncomingMessage({ tenantId, conversationId: foreignId, source: "whatsapp" }))
      .resolves.toEqual({ skipped: true, reason: "subscription_inactive" });
    expect(mocks.db.conversation.findFirst).not.toHaveBeenCalled();
  });

  it("does not grant the pending plan's team/storage/channel allowances", async () => {
    mocks.db.plan.upsert.mockResolvedValue({});
    mocks.db.plan.findUnique.mockResolvedValue(null);
    mocks.db.subscription.findFirst.mockResolvedValue(null);
    const billing = new BillingService();
    await expect(billing.assertPlanAllowance(tenantId, "teamMembers")).rejects.toMatchObject({ code: "SUBSCRIPTION_INACTIVE" });
    expect(mocks.db.tenantMember.count).not.toHaveBeenCalled();
  });
});

