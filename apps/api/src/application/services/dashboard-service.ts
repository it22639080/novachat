import { prisma } from "@novachat/database";
import type { DashboardOverview } from "@novachat/shared-types";

const DAY_MS = 86_400_000;

export class DashboardService {
  async overview(tenantId: string, now = new Date()): Promise<DashboardOverview> {
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const from = new Date(today.getTime() - 29 * DAY_MS);
    const chartFrom = new Date(today.getTime() - 6 * DAY_MS);
    const scope = { tenantId, deletedAt: null };
    const period = { gte: from, lte: now };

    const [
      conversations,
      aiRepliesSent,
      leads,
      orders,
      appointments,
      customers,
      openConversations,
      paidOrders,
      activity,
      pipeline,
      recentConversations,
      campaigns,
      assistant,
      activeAgents,
      publishedChatbots,
      readyDocuments,
      connectedWhatsAppAccounts
    ] = await Promise.all([
      prisma.conversation.count({ where: { ...scope, createdAt: period } }),
      prisma.message.count({
        where: {
          ...scope,
          createdAt: period,
          direction: "OUTBOUND",
          senderType: "AI",
          status: { in: ["SENT", "DELIVERED", "READ"] },
          conversation: scope
        }
      }),
      prisma.lead.count({ where: { ...scope, createdAt: period } }),
      prisma.order.count({ where: { ...scope, createdAt: period } }),
      prisma.appointment.count({
        where: { ...scope, startsAt: period, status: { not: "CANCELLED" } }
      }),
      prisma.customer.count({ where: scope }),
      prisma.conversation.count({ where: { ...scope, status: { in: ["OPEN", "PENDING"] } } }),
      prisma.order.groupBy({
        by: ["currency"],
        where: {
          ...scope,
          createdAt: period,
          paymentStatus: { in: ["PAID", "SUCCEEDED"] },
          status: { notIn: ["CANCELLED", "REFUNDED"] }
        },
        _sum: { totalAmount: true },
        _count: { _all: true },
        orderBy: { currency: "asc" }
      }),
      // Aggregate in Postgres so response size and memory use do not grow with message volume.
      // Prisma DateTime columns contain UTC timestamps; both buckets and bounds use UTC.
      prisma.$queryRaw<Array<{ day: string; conversations: bigint; leads: bigint }>>`
        SELECT day, SUM(conversations)::bigint AS conversations, SUM(leads)::bigint AS leads
        FROM (
          SELECT to_char("createdAt", 'YYYY-MM-DD') AS day, COUNT(*) AS conversations, 0 AS leads
          FROM "Conversation"
          WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL
            AND "createdAt" >= ${chartFrom} AND "createdAt" <= ${now}
          GROUP BY 1
          UNION ALL
          SELECT to_char("createdAt", 'YYYY-MM-DD') AS day, 0 AS conversations, COUNT(*) AS leads
          FROM "Lead"
          WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL
            AND "createdAt" >= ${chartFrom} AND "createdAt" <= ${now}
          GROUP BY 1
        ) AS activity GROUP BY day ORDER BY day
      `,
      prisma.leadStage.findMany({
        where: scope,
        orderBy: { position: "asc" },
        select: {
          id: true,
          name: true,
          _count: { select: { leads: { where: { ...scope, status: "OPEN" } } } }
        }
      }),
      prisma.conversation.findMany({
        where: { ...scope, customer: scope },
        take: 5,
        orderBy: [
          { lastMessageAt: { sort: "desc", nulls: "last" } },
          { updatedAt: "desc" },
          { id: "asc" }
        ],
        select: {
          id: true,
          status: true,
          humanHandover: true,
          aiEnabled: true,
          lastMessageAt: true,
          createdAt: true,
          customer: { select: { name: true, phone: true } },
          whatsappAccount: { select: { onboardingMethod: true } },
          messages: {
            where: scope,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 1,
            select: { text: true, type: true }
          }
        }
      }),
      prisma.campaignRecipient.groupBy({
        by: ["status"],
        where: { ...scope, createdAt: period, campaign: scope },
        _count: { _all: true },
        orderBy: { status: "asc" }
      }),
      prisma.tenantAiSettings.findFirst({ where: scope, select: { isEnabled: true } }),
      prisma.aiAgent.count({ where: { ...scope, status: "ACTIVE" } }),
      prisma.chatbot.count({
        where: { ...scope, status: "ACTIVE", flows: { some: { ...scope, isActive: true } } }
      }),
      prisma.knowledgeBaseDocument.count({ where: { ...scope, status: "COMPLETED" } }),
      prisma.whatsAppAccount.count({
        where: {
          ...scope,
          status: "CONNECTED",
          OR: [
            { onboardingMethod: { not: "WHATSAPP_WEB_EXPERIMENTAL" } },
            {
              onboardingMethod: "WHATSAPP_WEB_EXPERIMENTAL",
              webSession: { ...scope, status: "CONNECTED" }
            }
          ]
        }
      })
    ]);

    const days = new Map(activity.map((row) => [row.day, row]));
    return {
      generatedAt: now.toISOString(),
      period: { from: from.toISOString(), to: now.toISOString(), timezone: "UTC" },
      totals: {
        conversations,
        aiRepliesSent,
        leads,
        orders,
        appointments,
        customers,
        openConversations
      },
      paidOrders: paidOrders.map((row) => ({
        currency: row.currency,
        amount: Number(row._sum.totalAmount ?? 0),
        count: row._count._all
      })),
      activity: Array.from({ length: 7 }, (_, index) => {
        const day = new Date(chartFrom.getTime() + index * DAY_MS).toISOString().slice(0, 10);
        const row = days.get(day);
        return {
          day,
          conversations: Number(row?.conversations ?? 0),
          leads: Number(row?.leads ?? 0)
        };
      }),
      pipeline: pipeline.map((stage) => ({
        id: stage.id,
        name: stage.name,
        count: stage._count.leads
      })),
      recentConversations: recentConversations.map((conversation) => ({
        id: conversation.id,
        customer: conversation.customer.name || conversation.customer.phone,
        status: conversation.status,
        humanHandover: conversation.humanHandover,
        aiEnabled: conversation.aiEnabled,
        lastMessageAt: (conversation.lastMessageAt ?? conversation.createdAt).toISOString(),
        preview:
          conversation.messages[0]?.text?.slice(0, 200) ||
          (conversation.messages[0]
            ? `${conversation.messages[0].type.toLowerCase()} message`
            : "No messages yet"),
        channel: !conversation.whatsappAccount
          ? "Simulator"
          : conversation.whatsappAccount.onboardingMethod === "WHATSAPP_WEB_EXPERIMENTAL"
            ? "WhatsApp Web"
            : "WhatsApp Cloud"
      })),
      campaigns: campaigns.map((row) => ({ status: row.status, count: row._count._all })),
      setup: {
        assistantEnabled: assistant?.isEnabled ?? false,
        activeAgents,
        publishedChatbots,
        readyDocuments,
        connectedWhatsAppAccounts
      }
    };
  }
}
