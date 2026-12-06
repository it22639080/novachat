import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  db: { webPushSubscription: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), create: vi.fn() }, webPushReceipt: { create: vi.fn(), deleteMany: vi.fn() }, tenantMember: { findFirst: vi.fn() }, notification: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() }, $transaction: vi.fn() },
  send: vi.fn(), env: { WEB_PUSH_PUBLIC_KEY: "public", WEB_PUSH_PRIVATE_KEY: "private", WEB_PUSH_SUBJECT: "mailto:support@example.test" }
}));
vi.mock("@novachat/database", () => ({ prisma: mocks.db }));
vi.mock("web-push", () => ({ default: { sendNotification: mocks.send } }));
vi.mock("../../config/env.js", () => ({ env: mocks.env }));
import { WebPushService, isPushEndpoint, pushSubscriptionSchema } from "./web-push-service.js";
const endpoint = "https://fcm.googleapis.com/fcm/send/device-token";
const device = { id: "device", tenantId: "tenant-a", userId: "user-a", endpoint, p256dh: "public-browser-key", auth: "browser-auth", enabledAt: new Date("2026-12-06T00:00:00Z"), failureCount: 0 };
const notice = { id: "notice", createdAt: new Date("2026-12-06T00:01:00Z") };
const service = new WebPushService();
beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.WEB_PUSH_PUBLIC_KEY = "public";
  mocks.db.webPushSubscription.findMany.mockResolvedValue([device]);
  mocks.db.webPushSubscription.findFirst.mockResolvedValue({ id: device.id, userId: device.userId, tenantId: device.tenantId });
  mocks.db.webPushSubscription.updateMany.mockResolvedValue({ count: 1 });
  mocks.db.webPushSubscription.deleteMany.mockResolvedValue({ count: 1 });
  mocks.db.webPushSubscription.count.mockResolvedValue(0);
  mocks.db.tenantMember.findFirst.mockResolvedValue({ id: "member" });
  mocks.db.notification.findMany.mockResolvedValue([notice]);
  mocks.db.$transaction.mockImplementation(async fn => fn(mocks.db));
  mocks.send.mockResolvedValue({ statusCode: 201 });
});
describe("safe browser push subscriptions", () => {
  it("queues a server test only for the authenticated user's workspace", async () => {
    mocks.db.notification.findFirst.mockResolvedValue(null); mocks.db.notification.create.mockResolvedValue({ id: "test" });
    expect(await service.testDelivery("tenant-a", "user-a")).toEqual({ queued: true, notificationId: "test" });
    expect(mocks.db.notification.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenantId: "tenant-a", userId: "user-a" }) }));
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("requires an enabled device before queueing a delivery test", async () => {
    mocks.db.webPushSubscription.findFirst.mockResolvedValue(null);
    await expect(service.testDelivery("tenant-a", "user-a")).rejects.toThrow("Enable phone");
    expect(mocks.db.notification.create).not.toHaveBeenCalled();
  });
  it("reuses a recent delivery test instead of creating duplicate alerts", async () => {
    mocks.db.notification.findFirst.mockResolvedValue({ id: "recent" });
    expect(await service.testDelivery("tenant-a", "user-a")).toMatchObject({ notificationId: "recent" });
    expect(mocks.db.notification.create).not.toHaveBeenCalled();
  });
  it.each([endpoint, "https://web.push.apple.com/abc", "https://updates.push.services.mozilla.com/wpush/v2/abc", "https://wns2.notify.windows.com/w/?token=a"])("allows provider endpoint %s", value => expect(isPushEndpoint(value)).toBe(true));
  it.each(["http://fcm.googleapis.com/send", "https://127.0.0.1/", "https://localhost/", "https://169.254.169.254/", "https://fcm.googleapis.com.evil.test/", "https://notify.windows.com.evil.test/", "https://evil.test/", "https://user:password@web.push.apple.com/a", "https://web.push.apple.com:444/a"])("rejects unsafe endpoint %s", value => expect(isPushEndpoint(value)).toBe(false));
  it("rejects malformed encryption keys", () => {
    expect(pushSubscriptionSchema.safeParse({ endpoint, keys: { auth: "x", p256dh: "x" } }).success).toBe(false);
  });
  it("binds a device only to the supplied authenticated user and workspace", async () => {
    await service.subscribe("tenant-b", "user-a", { endpoint, keys: { auth: "auth", p256dh: "key" } });
    expect(mocks.db.webPushSubscription.create.mock.calls[0]?.[0].data).toMatchObject({ tenantId: "tenant-b", userId: "user-a", endpoint });
    expect(mocks.db.webPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { userId: "user-a", endpointHash: expect.any(String) } });
  });
  it("cannot take over another user's endpoint", async () => {
    await expect(service.subscribe("tenant-b", "user-b", { endpoint, keys: { auth: "auth", p256dh: "key" } })).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.webPushSubscription.deleteMany).not.toHaveBeenCalled();
    expect(mocks.db.webPushSubscription.create).not.toHaveBeenCalled();
  });
  it("limits subscriptions per user and workspace", async () => {
    mocks.db.webPushSubscription.findFirst.mockResolvedValue(null);
    mocks.db.webPushSubscription.count.mockResolvedValue(10);
    await expect(service.subscribe("tenant-b", "user-b", { endpoint, keys: { auth: "auth", p256dh: "key" } })).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.db.webPushSubscription.create).not.toHaveBeenCalled();
  });
  it("does not let unsubscribe remove another user's subscription", async () => {
    await service.unsubscribe("user-a", endpoint);
    expect(mocks.db.webPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { userId: "user-a", endpointHash: expect.any(String) } });
  });
  it("does not expose another workspace's enabled status", async () => {
    await service.status("tenant-b", "user-a", endpoint);
    expect(mocks.db.webPushSubscription.findFirst.mock.calls[0]?.[0].where).toMatchObject({ userId: "user-a", tenantId: "tenant-b", disabledAt: null });
  });
});
describe("background phone delivery", () => {
  it("does nothing when push is unconfigured", async () => {
    mocks.env.WEB_PUSH_PUBLIC_KEY = "";
    await service.scan();
    expect(mocks.db.webPushSubscription.findMany).not.toHaveBeenCalled();
  });
  it("does not send when another worker owns the device lease", async () => {
    mocks.db.webPushSubscription.updateMany.mockResolvedValue({ count: 0 });
    await service.scan(); expect(mocks.send).not.toHaveBeenCalled();
  });
  it("revokes devices of removed members or suspended/deleted workspaces", async () => {
    mocks.db.tenantMember.findFirst.mockResolvedValue(null);
    await service.scan();
    expect(mocks.db.tenantMember.findFirst.mock.calls[0]?.[0].where).toMatchObject({ tenantId: device.tenantId, userId: device.userId, deletedAt: null, status: "ACTIVE", tenant: { deletedAt: null, status: { in: ["ACTIVE", "APPROVED"] } }, user: { deletedAt: null } });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.db.webPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: device.id } });
  });
  it("sends only new personal notifications and keeps customer details off the lock screen", async () => {
    await service.scan();
    expect(mocks.db.notification.findMany.mock.calls[0]?.[0]).toMatchObject({ where: { tenantId: device.tenantId, userId: device.userId, deletedAt: null, pushReceipts: { none: { subscriptionId: device.id } } }, select: { id: true, createdAt: true } });
    const payload = JSON.parse(mocks.send.mock.calls[0]?.[1]);
    expect(payload).toEqual({ title: "NovaChat AI", body: "New workspace activity. Open NovaChat to view your notifications.", tag: "novachat-notice", url: "/notifications?workspace=tenant-a" });
    expect(mocks.db.webPushReceipt.create).toHaveBeenCalledWith({ data: { subscriptionId: device.id, notificationId: notice.id } });
  });
  it("stops if the user opts out or rebinds while the scan runs", async () => {
    mocks.db.webPushSubscription.findFirst.mockResolvedValue(null);
    await service.scan(); expect(mocks.send).not.toHaveBeenCalled();
  });
  it("can deliver a late-committing notification older than a previously sent one", async () => {
    await service.scan();
    mocks.db.notification.findMany.mockResolvedValue([{ id: "late-notice", createdAt: new Date("2026-12-06T00:00:30Z") }]);
    await service.scan();
    expect(JSON.parse(mocks.send.mock.calls[1]?.[1]).tag).toBe("novachat-late-notice");
    expect(mocks.db.webPushSubscription.updateMany.mock.calls.every(call => !("enabledAt" in call[0].data))).toBe(true);
  });
  it.each([404, 410])("removes an expired endpoint after HTTP %s", async statusCode => {
    mocks.send.mockRejectedValue({ statusCode }); await service.scan();
    expect(mocks.db.webPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: device.id } });
  });
  it.each([429, 503])("leaves the notification unacknowledged and backs off after HTTP %s", async statusCode => {
    mocks.send.mockRejectedValue({ statusCode }); await service.scan();
    const writes = mocks.db.webPushSubscription.updateMany.mock.calls.map(call => call[0].data);
    expect(mocks.db.webPushReceipt.create).not.toHaveBeenCalled();
    expect(writes.at(-1)).toMatchObject({ failureCount: { increment: 1 }, nextAttemptAt: expect.any(Date) });
    expect(mocks.db.webPushSubscription.deleteMany).not.toHaveBeenCalled();
  });
  it("disables a rejected subscription until it is enabled again", async () => {
    mocks.send.mockRejectedValue({ statusCode: 403 }); await service.scan();
    expect(mocks.db.webPushSubscription.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({ disabledAt: expect.any(Date) });
  });
});
