import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ processor: null as any, claim: vi.fn(), prior: vi.fn(), dispatch: vi.fn(), finish: vi.fn(), sendTemplate: vi.fn(), sendMedia: vi.fn(), sendText: vi.fn(), sent: vi.fn(), failed: vi.fn(), reserve: vi.fn(), record: vi.fn(), release: vi.fn(), access: vi.fn() }));
vi.mock("bullmq", () => ({ Worker: class { constructor(_name: string, processor: any) { mocks.processor = processor; } on() { return this; } } }));
vi.mock("@novachat/database", () => ({ prisma: { whatsAppOutboundJob: { updateMany: mocks.claim, findFirst: mocks.prior } } }));
vi.mock("../../application/services/subscription-billing.js", () => ({ assertConversationMessagingAccess: mocks.access, isMessagingAccessBlocked: () => false }));
vi.mock("../../application/services/appointment-reminder-service.js", () => ({ AppointmentReminderService: class { assertDispatch = mocks.dispatch; finish = mocks.finish; } }));
vi.mock("../../application/services/usage-service.js", () => ({ UsageService: class { reserveWhatsappMessage = mocks.reserve; recordWhatsappMessage = mocks.record; releaseWhatsappReservation = mocks.release; } }));
vi.mock("../../application/services/whatsapp-outbound-service.js", () => ({ whatsAppOutboundService: { markSent: mocks.sent, markFailed: mocks.failed } }));
vi.mock("../../application/whatsapp/whatsapp-provider-registry.js", () => ({ whatsAppProviderRegistry: { get: () => ({ sendMedia: mocks.sendMedia, sendText: mocks.sendText, sendTemplate: mocks.sendTemplate }) } }));
vi.mock("../realtime/realtime.js", () => ({ publishTenantEvent: vi.fn() }));
vi.mock("../logger/logger.js", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));
import { startWhatsAppOutboundWorker } from "./whatsapp-outbound-worker.js";
import { AppError } from "../../shared/errors/app-error.js";
const data = { tenantId: "tenant", conversationId: "conversation", connectionId: "account", outboundJobId: "job", internalMessageId: "message", providerType: "META_CLOUD", recipient: "94771234567", text: "Caption", origin: "AGENT", media: { type: "document", url: "https://example.com/doc.pdf" } };
beforeEach(() => { vi.resetAllMocks(); mocks.claim.mockResolvedValue({ count: 1 }); mocks.reserve.mockResolvedValue({ id: "reservation" }); startWhatsAppOutboundWorker(); });
describe("queued attachments", () => {
  it("dispatches through media with access checks and records provider acceptance", async () => {
    mocks.sendMedia.mockResolvedValue({ providerMessageId: "accepted" });
    await mocks.processor({ data, attemptsMade: 0 });
    expect(mocks.access).toHaveBeenCalledWith("tenant", "conversation");
    expect(mocks.sendMedia).toHaveBeenCalledWith(expect.objectContaining({ media: data.media, text: "Caption", tenantId: "tenant" }));
    expect(mocks.sendText).not.toHaveBeenCalled();
    expect(mocks.sent).toHaveBeenCalledWith(expect.objectContaining({ externalMessageId: "accepted" }));
  });
  it("records final provider failures and releases the unused quota", async () => {
    mocks.sendMedia.mockRejectedValue(new Error("Invalid PDF"));
    await expect(mocks.processor({ data, attemptsMade: 2 })).resolves.toMatchObject({ failed: true });
    expect(mocks.sent).not.toHaveBeenCalled(); expect(mocks.release).toHaveBeenCalled();
    expect(mocks.failed).toHaveBeenCalledWith(expect.objectContaining({ internalMessageId: "message", reason: "Invalid PDF" }));
  });
});

describe("reminder provider boundary", () => {
  const reminder = { appointmentId: "appointment", eventId: "event" };
  const job = () => ({ data: { ...data, media: undefined, text: "Reminder", origin: "SYSTEM", reminder }, attemptsMade: 0 });
  it.each(["META_CLOUD", "WHATSAPP_WEB_EXPERIMENTAL"])("dispatches a due %s reminder and marks acceptance afterward", async providerType => {
    mocks.sendText.mockResolvedValue({ providerMessageId: "accepted" });
    const input = job(); input.data.providerType = providerType;
    await mocks.processor(input);
    expect(mocks.dispatch).toHaveBeenCalledTimes(2);
    expect(mocks.sendText).toHaveBeenCalledWith(expect.objectContaining({ text: "Reminder" }));
    expect(mocks.sent).toHaveBeenCalledWith(expect.objectContaining({ externalMessageId: "accepted" }));
    expect(mocks.finish).toHaveBeenCalledWith("tenant", reminder, true);
  });
  it.each(["cancelled", "rescheduled"])("blocks a reminder %s during allowance checks", async reason => {
    mocks.dispatch.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new AppError({ statusCode: 409, code: "REMINDER_BLOCKED", message: reason }));
    expect(await mocks.processor(job())).toMatchObject({ failed: true });
    expect(mocks.sendText).not.toHaveBeenCalled(); expect(mocks.release).toHaveBeenCalled();
    expect(mocks.finish).toHaveBeenCalledWith("tenant", reminder, false, reason);
  });
  it("sends an approved reminder template rather than falling back to free text", async () => {
    mocks.sendTemplate.mockResolvedValue({ providerMessageId: "template-accepted" });
    const template = { name: "booking_reminder", languageCode: "en_US", bodyParameters: ["Reminder"] };
    await mocks.processor({ ...job(), data: { ...job().data, template } });
    expect(mocks.sendTemplate).toHaveBeenCalledWith(expect.objectContaining({ template }));
    expect(mocks.sendText).not.toHaveBeenCalled();
  });
  it("does not resend a reminder whose provider acceptance was already stored", async () => {
    mocks.prior.mockResolvedValue({ status: "SENT" });
    expect(await mocks.processor(job())).toMatchObject({ alreadySent: true });
    expect(mocks.sendText).not.toHaveBeenCalled();
  });
  it("records final failure without claiming that the reminder was sent", async () => {
    mocks.sendText.mockRejectedValue(new Error("Provider unavailable"));
    await mocks.processor({ ...job(), attemptsMade: 2 });
    expect(mocks.sent).not.toHaveBeenCalled();
    expect(mocks.finish).toHaveBeenCalledWith("tenant", reminder, false, "Provider unavailable");
  });
});
