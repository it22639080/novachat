import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@novachat/database";
import { z } from "zod";
import webpush from "web-push";
import { env } from "../../config/env.js";
import { badRequest } from "../../shared/errors/app-error.js";

// Subscriptions are untrusted input: only browser push providers may receive requests.
export function isPushEndpoint(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash && (
      ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].includes(url.hostname) ||
      url.hostname.endsWith(".notify.windows.com")
    );
  } catch { return false; }
}
export const pushEndpointSchema = z.string().max(4096).refine(isPushEndpoint, "Unsupported browser push service.");
const base64Key = (bytes: number) => z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/).max(120).refine(value => Buffer.from(value, "base64url").length === bytes, "Invalid push encryption key.");
export const pushSubscriptionSchema = z.object({ endpoint: pushEndpointSchema, keys: z.object({ p256dh: base64Key(65), auth: base64Key(16) }) });
const hash = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex");
export const pushConfigured = () => Boolean(env.WEB_PUSH_PUBLIC_KEY && env.WEB_PUSH_PRIVATE_KEY && env.WEB_PUSH_SUBJECT);

export class WebPushService {
  async testDelivery(tenantId: string, userId: string) {
    if (!pushConfigured()) throw badRequest("Phone notifications are not configured yet.");
    const device = await prisma.webPushSubscription.findFirst({ where: { tenantId, userId, disabledAt: null }, select: { id: true } });
    if (!device) throw badRequest("Enable phone notifications for this workspace first.");
    const recent = await prisma.notification.findFirst({ where: { tenantId, userId, title: "Phone delivery test", createdAt: { gte: new Date(Date.now() - 60_000) } }, select: { id: true } });
    if (recent) return { queued: true, notificationId: recent.id };
    const notice = await prisma.notification.create({ data: { tenantId, userId, title: "Phone delivery test", body: "This personal alert tests the server, worker and browser push provider.", metadata: { kind: "PUSH_TEST" } }, select: { id: true } });
    return { queued: true, notificationId: notice.id };
  }
  async status(tenantId: string, userId: string, endpoint: string) {
    const row = await prisma.webPushSubscription.findFirst({ where: { tenantId, userId, endpointHash: hash(endpoint), disabledAt: null }, select: { id: true } });
    return { enabled: Boolean(row) };
  }

  async subscribe(tenantId: string, userId: string, input: z.infer<typeof pushSubscriptionSchema>) {
    if (!pushConfigured()) throw badRequest("Phone notifications are not configured yet. Contact your platform administrator.");
    const membership = await prisma.tenantMember.findFirst({ where: {
      tenantId, userId, status: "ACTIVE", deletedAt: null, user: { deletedAt: null },
      tenant: { deletedAt: null, status: { in: ["ACTIVE", "APPROVED"] } }
    }, select: { id: true } });
    if (!membership) throw badRequest("An active workspace membership is required for phone notifications.");
    const now = new Date();
    // One browser installation belongs to one selected workspace/user. Rebinding starts from now.
    // A new ID also invalidates any delivery lease acquired before this change.
    await prisma.$transaction(async tx => {
      const existing = await tx.webPushSubscription.findFirst({ where: { endpointHash: hash(input.endpoint) }, select: { id: true, userId: true, tenantId: true } });
      if (existing && existing.userId !== userId) throw badRequest("Turn off this browser's notifications, then enable them again for your account.");
      if (existing?.tenantId !== tenantId && await tx.webPushSubscription.count({ where: { tenantId, userId } }) >= 10) {
        throw badRequest("This workspace already has 10 devices for your account. Turn off notifications on an old device first.");
      }
      await tx.webPushSubscription.deleteMany({ where: { userId, endpointHash: hash(input.endpoint) } });
      await tx.webPushSubscription.create({ data: {
        id: randomUUID(), tenantId, userId, endpointHash: hash(input.endpoint), endpoint: input.endpoint,
        p256dh: input.keys.p256dh, auth: input.keys.auth, enabledAt: now, lockedUntil: now, nextAttemptAt: now
      } });
    }, { isolationLevel: "Serializable" });
    return { enabled: true };
  }

  async unsubscribe(userId: string, endpoint: string) {
    await prisma.webPushSubscription.deleteMany({ where: { userId, endpointHash: hash(endpoint) } });
    return { enabled: false };
  }

  async scan() {
    if (!pushConfigured()) return;
    const now = new Date();
    // Receipts outlive the 24-hour delivery window; cleanup never removes business notifications.
    await prisma.webPushReceipt.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 7 * 86_400_000) } } });
    const devices = await prisma.webPushSubscription.findMany({
      where: { disabledAt: null, nextAttemptAt: { lte: now }, lockedUntil: { lte: now } },
      orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }], take: 100
    });
    for (const device of devices) {
      const lease = new Date(Date.now() + 120_000);
      const claimed = await prisma.webPushSubscription.updateMany({
        where: { id: device.id, lockedUntil: { lte: new Date() }, disabledAt: null }, data: { lockedUntil: lease }
      });
      if (claimed.count !== 1) continue;
      try {
        const membership = await prisma.tenantMember.findFirst({ where: {
          tenantId: device.tenantId, userId: device.userId, status: "ACTIVE", deletedAt: null,
          tenant: { deletedAt: null, status: { in: ["ACTIVE", "APPROVED"] } }, user: { deletedAt: null }
        }, select: { id: true } });
        if (!membership || !isPushEndpoint(device.endpoint)) {
          await prisma.webPushSubscription.deleteMany({ where: { id: device.id } });
          continue;
        }
        const notices = await prisma.notification.findMany({ where: {
          tenantId: device.tenantId, userId: device.userId, deletedAt: null, status: { not: "ARCHIVED" },
          createdAt: { gte: new Date(Math.max(device.enabledAt.getTime(), Date.now() - 86_400_000)) },
          pushReceipts: { none: { subscriptionId: device.id } }
        }, select: { id: true, createdAt: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 5 });
        for (const notice of notices) {
          // Opt-out/rebind may occur while a scan is running.
          const current = await prisma.webPushSubscription.findFirst({ where: { id: device.id, lockedUntil: lease, disabledAt: null }, select: { id: true } });
          if (!current) break;
          await webpush.sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, JSON.stringify({
            title: "NovaChat AI", body: "New workspace activity. Open NovaChat to view your notifications.",
            tag: `novachat-${notice.id}`, url: `/notifications?workspace=${encodeURIComponent(device.tenantId)}`
          }), {
            vapidDetails: { subject: env.WEB_PUSH_SUBJECT!, publicKey: env.WEB_PUSH_PUBLIC_KEY!, privateKey: env.WEB_PUSH_PRIVATE_KEY! },
            TTL: 3600, timeout: 10_000, urgency: "normal"
          });
          // Receipts also catch late-committing notifications with older timestamps.
          // A crash between provider acceptance and this write may retry the same stable tag.
          await prisma.webPushReceipt.create({ data: { subscriptionId: device.id, notificationId: notice.id } });
          await prisma.webPushSubscription.updateMany({ where: { id: device.id, lockedUntil: lease }, data: { failureCount: 0 } });
        }
        await prisma.webPushSubscription.updateMany({ where: { id: device.id, lockedUntil: lease }, data: { lockedUntil: new Date(), nextAttemptAt: new Date(Date.now() + 15_000) } });
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await prisma.webPushSubscription.deleteMany({ where: { id: device.id } });
        } else {
          const permanent = Boolean(status && status >= 400 && status < 500 && status !== 429);
          await prisma.webPushSubscription.updateMany({ where: { id: device.id, lockedUntil: lease }, data: {
            lockedUntil: new Date(), nextAttemptAt: new Date(Date.now() + Math.min(3_600_000, 30_000 * 2 ** Math.min(device.failureCount, 7))),
            failureCount: { increment: 1 }, ...(permanent ? { disabledAt: new Date() } : {})
          } });
        }
        // Provider errors may contain endpoint/key material: never log the raw exception.
      }
    }
  }
}
