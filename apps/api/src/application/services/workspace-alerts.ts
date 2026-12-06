import { createHash } from "node:crypto";
import type { Prisma } from "@novachat/database";

type Alert = { tenantId: string; eventId: string; kind: "MESSAGE" | "BOOKING" | "REMINDER"; assignedUserId?: string | null; title: string; body: string; metadata: Prisma.InputJsonObject };

// Stable per-event/per-recipient IDs make retries harmless; records commit with the business event.
export function workspaceAlertId(eventId: string, userId: string) {
  const hex = createHash("sha256").update(`workspace-alert:${eventId}:${userId}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function createWorkspaceAlerts(tx: Prisma.TransactionClient, alert: Alert) {
  const members = await tx.tenantMember.findMany({ where: {
    tenantId: alert.tenantId, status: "ACTIVE", deletedAt: null, user: { deletedAt: null },
    OR: [{ role: { in: ["OWNER", "ADMIN", "MANAGER"] } },
      ...(alert.assignedUserId ? [{ userId: alert.assignedUserId, role: { not: "VIEWER" as const } }] : alert.kind === "MESSAGE" ? [{ role: "AGENT" as const }] : [])]
  }, select: { userId: true } });
  if (!members.length) return;
  await tx.notification.createMany({ data: members.map(member => ({
    id: workspaceAlertId(alert.eventId, member.userId), tenantId: alert.tenantId, userId: member.userId,
    title: alert.title, body: alert.body, metadata: { ...alert.metadata, eventId: alert.eventId, kind: alert.kind }
  })), skipDuplicates: true });
}
