import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ access: vi.fn(), conversation: vi.fn(), createJob: vi.fn(), outgoing: vi.fn(), add: vi.fn() }));
vi.mock("@novachat/database", () => ({ Prisma: {}, prisma: { conversation: { findFirst: mocks.conversation }, whatsAppOutboundJob: { create: mocks.createJob } } }));
vi.mock("./subscription-billing.js", () => ({ assertConversationMessagingAccess: mocks.access }));
vi.mock("./message-processing-service.js", () => ({ MessageProcessingService: class { processOutgoing = mocks.outgoing; } }));
vi.mock("../../infrastructure/queue/queue.js", () => ({ whatsappOutboundQueue: { add: mocks.add } }));
vi.mock("../../infrastructure/logger/logger.js", () => ({ logger: { info: vi.fn() } }));
import { WhatsAppOutboundService } from "./whatsapp-outbound-service.js";
beforeEach(() => {
  vi.resetAllMocks();
  mocks.conversation.mockResolvedValue({ whatsappAccount: { id: "account", phoneNumberId: "real", onboardingMethod: "MANUAL" }, customer: { phone: "+94771234567", whatsappWaId: null } });
  mocks.outgoing.mockResolvedValue({ conversation: { id: "conversation" }, message: { id: "message" } }); mocks.createJob.mockResolvedValue({ id: "job" });
});
it("persists the media message and carries its attachment into the queued job", async () => {
  const media = { type: "image" as const, url: "https://example.com/image.png" };
  const result = await new WhatsAppOutboundService().enqueueConversationMessage({ tenantId: "tenant", conversationId: "conversation", text: "", origin: "AGENT", media });
  expect(result.queued).toBe(true);
  expect(mocks.outgoing).toHaveBeenCalledWith(expect.objectContaining({ type: "image", mediaUrl: media.url, status: "queued" }));
  expect(mocks.add).toHaveBeenCalledWith("send-media", expect.objectContaining({ media, internalMessageId: "message", tenantId: "tenant" }), { jobId: "job", attempts: 3 });
});
it("rejects a private attachment before creating an outgoing message", async () => {
  await expect(new WhatsAppOutboundService().enqueueConversationMessage({ tenantId: "tenant", conversationId: "conversation", text: "", origin: "AGENT", media: { type: "document", url: "https://127.0.0.1/private.pdf" } })).rejects.toMatchObject({ statusCode: 400 });
  expect(mocks.outgoing).not.toHaveBeenCalled(); expect(mocks.add).not.toHaveBeenCalled();
});
