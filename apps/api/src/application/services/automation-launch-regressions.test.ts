import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => {
  const delegates = new Map();
  const db: any = new Proxy({}, { get(_target, name: string) {
    if (!delegates.has(name)) delegates.set(name, name.startsWith("$") ? vi.fn() : new Proxy({}, { get(target: any, method: string) { return target[method] ??= vi.fn(); } }));
    return delegates.get(name);
  } });
  return { db };
});
vi.mock("@novachat/database", async load => ({ ...await load<any>(), prisma: mocks.db }));
vi.mock("../../infrastructure/redis/redis.js", () => ({ redisConnection: {} }));
vi.mock("../../infrastructure/realtime/realtime.js", () => ({ publishTenantEvent: vi.fn() }));
vi.mock("../../infrastructure/whatsapp-web/whatsapp-web-session-manager.js", () => ({ whatsAppWebSessionManager: {} }));
import { CampaignService } from "./campaign-service.js";
import { assertCampaignDispatch } from "./campaign-dispatch-guard.js";
import { WhatsAppService } from "./whatsapp-service.js";
import { BillingService } from "./billing-service.js";
import { createWorkspaceAlerts, workspaceAlertId } from "./workspace-alerts.js";
import { buildSystemPrompt } from "../ai/prompt-builder.js";
import { ChatbotService } from "./chatbot-service.js";

beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => vi.restoreAllMocks());
describe("campaign cancellation and current consent", () => {
  const service = new CampaignService();
  const recipient = { id: "recipient", tenantId: "tenant", campaignId: "campaign", customerId: "customer", phone: "+94770000000", status: "PENDING", deletedAt: null };
  beforeEach(() => {
    mocks.db.campaign.findFirst.mockResolvedValue({ id: "campaign", tenantId: "tenant", status: "RUNNING", audience: { optInOnly: true } });
    mocks.db.campaignRecipient.findFirst.mockResolvedValue(recipient);
    mocks.db.campaignRecipient.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.$queryRaw.mockResolvedValue([{ id: "customer", phone: "+94 77 000 0000", status: "ACTIVE", deletedAt: null, customFields: { whatsappOptIn: true } }]);
  });
  it("allows current opted-in recipients, even with formatting in their CRM phone", async () => {
    await expect(assertCampaignDispatch("tenant", "campaign", "recipient")).resolves.toBeUndefined();
    expect(mocks.db.campaignRecipient.updateMany).not.toHaveBeenCalled();
  });
  it.each(["whatsappOptOut", "marketingOptOut", "unsubscribed"])("blocks a late %s flag before sending", async flag => {
    mocks.db.$queryRaw.mockResolvedValue([{ id: "customer", phone: recipient.phone, status: "ACTIVE", deletedAt: null, customFields: { whatsappOptIn: true, [flag]: true } }]);
    await expect(assertCampaignDispatch("tenant", "campaign", "recipient")).rejects.toMatchObject({ code: "CAMPAIGN_BLOCKED" });
    expect(mocks.db.campaignRecipient.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId: "tenant", campaignId: "campaign" }), data: expect.objectContaining({ status: "OPTED_OUT" }) }));
  });
  it("cannot bypass opt-out by disabling the audience exclusion checkbox", async () => {
    mocks.db.campaign.findFirst.mockResolvedValue({ status: "RUNNING", audience: { excludeOptedOut: false, optInOnly: false } });
    mocks.db.$queryRaw.mockResolvedValue([{ id: "customer", phone: recipient.phone, status: "ACTIVE", deletedAt: null, customFields: { unsubscribed: true } }]);
    await expect(assertCampaignDispatch("tenant", "campaign", "recipient")).rejects.toMatchObject({ code: "CAMPAIGN_BLOCKED" });
  });
  it.each(["missing", "blocked", "deleted", "changed-phone"])("blocks %s customer eligibility", async reason => {
    mocks.db.$queryRaw.mockResolvedValue(reason === "missing" ? [] : [{ id: "customer", phone: reason === "changed-phone" ? "+94771111111" : recipient.phone, status: reason === "blocked" ? "BLOCKED" : "ACTIVE", deletedAt: reason === "deleted" ? new Date() : null, customFields: { optIn: true } }]);
    await expect(assertCampaignDispatch("tenant", "campaign", "recipient")).rejects.toMatchObject({ code: "CAMPAIGN_BLOCKED" });
  });
  it("does not look up/send a recipient after cancellation", async () => {
    mocks.db.campaign.findFirst.mockResolvedValue({ status: "CANCELLED" });
    await expect(assertCampaignDispatch("tenant", "campaign", "recipient")).rejects.toMatchObject({ code: "CAMPAIGN_BLOCKED" });
    expect(mocks.db.$queryRaw).not.toHaveBeenCalled();
  });
  it("keeps cancellation when a provider request already in flight finishes", async () => {
    let status = "SCHEDULED";
    const campaign = () => ({ id: "campaign", tenantId: "tenant", status, scheduledAt: null, whatsappAccountId: "account", templateName: "test", audience: {}, recipients: [recipient] });
    mocks.db.campaign.findFirst.mockImplementation(async () => campaign());
    mocks.db.campaign.updateMany.mockImplementation(async ({ where, data }: any) => { if (where.status !== status) return { count: 0 }; status = data.status; return { count: 1 }; });
    mocks.db.campaignRecipient.count.mockResolvedValue(0);
    vi.spyOn(BillingService.prototype, "assertPlanAllowance").mockResolvedValue(undefined as any);
    const send = vi.spyOn(WhatsAppService.prototype, "sendTemplate").mockImplementation(async (_tenant, _input, check) => { await check!(); status = "CANCELLED"; return {} as any; });
    await service.processCampaign("campaign", "tenant");
    expect(send).toHaveBeenCalledOnce(); expect(status).toBe("CANCELLED");
  });
  it("checks tenant ownership before scheduling instead of updating a foreign campaign", async () => {
    mocks.db.campaign.findFirst.mockResolvedValue(null);
    await expect(service.schedule("tenant", "foreign", { scheduledAt: new Date() })).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.db.campaign.updateMany).not.toHaveBeenCalled();
  });
  it("does not restart a cancelled campaign via Send now", async () => {
    mocks.db.campaign.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.sendNow("tenant", "campaign")).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe("business-specific prompts", () => {
  const prompt = (category?: string) => buildSystemPrompt({ ...(category ? { businessCategory: category } : {}), businessName: "Test business", businessDescription: "Configured business", tone: "friendly", supportedLanguages: ["English", "Sinhala"], services: [], policies: [], openingHours: null, fallbackMessage: "Ask our team" });
  it.each(["GENERAL", "RETAIL", "SALON", "SERVICES", undefined])("does not inject IT qualification into %s", category => {
    expect(prompt(category)).not.toMatch(/budget range|deadline|software project|campus|viva/i);
  });
  it("gives retail, salon and service businesses their own questions", () => {
    expect(prompt("RETAIL")).toContain("size, colour and quantity");
    expect(prompt("SALON")).toContain("treatment/service");
    expect(prompt("SERVICES")).toContain("relevant scope or problem");
    expect(prompt("IT_SERVICES")).toContain("budget range");
  });
});

describe("personal workspace event notifications", () => {
  it("creates retry-safe personal records inside the supplied transaction", async () => {
    mocks.db.tenantMember.findMany.mockResolvedValue([{ userId: "owner" }, { userId: "assigned-agent" }]);
    const event = { tenantId: "tenant", eventId: "incoming-message", kind: "MESSAGE" as const, assignedUserId: "assigned-agent", title: "New message", body: "Open Inbox", metadata: { conversationId: "thread" } };
    await createWorkspaceAlerts(mocks.db, event); await createWorkspaceAlerts(mocks.db, event);
    const args = mocks.db.notification.createMany.mock.calls;
    expect(args[0]).toEqual(args[1]);
    expect(args[0][0]).toMatchObject({ skipDuplicates: true, data: [{ id: workspaceAlertId("incoming-message", "owner"), tenantId: "tenant", userId: "owner" }, { userId: "assigned-agent" }] });
    expect(mocks.db.tenantMember.findMany.mock.calls[0][0].where).toMatchObject({ tenantId: "tenant", deletedAt: null, status: "ACTIVE" });
  });
  it("does not create unaddressed records which cannot reach a phone", async () => {
    mocks.db.tenantMember.findMany.mockResolvedValue([]);
    await createWorkspaceAlerts(mocks.db, { tenantId: "tenant", eventId: "booking", kind: "BOOKING", title: "Booking", body: "Open Appointments", metadata: {} });
    expect(mocks.db.notification.createMany).not.toHaveBeenCalled();
  });
});

describe("unsupported webhook actions", () => {
  it("blocks an existing saved webhook flow from being published", async () => {
    mocks.db.chatbot.findFirst.mockResolvedValue({ id: "bot" });
    mocks.db.chatbotFlow.findFirst.mockResolvedValue({ id: "flow", graph: { nodes: [{ id: "hook", type: "api_webhook", data: {} }], edges: [] } });
    await expect(new ChatbotService().publish("tenant", "bot")).rejects.toThrow("not supported");
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });
});
