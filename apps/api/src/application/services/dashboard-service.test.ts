import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  conversation: { count: vi.fn(), findMany: vi.fn() },
  message: { count: vi.fn() },
  lead: { count: vi.fn() },
  order: { count: vi.fn(), groupBy: vi.fn() },
  appointment: { count: vi.fn() },
  customer: { count: vi.fn() },
  leadStage: { findMany: vi.fn() },
  campaignRecipient: { groupBy: vi.fn() },
  tenantAiSettings: { findFirst: vi.fn() },
  aiAgent: { count: vi.fn() },
  chatbot: { count: vi.fn() },
  knowledgeBaseDocument: { count: vi.fn() },
  whatsAppAccount: { count: vi.fn() },
  $queryRaw: vi.fn()
}));
vi.mock("@novachat/database", () => ({ prisma: db }));
import { DashboardService } from "./dashboard-service.js";

const tenantId = "tenant-one";
const now = new Date("2026-11-30T12:00:00.000Z");
const service = new DashboardService();

beforeEach(() => {
  vi.resetAllMocks();
  for (const model of Object.values(db)) {
    if (typeof model === "object" && "count" in model) model.count.mockResolvedValue(0);
  }
  db.order.groupBy.mockResolvedValue([]);
  db.$queryRaw.mockResolvedValue([]);
  db.leadStage.findMany.mockResolvedValue([]);
  db.conversation.findMany.mockResolvedValue([]);
  db.campaignRecipient.groupBy.mockResolvedValue([]);
  db.tenantAiSettings.findFirst.mockResolvedValue(null);
});

describe("workspace dashboard", () => {
  it("returns honest empty states and zero-filled UTC dates for an unused workspace", async () => {
    const result = await service.overview(tenantId, now);
    expect(Object.values(result.totals)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(result.paidOrders).toEqual([]);
    expect(result.recentConversations).toEqual([]);
    expect(result.pipeline).toEqual([]);
    expect(result.campaigns).toEqual([]);
    expect(result.setup).toEqual({
      assistantEnabled: false,
      activeAgents: 0,
      publishedChatbots: 0,
      readyDocuments: 0,
      connectedWhatsAppAccounts: 0
    });
    expect(result.activity).toHaveLength(7);
    expect(result.activity[0]).toEqual({ day: "2026-11-24", conversations: 0, leads: 0 });
    expect(result.activity[6]).toEqual({ day: "2026-11-30", conversations: 0, leads: 0 });
    expect(result.period).toEqual({
      from: "2026-11-01T00:00:00.000Z",
      to: now.toISOString(),
      timezone: "UTC"
    });
  });

  it.each([tenantId, "tenant-two"])(
    "scopes every data source and nested relationship to %s",
    async (id) => {
      await service.overview(id, now);
      for (const model of Object.values(db)) {
        if (typeof model !== "object") continue;
        for (const fn of Object.values(model)) {
          for (const [input] of fn.mock.calls)
            expect(input.where).toMatchObject({ tenantId: id, deletedAt: null });
        }
      }
      const [parts, ...parameters] = db.$queryRaw.mock.calls[0]!;
      expect(parameters.filter((value: unknown) => value === id)).toHaveLength(2);
      expect(parts.join("?")).not.toContain(id);
      expect(parts.join("?").match(/"deletedAt" IS NULL/g)).toHaveLength(2);
      expect(
        db.leadStage.findMany.mock.calls[0]![0].select._count.select.leads.where
      ).toMatchObject({ tenantId: id, deletedAt: null, status: "OPEN" });
      const recent = db.conversation.findMany.mock.calls[0]![0];
      expect(recent.take).toBe(5);
      expect(recent.where.customer).toEqual({ tenantId: id, deletedAt: null });
      expect(recent.select.messages).toMatchObject({
        take: 1,
        where: { tenantId: id, deletedAt: null }
      });
    }
  );

  it("keeps currencies separate and counts only paid, non-refunded order values", async () => {
    db.order.groupBy.mockResolvedValue([
      { currency: "LKR", _sum: { totalAmount: "7500.50" }, _count: { _all: 1 } },
      { currency: "USD", _sum: { totalAmount: "20.00" }, _count: { _all: 2 } }
    ]);
    const result = await service.overview(tenantId, now);
    expect(result.paidOrders).toEqual([
      { currency: "LKR", amount: 7500.5, count: 1 },
      { currency: "USD", amount: 20, count: 2 }
    ]);
    expect(db.order.groupBy.mock.calls[0]![0]).toMatchObject({
      by: ["currency"],
      where: {
        paymentStatus: { in: ["PAID", "SUCCEEDED"] },
        status: { notIn: ["CANCELLED", "REFUNDED"] },
        createdAt: { gte: new Date(result.period.from), lte: now }
      }
    });
    expect(db.message.count.mock.calls[0]![0].where).toMatchObject({
      senderType: "AI",
      direction: "OUTBOUND",
      status: { in: ["SENT", "DELIVERED", "READ"] }
    });
    expect(db.appointment.count.mock.calls[0]![0].where).toMatchObject({
      status: { not: "CANCELLED" },
      startsAt: { gte: new Date(result.period.from), lte: now }
    });
  });

  it("serializes database aggregates and recent messages without tokens or hidden fields", async () => {
    db.$queryRaw.mockResolvedValue([{ day: "2026-11-29", conversations: 12n, leads: 3n }]);
    db.leadStage.findMany.mockResolvedValue([{ id: "stage", name: "New", _count: { leads: 4 } }]);
    db.campaignRecipient.groupBy.mockResolvedValue([{ status: "FAILED", _count: { _all: 2 } }]);
    db.conversation.findMany.mockResolvedValue([
      {
        id: "thread",
        status: "OPEN",
        humanHandover: true,
        aiEnabled: false,
        lastMessageAt: now,
        createdAt: now,
        customer: { name: "Customer", phone: "+123" },
        whatsappAccount: { onboardingMethod: "WHATSAPP_WEB_EXPERIMENTAL" },
        messages: [{ text: "Hello", type: "TEXT" }]
      }
    ]);
    const result = await service.overview(tenantId, now);
    expect(result.activity[5]).toEqual({ day: "2026-11-29", conversations: 12, leads: 3 });
    expect(result.pipeline).toEqual([{ id: "stage", name: "New", count: 4 }]);
    expect(result.campaigns).toEqual([{ status: "FAILED", count: 2 }]);
    expect(result.recentConversations[0]).toMatchObject({
      customer: "Customer",
      preview: "Hello",
      channel: "WhatsApp Web",
      humanHandover: true
    });
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(db.conversation.findMany.mock.calls[0]![0].select.whatsappAccount.select).toEqual({
      onboardingMethod: true
    });
  });

  it("requires published flows, completed knowledge, and a connected Web session in setup counts", async () => {
    await service.overview(tenantId, now);
    expect(db.chatbot.count.mock.calls[0]![0].where).toMatchObject({
      status: "ACTIVE",
      flows: { some: { tenantId, deletedAt: null, isActive: true } }
    });
    expect(db.knowledgeBaseDocument.count.mock.calls[0]![0].where.status).toBe("COMPLETED");
    expect(db.whatsAppAccount.count.mock.calls[0]![0].where.OR[1]).toMatchObject({
      webSession: { tenantId, deletedAt: null, status: "CONNECTED" }
    });
  });

  it("fails visibly when a data source fails instead of substituting mock values", async () => {
    db.order.groupBy.mockRejectedValue(new Error("Database unavailable"));
    await expect(service.overview(tenantId, now)).rejects.toThrow("Database unavailable");
  });
});
