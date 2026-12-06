import { prisma } from "@novachat/database";
import {
  addCalendarDays,
  dateTimeInTimeZone,
  zonedTimeCandidates,
  type BusinessReport
} from "@novachat/shared-types";
import { badRequest, notFound } from "../../shared/errors/app-error.js";

export class BusinessReportService {
  async daily(tenantId: string, selectedDate?: string): Promise<BusinessReport> {
    const tenant = await prisma.tenant.findFirst({
      where: { id: tenantId, deletedAt: null },
      select: { name: true, timezone: true }
    });
    if (!tenant) throw notFound("Business not found");
    const now = new Date();
    const date = selectedDate ?? dateTimeInTimeZone(now, tenant.timezone).slice(0, 10);
    const start = zonedTimeCandidates(date, "00:00", tenant.timezone)[0];
    const end = zonedTimeCandidates(addCalendarDays(date, 1), "00:00", tenant.timezone)[0];
    if (!start || !end)
      throw badRequest(
        "This reporting date has an unsupported midnight timezone transition. Choose another date."
      );
    const scope = { tenantId, deletedAt: null };
    const period = { gte: start, lt: end };
    const lowStockWhere = {
      ...scope,
      status: { in: ["ACTIVE" as const, "OUT_OF_STOCK" as const] },
      stockQuantity: { lte: 5 }
    };
    const paidWhere = {
      ...scope,
      createdAt: period,
      status: { notIn: ["CANCELLED" as const, "REFUNDED" as const] },
      paymentStatus: { in: ["PAID" as const, "SUCCEEDED" as const] }
    };
    const [
      ordersCreated,
      appointments,
      pendingOrders,
      paid,
      lowStockTotal,
      lowStock,
      popular,
      unanswered
    ] = await Promise.all([
      prisma.order.count({ where: { ...scope, createdAt: period } }),
      prisma.appointment.count({
        where: { ...scope, startsAt: period, status: { not: "CANCELLED" } }
      }),
      prisma.order.count({
        where: {
          ...scope,
          status: { in: ["DRAFT", "PENDING", "CONFIRMED", "PAID"] },
          deliveryStatus: { not: "DELIVERED" }
        }
      }),
      prisma.order.groupBy({
        by: ["currency"],
        where: paidWhere,
        _sum: { totalAmount: true },
        orderBy: { currency: "asc" }
      }),
      prisma.product.count({ where: lowStockWhere }),
      prisma.product.findMany({
        where: lowStockWhere,
        orderBy: [{ stockQuantity: "asc" }, { id: "asc" }],
        take: 15,
        select: { id: true, name: true, sku: true, color: true, size: true, stockQuantity: true }
      }),
      prisma.orderItem.groupBy({
        by: ["name"],
        where: { ...scope, order: paidWhere },
        _sum: { quantity: true },
        orderBy: { _sum: { quantity: "desc" } },
        take: 5
      }),
      prisma.$queryRaw<
        Array<{ count: bigint }>
      >`SELECT COUNT(*)::bigint AS count FROM "Conversation" c
        JOIN LATERAL (SELECT "direction" FROM "Message" m WHERE m."conversationId" = c.id AND m."tenantId" = ${tenantId} AND m."deletedAt" IS NULL
          ORDER BY m."createdAt" DESC, m.id DESC LIMIT 1) latest ON true
        WHERE c."tenantId" = ${tenantId} AND c."deletedAt" IS NULL AND c.status IN ('OPEN', 'PENDING')
          AND c."lastMessageAt" >= ${start} AND c."lastMessageAt" < ${end} AND latest.direction = 'INBOUND'`
    ]);
    return {
      businessName: tenant.name,
      date,
      timezone: tenant.timezone,
      generatedAt: now.toISOString(),
      ordersCreated,
      appointments,
      pendingOrders,
      unansweredInquiries: Number(unanswered[0]?.count ?? 0),
      paidOrderValue: paid.map((row) => ({
        currency: row.currency,
        amount: Number(row._sum.totalAmount ?? 0)
      })),
      lowStockTotal,
      lowStock,
      popularProducts: popular.map((row) => ({ name: row.name, quantity: row._sum.quantity ?? 0 }))
    };
  }
}
