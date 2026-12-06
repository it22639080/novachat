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
import { BusinessService } from "./business-service.js";
import { BusinessReportService } from "./business-report-service.js";
import { CommerceService } from "./commerce-service.js";
import { executeAgentTool } from "./agent-tool-runtime.js";
import { TokenService } from "../../infrastructure/auth/token-service.js";
import { WebPushService } from "./web-push-service.js";
import { businessProfileSchema, orderInputSchema } from "@novachat/shared-types";

const tenantId = "11111111-1111-4111-8111-111111111111";
const accountId = "22222222-2222-4222-8222-222222222222";
const productId = "33333333-3333-4333-8333-333333333333";
const userId = "44444444-4444-4444-8444-444444444444";
const now = new Date();
const profile = businessProfileSchema.parse({ displayName: "NovaTech", whatsappAccountId: accountId, isPublished: true });
const service = new BusinessService();
const catalogQuery = { search: "", productPage: 1, servicePage: 1 };

beforeEach(() => {
  for (const { fn, name } of mocks.calls) fn.mockReset().mockImplementation(() => { throw new Error("Unexpected database access: " + name); });
  vi.clearAllMocks();
  mocks.db.$transaction.mockImplementation(async (value: any) => typeof value === "function" ? value(mocks.db) : Promise.all(value));
  mocks.db.tenant.findFirst.mockResolvedValue({ id: tenantId, name: "NovaTech", slug: "novatech", timezone: "Asia/Colombo", status: "ACTIVE", businessProfile: { ...profile, updatedAt: now } });
  mocks.db.subscription.findFirst.mockResolvedValue({ status: "ACTIVE", endAt: new Date(Date.now() + 86_400_000), currentPeriodEnd: new Date(Date.now() + 86_400_000) });
  mocks.db.whatsAppAccount.findFirst.mockResolvedValue({ id: accountId, status: "CONNECTED", displayPhoneNumber: "+94 77 123 4567" });
  mocks.db.whatsAppAccount.findMany.mockResolvedValue([{ id: accountId, displayName: "Shop", displayPhoneNumber: "+94771234567", status: "CONNECTED" }]);
  mocks.db.product.findMany.mockResolvedValue([]);
  mocks.db.product.count.mockResolvedValue(0);
  mocks.db.serviceOffering.findMany.mockResolvedValue([]);
  mocks.db.serviceOffering.count.mockResolvedValue(0);
  mocks.db.tenantMember.findFirst.mockResolvedValue({ tenantId, role: "OWNER" });
  mocks.db.rolePermission.findMany.mockResolvedValue([]);
});
afterEach(() => vi.restoreAllMocks());
function token(role = "OWNER") {
  mocks.db.tenantMember.findFirst.mockResolvedValue({ tenantId, role });
  return new TokenService().createAccessToken({ user: { id: userId, email: "owner@example.test", name: "Owner", isSuperAdmin: false }, tenant: { id: tenantId, role: "OWNER", permissions: ["*"] } });
}

describe("business website publication", () => {
  it("serves published retail and service data without requiring login", async () => {
    const response = await request(createApp()).get("/api/v1/public/businesses/novatech");
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body.data).toMatchObject({ profile: { displayName: "NovaTech" }, whatsappNumber: "94771234567", products: [], services: [] });
  });
  it("does not leak internal tenant fields, account credentials or hidden stock quantities", async () => {
    mocks.db.product.findMany.mockResolvedValue([{ id: productId, name: "T-shirt", sku: "BLACK-L", color: "Black", size: "L", description: "Cotton", price: "1500.00", currency: "LKR", status: "ACTIVE", stockQuantity: 4, images: [{ url: "https://example.test/item.png", alt: "Shirt" }] }]);
    const result = await service.publicBusiness("novatech", catalogQuery);
    expect(result.products[0]).toMatchObject({ color: "Black", size: "L", price: 1500, stockQuantity: null, inStock: true });
    expect(result.profile).not.toHaveProperty("tenantId");
    expect(result.profile).not.toHaveProperty("whatsappAccountId");
    expect(result).not.toHaveProperty("accounts");
    expect(mocks.db.product.findMany.mock.calls[0][0]).toMatchObject({ where: { tenantId, deletedAt: null, isActive: true, status: { in: ["ACTIVE", "OUT_OF_STOCK"] } }, take: 20 });
    expect(mocks.db.serviceOffering.findMany.mock.calls[0][0].where).toMatchObject({ tenantId, deletedAt: null, isActive: true });
  });
  it.each(["unpublished", "deleted", "suspended"])("hides %s businesses behind a generic 404", async () => {
    mocks.db.tenant.findFirst.mockResolvedValue(null);
    await expect(service.publicBusiness("hidden", catalogQuery)).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.db.tenant.findFirst.mock.calls[0][0].where).toMatchObject({ deletedAt: null, status: { in: ["ACTIVE", "APPROVED"] }, businessProfile: { isPublished: true } });
    expect(mocks.db.product.findMany).not.toHaveBeenCalled();
  });
  it("does not advertise an out-of-stock item as available even if its count is positive", async () => {
    mocks.db.product.findMany.mockResolvedValue([{ id: productId, name: "T-shirt", price: "1500", status: "OUT_OF_STOCK", stockQuantity: 4, images: [] }]);
    const result = await service.publicBusiness("novatech", catalogQuery);
    expect(result.products[0]).toMatchObject({ inStock: false });
  });
  it.each(["CANCELLED", "PAST_DUE", "EXPIRED"])("does not publish a tenant whose subscription is %s", async status => {
    mocks.db.subscription.findFirst.mockResolvedValue({ status, endAt: new Date(Date.now() + 10000), currentPeriodEnd: new Date(Date.now() + 10000) });
    await expect(service.publicBusiness("novatech", catalogQuery)).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.db.product.findMany).not.toHaveBeenCalled();
  });
  it("hides an expired active subscription", async () => {
    mocks.db.subscription.findFirst.mockResolvedValue({ status: "ACTIVE", endAt: new Date(0), currentPeriodEnd: new Date(0) });
    await expect(service.publicBusiness("novatech", catalogQuery)).rejects.toMatchObject({ statusCode: 404 });
  });
  it("rejects another tenant's WhatsApp account even when saving a draft", async () => {
    mocks.db.whatsAppAccount.findFirst.mockResolvedValue(null);
    await expect(service.updateProfile(tenantId, { ...profile, isPublished: false })).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.whatsAppAccount.findFirst.mock.calls[0][0].where).toEqual({ id: accountId, tenantId, deletedAt: null });
    expect(mocks.db.businessProfile.upsert).not.toHaveBeenCalled();
  });
  it("requires a usable connected number before publication", async () => {
    mocks.db.whatsAppAccount.findFirst.mockResolvedValue({ status: "DISCONNECTED", displayPhoneNumber: "+94771234567" });
    await expect(service.updateProfile(tenantId, profile)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.businessProfile.upsert).not.toHaveBeenCalled();
  });
  it("allows saving or unpublishing a draft without subscription renewal", async () => {
    mocks.db.businessProfile.upsert.mockResolvedValue({});
    await service.updateProfile(tenantId, { ...profile, whatsappAccountId: null, isPublished: false });
    expect(mocks.db.businessProfile.upsert.mock.calls[0][0]).toMatchObject({ where: { tenantId }, update: { isPublished: false } });
    expect(mocks.db.subscription.findFirst).not.toHaveBeenCalled();
  });
  it("supports service-only layouts and separate bounded catalog pagination", async () => {
    mocks.db.tenant.findFirst.mockResolvedValue({ id: tenantId, status: "ACTIVE", businessProfile: { ...profile, businessType: "SERVICES" } });
    const result = await service.publicBusiness("novatech", { search: "Hair", productPage: 3, servicePage: 2 });
    expect(result.products).toEqual([]);
    expect(mocks.db.product.findMany).not.toHaveBeenCalled();
    expect(mocks.db.serviceOffering.findMany.mock.calls[0][0]).toMatchObject({ take: 20, skip: 20, where: { tenantId, name: { contains: "Hair", mode: "insensitive" } } });
  });
  it.each(["VIEWER", "AGENT"])("blocks %s publication even with a stale owner token", async role => {
    const response = await request(createApp()).put("/api/v1/business/profile").set("Authorization", "Bearer " + token(role)).send(profile);
    expect(response.status).toBe(403);
    expect(mocks.db.businessProfile.upsert).not.toHaveBeenCalled();
  });
  it("scopes notifications to both workspace and current user", async () => {
    mocks.db.notification.findMany.mockResolvedValue([]);
    const response = await request(createApp()).get("/api/v1/notifications").set("Authorization", "Bearer " + token());
    expect(response.status).toBe(200);
    expect(mocks.db.notification.findMany.mock.calls[0][0]).toMatchObject({ where: { tenantId, userId, deletedAt: null }, take: 10 });
  });
});

describe("business reporting", () => {
  it("uses the tenant's local calendar day and keeps paid currencies separate", async () => {
    mocks.db.order.count.mockResolvedValue(2);
    mocks.db.appointment.count.mockResolvedValue(1);
    mocks.db.order.groupBy.mockResolvedValue([{ currency: "LKR", _sum: { totalAmount: "7500" } }, { currency: "USD", _sum: { totalAmount: "20" } }]);
    mocks.db.orderItem.groupBy.mockResolvedValue([{ name: "Shirt / Black / L", _sum: { quantity: 3 } }]);
    mocks.db.$queryRaw.mockResolvedValue([{ count: 2n }]);
    const result = await new BusinessReportService().daily(tenantId, "2026-12-06");
    expect(result.timezone).toBe("Asia/Colombo");
    expect(result.paidOrderValue).toEqual([{ currency: "LKR", amount: 7500 }, { currency: "USD", amount: 20 }]);
    expect(mocks.db.order.count.mock.calls[0][0].where).toMatchObject({ tenantId, deletedAt: null, createdAt: { gte: new Date("2026-12-05T18:30:00Z"), lt: new Date("2026-12-06T18:30:00Z") } });
    expect(mocks.db.order.groupBy.mock.calls[0][0].where).toMatchObject({ paymentStatus: { in: ["PAID", "SUCCEEDED"] }, status: { notIn: ["CANCELLED", "REFUNDED"] } });
    expect(result.unansweredInquiries).toBe(2);
    expect(() => JSON.stringify(result)).not.toThrow();
    const [sql, ...params] = mocks.db.$queryRaw.mock.calls[0];
    expect(params.filter((value: unknown) => value === tenantId)).toHaveLength(2);
    expect(sql.join("?")).not.toContain(tenantId);
  });
  it("rejects invalid report dates before reading report data", async () => {
    const response = await request(createApp()).get("/api/v1/business/report?date=2026-02-31").set("Authorization", "Bearer " + token());
    expect(response.status).toBe(400);
    expect(mocks.db.order.count).not.toHaveBeenCalled();
  });
});

describe("phone notification access", () => {
  it("requires authentication before reading push settings", async () => {
    const response = await request(createApp()).get("/api/v1/push/config");
    expect(response.status).toBe(401);
  });
  it("uses authenticated workspace/user for personal device preferences, including VIEWER", async () => {
    const subscribe = vi.spyOn(WebPushService.prototype, "subscribe").mockResolvedValue({ enabled: true });
    const input = { endpoint: "https://fcm.googleapis.com/fcm/send/test", keys: { auth: Buffer.alloc(16).toString("base64url"), p256dh: Buffer.alloc(65).toString("base64url") }, tenantId: "foreign", userId: "foreign" };
    const response = await request(createApp()).post("/api/v1/push/subscribe").set("Authorization", "Bearer " + token("VIEWER")).send(input);
    expect(response.status).toBe(200);
    expect(subscribe).toHaveBeenCalledWith(tenantId, userId, { endpoint: input.endpoint, keys: input.keys });
  });
  it("allows personal opt-out after membership is removed", async () => {
    const unsubscribe = vi.spyOn(WebPushService.prototype, "unsubscribe").mockResolvedValue({ enabled: false });
    const accessToken = token();
    mocks.db.tenantMember.findFirst.mockResolvedValue(null);
    const endpoint = "https://web.push.apple.com/test";
    const response = await request(createApp()).post("/api/v1/push/unsubscribe").set("Authorization", "Bearer " + accessToken).send({ endpoint, userId: "foreign" });
    expect(response.status).toBe(200);
    expect(unsubscribe).toHaveBeenCalledWith(userId, endpoint);
  });
});

describe("variant stock and order alerts", () => {
  it("does not bypass stock reservation through direct paid-order creation", async () => {
    await expect(new CommerceService().createOrder(tenantId, orderInputSchema.parse({ status: "PAID", items: [{ name: "Item", quantity: 1, unitPrice: 10 }] }), { userId })).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.order.create).not.toHaveBeenCalled();
  });
  it("routes status confirmation through the stock reservation transaction", async () => {
    mocks.db.order.findFirst.mockResolvedValue({ id: "order", status: "DRAFT" });
    const commerce = new CommerceService();
    const confirm = vi.spyOn(commerce, "confirmOrder").mockResolvedValue({ id: "order" } as any);
    await commerce.updateOrderStatus(tenantId, "order", { status: "CONFIRMED", paymentStatus: "SUCCEEDED" }, { userId });
    expect(confirm).toHaveBeenCalledWith(tenantId, "order", { userId }, { status: "CONFIRMED", paymentStatus: "SUCCEEDED" });
  });
  it("blocks changing confirmed quantities or reopening a cancelled order", async () => {
    mocks.db.order.findFirst.mockResolvedValue({ id: "order", status: "CONFIRMED", confirmedAt: now });
    await expect(new CommerceService().updateOrder(tenantId, "order", { items: [{ name: "Item", quantity: 10, unitPrice: 10 }] }, { userId })).rejects.toMatchObject({ statusCode: 400 });
    mocks.db.order.findFirst.mockResolvedValue({ id: "order", status: "CANCELLED", confirmedAt: now });
    await expect(new CommerceService().updateOrderStatus(tenantId, "order", { status: "CONFIRMED" }, { userId })).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.order.update).not.toHaveBeenCalled();
  });
  it("uses actual colour and size filters for AI product searches", async () => {
    await executeAgentTool(tenantId, { id: "agent", toolPermissions: ["search_products"], allowedActions: [], knowledgeDocumentIds: [] }, "search_products", { query: "T-shirt", color: "Black", size: "L" });
    expect(mocks.db.product.findMany.mock.calls[0][0]).toMatchObject({ where: { tenantId, deletedAt: null, isActive: true, color: { equals: "Black", mode: "insensitive" }, size: { equals: "L", mode: "insensitive" } }, select: { color: true, size: true, stockQuantity: true } });
  });
  it.each([
    { status: "OUT_OF_STOCK", stockQuantity: 4, available: false },
    { status: "ACTIVE", stockQuantity: 0, available: false },
    { status: "ACTIVE", stockQuantity: 4, available: true }
  ])("reports actual variant availability for $status with count $stockQuantity", async ({ status, stockQuantity, available }) => {
    mocks.db.product.findFirst.mockResolvedValue({ id: productId, status, stockQuantity });
    const result = await executeAgentTool(tenantId, { id: "agent", toolPermissions: ["check_product_availability"], allowedActions: [], knowledgeDocumentIds: [] }, "check_product_availability", { productId, quantity: 2 });
    expect(result.result).toMatchObject({ available });
    expect(mocks.db.product.findFirst.mock.calls[0][0].where).toMatchObject({ tenantId, deletedAt: null, isActive: true });
  });
  it("creates personal owner notifications with the order in the same transaction", async () => {
    mocks.db.order.count.mockResolvedValue(0);
    mocks.db.order.create.mockResolvedValue({ id: "order" });
    mocks.db.orderItem.createMany.mockResolvedValue({});
    mocks.db.orderTimelineEvent.create.mockResolvedValue({});
    mocks.db.tenantMember.findMany.mockResolvedValue([{ userId }]);
    mocks.db.notification.createMany.mockResolvedValue({ count: 1 });
    mocks.db.order.findUniqueOrThrow.mockResolvedValue({ id: "order", items: [], timeline: [], customer: null, createdAt: now, updatedAt: now });
    await new CommerceService().createOrder(tenantId, orderInputSchema.parse({ currency: "LKR", items: [{ name: "Consultation", unitPrice: 7500, quantity: 1 }] }), { userId });
    expect(mocks.db.tenantMember.findMany.mock.calls[0][0].where).toMatchObject({ tenantId, status: "ACTIVE", deletedAt: null, role: { in: ["OWNER", "ADMIN"] } });
    expect(mocks.db.notification.createMany.mock.calls[0][0].data).toEqual([expect.objectContaining({ tenantId, userId, title: "New customer order", metadata: { orderId: "order", source: "MANUAL" } })]);
  });
  it.each([0, 1])("requires a successful atomic stock reservation (affected rows: %s)", async count => {
    mocks.db.order.findFirst.mockResolvedValue({ id: "order", status: "DRAFT", requiresApproval: false, items: [{ productId, name: "Black L shirt", quantity: 2 }] });
    mocks.db.product.findFirst.mockResolvedValue({ stockQuantity: 2, name: "Shirt" });
    mocks.db.product.updateMany.mockResolvedValue({ count });
    mocks.db.stockMovement.create.mockResolvedValue({});
    mocks.db.order.update.mockResolvedValue({});
    mocks.db.orderTimelineEvent.create.mockResolvedValue({});
    mocks.db.order.findUniqueOrThrow.mockResolvedValue({ id: "order", items: [], timeline: [], customer: null, createdAt: now, updatedAt: now });
    const action = new CommerceService().confirmOrder(tenantId, "order", { userId });
    if (count === 0) { await expect(action).rejects.toMatchObject({ statusCode: 400 }); expect(mocks.db.order.update).not.toHaveBeenCalled(); }
    else await expect(action).resolves.toMatchObject({ id: "order" });
    expect(mocks.db.product.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: productId, tenantId, deletedAt: null, stockQuantity: { gte: 2 }, status: "ACTIVE", isActive: true }, data: { stockQuantity: { decrement: 2 } } });
    expect(mocks.db.$transaction.mock.calls[0][1]).toEqual({ isolationLevel: "Serializable" });
  });
});
