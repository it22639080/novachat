import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

const mocks = vi.hoisted(() => {
  const delegates = new Map();
  const db: any = new Proxy({}, { get(_target, name: string) {
    if (!delegates.has(name)) delegates.set(name, name.startsWith("$") ? vi.fn() : new Proxy({}, { get(target: any, method: string) {
      return target[method] ??= vi.fn();
    } }));
    return delegates.get(name);
  } });
  return { db, enqueue: vi.fn(), text: vi.fn(), media: vi.fn() };
});
vi.mock("@novachat/database", async load => ({ ...await load<any>(), prisma: mocks.db }));
vi.mock("../../infrastructure/realtime/realtime.js", () => ({ publishTenantEvent: vi.fn(), publishTenantUserEvent: vi.fn() }));
vi.mock("../../infrastructure/redis/redis.js", () => ({ redisConnection: {} }));
vi.mock("../../infrastructure/whatsapp-web/whatsapp-web-session-manager.js", () => ({ whatsAppWebSessionManager: {} }));
vi.mock("./whatsapp-outbound-service.js", () => ({ whatsAppOutboundService: { enqueueConversationText: mocks.text, enqueueConversationMessage: mocks.media } }));

import { InboxService } from "./inbox-service.js";
import { CommerceService } from "./commerce-service.js";
import { InventoryService } from "./inventory-service.js";
import { CrmService } from "./crm-service.js";
import { inboxConversationQuerySchema, customerInputSchema, productUpdateSchema } from "@novachat/shared-types";
import { createApp } from "../../app.js";
import { TokenService } from "../../infrastructure/auth/token-service.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const actor = { userId, role: "OWNER" as const };
const now = new Date("2026-12-06T10:00:00Z");
const inbox = new InboxService();
const commerce = new CommerceService();
const inventory = new InventoryService();
const message = (id: string) => ({ id, direction: "OUTBOUND", senderType: "USER", type: "TEXT", status: "SENT", text: "hi", mediaUrl: null, metadata: null, createdAt: now });
const conversation = () => ({ id, tenantId, customerId: "customer", status: "OPEN", priority: "NORMAL", subject: null, aiEnabled: true, humanHandover: false,
  assignedUserId: null, assignedUser: null, lastMessageAt: now, createdAt: now, updatedAt: now, messages: [],
  customer: { id: "customer", name: "Customer", email: null, phone: "+94771234567", status: "ACTIVE", tags: [] },
  whatsappAccount: { id: "account", phoneNumberId: "real-account", displayName: "Shop", displayPhoneNumber: "+94110000000" } });
const order = (overrides: Record<string, unknown> = {}) => ({ id, tenantId, status: "CONFIRMED", confirmedAt: now, dispatchedAt: null, deliveryStatus: "PENDING", paymentStatus: "PENDING", customerId: "customer", customerPhone: "+94771234567", conversationId: id,
  currency: "LKR", totalAmount: 100, items: [], timeline: [], customer: null, createdAt: now, updatedAt: now, ...overrides });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.db.$transaction.mockImplementation(async (value: any) => typeof value === "function" ? value(mocks.db) : Promise.all(value));
  mocks.db.conversation.findFirst.mockResolvedValue(conversation());
  mocks.db.order.findFirst.mockResolvedValue(order());
  mocks.db.order.findUniqueOrThrow.mockResolvedValue(order());
  mocks.db.stockMovement.findMany.mockResolvedValue([]);
  mocks.db.stockMovement.findFirst.mockResolvedValue(null);
});

describe("bounded inbox and agent visibility", () => {
  it("combines search with assignment restrictions and uses the requested page", async () => {
    mocks.db.conversation.findMany.mockResolvedValue([]); mocks.db.conversation.count.mockResolvedValue(70);
    const result = await inbox.listConversations(tenantId, { ...actor, role: "AGENT" }, inboxConversationQuerySchema.parse({ search: "garment", page: 2, pageSize: 30 }));
    const query = mocks.db.conversation.findMany.mock.calls[0][0];
    expect(query.where).toMatchObject({ tenantId, OR: expect.arrayContaining([{ subject: { contains: "garment", mode: "insensitive" } }]), AND: [{ OR: [{ assignedUserId: userId }, { assignedUserId: null }] }] });
    expect(query).toMatchObject({ skip: 30, take: 30 }); expect(result.pagination.totalPages).toBe(3);
  });
  it("returns only the latest bounded messages in chronological order", async () => {
    mocks.db.message.findMany.mockResolvedValue([message("c"), message("b"), message("a")]); mocks.db.note.findMany.mockResolvedValue([]);
    const result = await inbox.getThread(tenantId, actor, id, { limit: 2 });
    expect(result.messages.map(item => item.id)).toEqual(["b", "c"]);
    expect(result.messagePagination).toEqual({ hasMore: true, before: "b" });
    expect(mocks.db.message.findMany.mock.calls[0][0]).toMatchObject({ where: { tenantId, conversationId: id, deletedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 3 });
    expect(mocks.db.note.findMany.mock.calls[0][0].take).toBe(3);
  });
  it("uses timestamp and ID to avoid skipping messages with identical timestamps", async () => {
    mocks.db.message.findFirst.mockResolvedValue({ id: "cursor", createdAt: now });
    mocks.db.message.findMany.mockResolvedValue([]); mocks.db.note.findMany.mockResolvedValue([]);
    await inbox.getThread(tenantId, actor, id, { limit: 50, before: "cursor" });
    expect(mocks.db.message.findMany.mock.calls[0][0].where.OR).toEqual([{ createdAt: { lt: now } }, { createdAt: now, id: { lt: "cursor" } }]);
  });
  it("rejects cursors outside the selected conversation", async () => {
    mocks.db.message.findFirst.mockResolvedValue(null);
    await expect(inbox.getThread(tenantId, actor, id, { limit: 50, before: "foreign" })).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.db.message.findFirst.mock.calls[0][0].where).toMatchObject({ tenantId, conversationId: id });
    expect(mocks.db.message.findMany).not.toHaveBeenCalled();
  });
  it("denies an agent an inaccessible conversation before reading messages", async () => {
    mocks.db.conversation.findFirst.mockResolvedValue(null);
    await expect(inbox.getThread(tenantId, { ...actor, role: "AGENT" }, id)).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.db.message.findMany).not.toHaveBeenCalled();
  });
  it("queues media with its actual type and URL instead of silently sending text", async () => {
    mocks.media.mockResolvedValue({ conversationId: id, message: message("sent") });
    await inbox.sendMessage(tenantId, actor, id, { type: "image", text: "Caption", mediaUrl: "https://example.com/image.png" });
    expect(mocks.media).toHaveBeenCalledWith({ tenantId, conversationId: id, text: "Caption", origin: "AGENT", media: { type: "image", url: "https://example.com/image.png" } });
  });
});

describe("order confirmation delivery", () => {
  it("queues a real confirmation and reports queued rather than sent", async () => {
    mocks.text.mockResolvedValue({ queued: true, message: { id: "message" } });
    const result = await commerce.sendConfirmation(tenantId, id, { channel: "WHATSAPP" }, actor);
    expect(mocks.text).toHaveBeenCalledWith(expect.objectContaining({ tenantId, conversationId: id, origin: "AGENT" }));
    expect(result).toMatchObject({ queued: true, simulated: false, messageId: "message" }); expect(result).not.toHaveProperty("sent");
    expect(mocks.db.orderTimelineEvent.create.mock.calls[0][0].data.type).toBe("CONFIRMATION_QUEUED");
  });
  it("does not write a success timeline when enqueueing fails", async () => {
    mocks.text.mockRejectedValue(new Error("Queue offline"));
    await expect(commerce.sendConfirmation(tenantId, id, { channel: "WHATSAPP" }, actor)).rejects.toThrow("Queue offline");
    expect(mocks.db.orderTimelineEvent.create).not.toHaveBeenCalled();
  });
  it("does not turn a simulator selection into a real send", async () => {
    await expect(commerce.sendConfirmation(tenantId, id, { channel: "SIMULATOR" }, actor)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.text).not.toHaveBeenCalled();
  });
  it("rejects another customer's conversation", async () => {
    mocks.db.conversation.findFirst.mockResolvedValue({ ...conversation(), customerId: "other" });
    await expect(commerce.sendConfirmation(tenantId, id, { channel: "WHATSAPP", conversationId: "other" }, actor)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.text).not.toHaveBeenCalled();
    expect(mocks.db.conversation.findFirst.mock.calls[0][0].where.tenantId).toBe(tenantId);
  });
  it("requires confirmed stock before payment or dispatch", async () => {
    mocks.db.order.findFirst.mockResolvedValue(order({ status: "DRAFT", confirmedAt: null }));
    await expect(commerce.updateOrderStatus(tenantId, id, { paymentStatus: "SUCCEEDED" }, actor)).rejects.toMatchObject({ statusCode: 400 });
    await expect(commerce.updateOrderStatus(tenantId, id, { deliveryStatus: "SHIPPED" }, actor)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.order.update).not.toHaveBeenCalled();
  });
});

describe("stock accounting", () => {
  const item = () => ({ id: "item", productId: "product", name: "Shirt", quantity: 3, restockedQuantity: 0 });
  const product = () => ({ id: "product", stockQuantity: 7, status: "ACTIVE", deletedAt: null });
  it("restores cancelled unshipped stock once with the order update in a serializable transaction", async () => {
    const current = order(); const line = item();
    mocks.db.order.findFirst.mockImplementation(async () => ({ ...current }));
    mocks.db.order.update.mockImplementation(async ({ data }: any) => Object.assign(current, data));
    mocks.db.orderItem.findMany.mockImplementation(async () => [{ ...line }]);
    mocks.db.orderItem.findFirst.mockImplementation(async () => ({ ...line }));
    mocks.db.orderItem.update.mockImplementation(async ({ data }: any) => { line.restockedQuantity += data.restockedQuantity.increment; });
    mocks.db.product.findFirst.mockResolvedValue(product());
    await commerce.updateOrderStatus(tenantId, id, { status: "CANCELLED" }, actor);
    await commerce.updateOrderStatus(tenantId, id, { status: "CANCELLED" }, actor);
    expect(mocks.db.product.update).toHaveBeenCalledTimes(1);
    expect(mocks.db.product.update.mock.calls[0][0].data.stockQuantity).toBe(10);
    expect(mocks.db.stockMovement.create.mock.calls[0][0].data).toMatchObject({ tenantId, productId: "product", quantity: 3, balanceAfter: 10, type: "CANCELLATION", actorUserId: userId });
    expect(mocks.db.$transaction.mock.calls[0][1]).toEqual({ isolationLevel: "Serializable" });
  });
  it("does not auto-restock goods that were previously dispatched", async () => {
    mocks.db.order.findFirst.mockResolvedValue(order({ dispatchedAt: now, deliveryStatus: "FAILED" }));
    await commerce.updateOrderStatus(tenantId, id, { status: "CANCELLED" }, actor);
    expect(mocks.db.product.update).not.toHaveBeenCalled(); expect(mocks.db.stockMovement.create).not.toHaveBeenCalled();
  });
  it("lets staff update a paid cancellation without interpreting unchanged payment/delivery fields as a new dispatch", async () => {
    mocks.db.order.findFirst.mockResolvedValue(order({ status: "CANCELLED", paymentStatus: "SUCCEEDED", deliveryStatus: "READY" }));
    await commerce.updateOrderStatus(tenantId, id, { status: "CANCELLED", paymentStatus: "SUCCEEDED", deliveryStatus: "READY", note: "Refund pending" }, actor);
    expect(mocks.db.order.update).toHaveBeenCalledTimes(1);
    expect(mocks.db.product.update).not.toHaveBeenCalled();
  });
  it("records a refund after cancellation without restoring stock twice", async () => {
    mocks.db.order.findFirst.mockResolvedValue(order({ status: "CANCELLED", paymentStatus: "SUCCEEDED" }));
    await commerce.updateOrderStatus(tenantId, id, { status: "REFUNDED", paymentStatus: "REFUNDED", deliveryStatus: "PENDING" }, actor);
    expect(mocks.db.order.update.mock.calls[0][0].data).toMatchObject({ status: "REFUNDED", paymentStatus: "REFUNDED" });
    expect(mocks.db.product.update).not.toHaveBeenCalled();
  });
  it("still rejects a new payment on a cancelled order", async () => {
    mocks.db.order.findFirst.mockResolvedValue(order({ status: "CANCELLED", paymentStatus: "PENDING" }));
    await expect(commerce.updateOrderStatus(tenantId, id, { status: "CANCELLED", paymentStatus: "SUCCEEDED" }, actor)).rejects.toThrow("cannot be paid");
    expect(mocks.db.order.update).not.toHaveBeenCalled();
  });
  it("records partial returns and treats a retry as already processed", async () => {
    mocks.db.order.findFirst.mockResolvedValue(order({ deliveryStatus: "RETURNED" }));
    mocks.db.orderItem.findFirst.mockResolvedValue(item()); mocks.db.product.findFirst.mockResolvedValue(product());
    const input = { requestId: "request", reason: "Two good shirts received", items: [{ itemId: "item", quantity: 2 }] };
    await inventory.restock(tenantId, id, input, actor);
    mocks.db.stockMovement.findMany.mockResolvedValue([{ orderItemId: "item", quantity: 2, reason: input.reason }]);
    await expect(inventory.restock(tenantId, id, input, actor)).resolves.toMatchObject({ alreadyProcessed: true });
    expect(mocks.db.product.update).toHaveBeenCalledTimes(1);
    expect(mocks.db.product.update.mock.calls[0][0].data.stockQuantity).toBe(9);
  });
  it("rejects over-restocking and foreign order items before changing stock", async () => {
    mocks.db.order.findFirst.mockResolvedValue(order({ status: "REFUNDED" }));
    mocks.db.orderItem.findFirst.mockResolvedValue({ ...item(), restockedQuantity: 2 });
    const input = { requestId: "request", reason: "Return", items: [{ itemId: "item", quantity: 2 }] };
    await expect(inventory.restock(tenantId, id, input, actor)).rejects.toMatchObject({ statusCode: 400 });
    mocks.db.orderItem.findFirst.mockResolvedValue(null);
    await expect(inventory.restock(tenantId, id, input, actor)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.orderItem.findFirst.mock.calls[0][0].where).toMatchObject({ tenantId, orderId: id });
    expect(mocks.db.product.update).not.toHaveBeenCalled();
  });
  it("keeps archived products unpublished when receiving a return", async () => {
    mocks.db.order.findFirst.mockResolvedValue(order({ status: "CANCELLED" }));
    mocks.db.orderItem.findFirst.mockResolvedValue(item()); mocks.db.product.findFirst.mockResolvedValue({ ...product(), status: "ARCHIVED", deletedAt: now });
    await inventory.restock(tenantId, id, { requestId: "request", reason: "Return", items: [{ itemId: "item", quantity: 1 }] }, actor);
    expect(mocks.db.product.update.mock.calls[0][0].data).toEqual({ stockQuantity: 8 });
  });
  it("rejects negative balance and stale absolute stock edits", async () => {
    mocks.db.product.findFirst.mockResolvedValue(product());
    await expect(inventory.adjust(tenantId, "product", { requestId: "request", reason: "Damage", quantity: -8 }, actor)).rejects.toMatchObject({ statusCode: 400 });
    await expect(commerce.updateProduct(tenantId, "product", productUpdateSchema.parse({ stockQuantity: 10, expectedStockQuantity: 9 }), actor)).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.db.product.update).not.toHaveBeenCalled();
  });
  it("does not restock a historical return whose manual adjustments are unknown", async () => {
    mocks.db.order.findFirst.mockResolvedValue(order({ status: "CANCELLED", stockReviewRequired: true }));
    await expect(inventory.restock(tenantId, id, { requestId: "request", reason: "Return", items: [{ itemId: "item", quantity: 1 }] }, actor)).rejects.toThrow("historical");
    expect(mocks.db.product.update).not.toHaveBeenCalled();
  });
  it("rejects an adjustment request ID reused for different quantities", async () => {
    mocks.db.stockMovement.findFirst.mockResolvedValue({ quantity: 2, reason: "Received" });
    await expect(inventory.adjust(tenantId, "product", { requestId: "request", quantity: 3, reason: "Received" }, actor)).rejects.toMatchObject({ statusCode: 409 });
  });
  it.each([`/products/${id}/stock-adjustments`, `/orders/${id}/restock`, `/orders/${id}/send-confirmation`])("denies VIEWER writes to %s", async path => {
    mocks.db.tenantMember.findFirst.mockResolvedValue({ tenantId, role: "VIEWER" });
    mocks.db.tenant.findFirst.mockResolvedValue({ status: "ACTIVE" }); mocks.db.rolePermission.findMany.mockResolvedValue([]);
    const token = new TokenService().createAccessToken({ user: { id: userId, name: "Test", email: "test@example.com", isSuperAdmin: false }, tenant: { id: tenantId, role: "OWNER", permissions: ["*"] } });
    expect((await request(createApp()).post(`/api/v1${path}`).set("Authorization", `Bearer ${token}`).send({})).status).toBe(403);
    expect(mocks.db.stockMovement.create).not.toHaveBeenCalled();
  });
});

it("accepts phone-only customers and preserves an existing name/email when omitted", async () => {
  mocks.db.customer.upsert.mockResolvedValue({ id, name: "Existing", email: "existing@example.com", phone: "+94771234567", tags: [], _count: {}, createdAt: now, updatedAt: now });
  await new CrmService().createCustomer(tenantId, customerInputSchema.parse({ phone: "+94771234567", name: "  ", email: "" }));
  const write = mocks.db.customer.upsert.mock.calls[0][0];
  expect(write.create).toMatchObject({ name: null, email: null });
  expect(write.update).not.toHaveProperty("name"); expect(write.update).not.toHaveProperty("email");
});
