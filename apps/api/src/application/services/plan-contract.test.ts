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


import { adminPlanInputSchema, adminPlanUpdateSchema, billingSubscribeSchema, billingUpgradeSchema, planLimitsSchema, planInputSchema } from "@novachat/shared-types";
import { AdminPlatformService } from "./admin-platform-service.js";
import { BillingService } from "./billing-service.js";
import { resolvePlanLimits } from "./subscription-billing.js";
const tenantId = "11111111-1111-4111-8111-111111111111";
const planId = "22222222-2222-4222-8222-222222222222";
const input = () => adminPlanInputSchema.parse({ code: "novatech-7500", name: "NovaTech", monthlyPrice: 7500, currency: "LKR", aiReplyLimit: 2500, whatsappMessageLimit: 4500, agentLimit: 5, whatsappAccountLimit: 2, knowledgeBaseStorageLimitBytes: 100 * 1024 * 1024 });
let saved: any;
beforeEach(() => {
  for (const { fn, name } of mocks.calls) fn.mockReset().mockImplementation(() => { throw new Error("Unexpected database access: " + name); });
  vi.clearAllMocks();
  saved = null;
  mocks.db.$transaction.mockImplementation(async (value: any) => typeof value === "function" ? value(mocks.db) : Promise.all(value));
  mocks.db.auditLog.create.mockResolvedValue({});
  mocks.db.plan.create.mockImplementation(async ({ data }: any) => saved = { id: planId, createdAt: new Date(), updatedAt: new Date(), archivedAt: null, deletedAt: null, ...data });
  mocks.db.plan.findFirst.mockImplementation(async () => saved);
  mocks.db.plan.findMany.mockImplementation(async () => [saved]);
  mocks.db.plan.update.mockImplementation(async ({ data }: any) => saved = { ...saved, ...data });
});
afterEach(() => vi.restoreAllMocks());

describe("custom manual-payment plan contract", () => {
  it("creates a JSON-safe LKR 7,500 admin plan compatible with tenant billing", async () => {
    const result = await new AdminPlatformService().createPlan(input());
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(planLimitsSchema.safeParse(saved.limits).success).toBe(true);
    expect(saved).toMatchObject({ code: "novatech-7500", priceMonthly: 7500, monthlyPrice: 7500, currency: "LKR", limits: { aiMonthlyReplies: 2500, monthlyMessages: 4500, monthlyCampaignSends: 4500, monthlyConversations: 4500, teamMembers: 5, whatsappAccounts: 2, knowledgeBaseStorageMb: 100 } });
    vi.spyOn(BillingService.prototype, "ensureDefaultPlans").mockResolvedValue([]);
    const billing = await new BillingService().plans();
    const admin = await new AdminPlatformService().plans();
    expect(billing[0]).toMatchObject({ code: "novatech-7500", priceMonthly: 7500, currency: "LKR" });
    expect(admin[0]).toMatchObject({ code: "novatech-7500", monthlyPrice: 7500, currency: "LKR" });
    expect(billing[0]!.limits).toEqual(admin[0]!.limits);
  });

  it("supports custom codes in every billing schema while preserving manual-only activation", async () => {
    expect(billingSubscribeSchema.parse({ planCode: "novatech-7500" }).planCode).toBe("novatech-7500");
    const upgrade = billingUpgradeSchema.parse({ planCode: "novatech-7500" });
    await expect(new BillingService().upgrade(tenantId, upgrade)).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.db.subscription.create).not.toHaveBeenCalled();
  });

  it("preserves untouched limits and syncs both price fields on admin edits", async () => {
    await new AdminPlatformService().createPlan(input());
    saved.limits.dailyAiCostLimit = 7;
    saved.limits.chatbots = 6;
    await new AdminPlatformService().updatePlan(planId, adminPlanUpdateSchema.parse({ monthlyPrice: 8000, whatsappMessageLimit: 6000 }));
    expect(saved).toMatchObject({ monthlyPrice: 8000, priceMonthly: 8000, whatsappMessageLimit: 6000, limits: { monthlyMessages: 6000, monthlyCampaignSends: 6000, monthlyConversations: 6000, aiMonthlyReplies: 2500, chatbots: 6, dailyAiCostLimit: 7 } });
    expect(planLimitsSchema.safeParse(saved.limits).success).toBe(true);
  });

  it("keeps legacy admin plans readable without overwriting saved data", () => {
    const old = { aiResponses: 1234, monthlyMessages: 5000, seats: 4, whatsappAccounts: 1, knowledgeBaseStorageLimitBytes: 52428800 };
    expect(resolvePlanLimits(old)).toMatchObject({ aiMonthlyReplies: 1234, monthlyMessages: 5000, monthlyCampaignSends: 5000, monthlyConversations: 5000, teamMembers: 4, knowledgeBaseStorageMb: 50 });
    expect(old).not.toHaveProperty("monthlyCampaignSends");
  });

  it("synchronizes legacy columns when the billing plan API edits a plan", async () => {
    await new AdminPlatformService().createPlan(input());
    await new BillingService().updatePlan("novatech-7500", { priceMonthly: 8500, limits: { ...resolvePlanLimits(saved.limits), aiMonthlyReplies: 3000, monthlyMessages: 6500, teamMembers: 6 } });
    expect(Number(saved.priceMonthly)).toBe(8500);
    expect(Number(saved.monthlyPrice)).toBe(8500);
    expect(saved).toMatchObject({ aiReplyLimit: 3000, whatsappMessageLimit: 6500, agentLimit: 6 });
  });

  it("uses the same LKR plan and limits for manual bank-transfer renewal", async () => {
    await new AdminPlatformService().createPlan(input());
    mocks.db.user.findFirst.mockResolvedValue({ id: "platform-admin", isSuperAdmin: true });
    mocks.db.tenant.findFirst.mockResolvedValue({ id: tenantId, status: "ACTIVE" });
    mocks.db.subscription.findFirst.mockResolvedValue(null);
    mocks.db.subscription.create.mockImplementation(async ({ data }: any) => ({ id: "sub", ...data }));
    mocks.db.subscription.updateMany.mockResolvedValue({ count: 0 });
    mocks.db.invoice.updateMany.mockResolvedValue({ count: 0 });
    mocks.db.payment.updateMany.mockResolvedValue({ count: 0 });
    for (const model of ["tenantUsageLimit", "tenantUsageCounter", "tenantCreditBalance"]) mocks.db[model].upsert.mockResolvedValue({});
    const endAt = new Date(Date.now() + 30 * 86400000).toISOString();
    const renewal = await new AdminPlatformService().renewTenantSubscription(tenantId, { planId, billingCycle: "MONTHLY", paymentReceived: true, endAt, bankReference: "BANK-7500" }, "platform-admin");
    expect(renewal).toMatchObject({ tenantId, planId, status: "ACTIVE", autoRenew: false });
    expect(mocks.db.tenantUsageLimit.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ aiMonthlyReplyLimit: 2500, whatsappMonthlyMessageLimit: 4500, billingCycleEnd: new Date(endAt) }) }));
    expect(saved.currency).toBe("LKR");
    expect(saved.monthlyPrice).toBe(7500);
  });

  it("enforces custom plan limits through billing allowances", async () => {
    await new AdminPlatformService().createPlan(input());
    vi.spyOn(BillingService.prototype, "ensureDefaultPlans").mockResolvedValue([]);
    mocks.db.subscription.findFirst.mockResolvedValue({ status: "ACTIVE", endAt: new Date(Date.now() + 86400000), plan: saved });
    for (const model of ["whatsAppAccount", "tenantMember", "conversation", "campaignRecipient", "chatbot"]) mocks.db[model].count.mockResolvedValue(0);
    mocks.db.knowledgeBaseDocument.findMany.mockResolvedValue([]);
    expect(await new BillingService().assertPlanAllowance(tenantId, "whatsappAccounts", 2)).toMatchObject({ limit: 2 });
    await expect(new BillingService().assertPlanAllowance(tenantId, "whatsappAccounts", 3)).rejects.toMatchObject({ code: "PLAN_LIMIT_REACHED" });
  });

  it.each(["../admin", "Plan With Spaces", "", "a" ])("rejects malformed plan code %s consistently", code => {
    expect(adminPlanInputSchema.safeParse({ ...input(), code }).success).toBe(false);
    expect(billingUpgradeSchema.safeParse({ planCode: code }).success).toBe(false);
  });


  it("preserves feature flags across admin and billing plan edits", async () => {
    await new AdminPlatformService().createPlan({ ...input(), featuresJson: { advancedAnalytics: true, integrations: true, customFlag: true } });
    vi.spyOn(BillingService.prototype, "ensureDefaultPlans").mockResolvedValue([]);
    expect((await new BillingService().plans())[0]!.limits).toMatchObject({ advancedAnalytics: true, integrations: true });
    await new AdminPlatformService().updatePlan(planId, { featuresJson: { advancedAnalytics: false, integrations: false } });
    expect((await new BillingService().plans())[0]!.limits).toMatchObject({ advancedAnalytics: false, integrations: false });
    saved.limits = { aiResponses: 2500, monthlyMessages: 4500 };
    saved.featuresJson = { advancedAnalytics: true };
    expect((await new BillingService().plans())[0]!.limits.advancedAnalytics).toBe(true);
  });

  it("bounds admin limits to the same supported billing ranges", () => {
    expect(adminPlanInputSchema.safeParse({ ...input(), agentLimit: 100001 }).success).toBe(false);
    expect(adminPlanInputSchema.safeParse({ ...input(), whatsappAccountLimit: 10001 }).success).toBe(false);
    expect(adminPlanInputSchema.safeParse({ ...input(), aiReplyLimit: 100000001 }).success).toBe(false);
    expect(planInputSchema.safeParse({ code: "novatech-7500", name: "NovaTech", priceMonthly: 7500, currency: "LKR", limits: resolvePlanLimits({}) }).success).toBe(true);
  });
});


import { KnowledgeService } from "./knowledge-service.js";
import { OpenAiEmbeddingProvider } from "../../infrastructure/ai/openai-embedding-provider.js";
describe("knowledge import service boundaries", () => {
  it("rejects an internal URL before creating a document or queueing work", async () => {
    vi.spyOn(BillingService.prototype, "assertPlanAllowance").mockResolvedValue({} as any);
    await expect(new KnowledgeService().createDocument(tenantId, { title: "Unsafe URL", sourceType: "URL", sourceUrl: "http://127.0.0.1:4000/private" } as any)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.knowledgeBaseDocument.create).not.toHaveBeenCalled();
  });
  it("rejects already-queued internal URL sources before embeddings and records failure", async () => {
    mocks.db.knowledgeBaseDocument.findFirst.mockResolvedValue({ id: "doc", tenantId, title: "Old unsafe source", sourceType: "URL", sourceUrl: "http://169.254.169.254/", metadata: null });
    mocks.db.knowledgeBaseDocument.update.mockResolvedValue({});
    const embeddings = vi.spyOn(OpenAiEmbeddingProvider.prototype, "embed");
    await expect(new KnowledgeService().processDocument("doc", tenantId)).rejects.toMatchObject({ statusCode: 400 });
    expect(embeddings).not.toHaveBeenCalled();
    expect(mocks.db.knowledgeBaseDocument.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
  });
});
