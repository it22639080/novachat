import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ findAccount: vi.fn(), send: vi.fn(), attachment: vi.fn() }));
vi.mock("@novachat/database", () => ({ prisma: { whatsAppAccount: { findFirst: mocks.findAccount } } }));
vi.mock("../../infrastructure/crypto/secret-crypto.js", () => ({ decryptSecret: () => "synthetic-token" }));
vi.mock("../../infrastructure/whatsapp/whatsapp-cloud-client.js", () => ({ WhatsAppCloudClient: class { sendMessage = mocks.send; } }));
vi.mock("../../infrastructure/http/public-attachment.js", () => ({ fetchPublicAttachment: mocks.attachment }));
import { MetaCloudProviderAdapter } from "./meta-cloud-provider-adapter.js";
beforeEach(() => {
  vi.resetAllMocks();
  mocks.findAccount.mockResolvedValue({ phoneNumberId: "number", encryptedAccessToken: "encrypted" });
  mocks.attachment.mockResolvedValue({ url: "https://example.com/checked.pdf", data: Buffer.from("%PDF-1.7"), mimeType: "application/pdf" });
  mocks.send.mockResolvedValue({ messages: [{ id: "provider-id" }] });
});
describe("Cloud API media payloads", () => {
  it.each(["image", "document"] as const)("sends %s through the media API, retaining its caption", async type => {
    const result = await new MetaCloudProviderAdapter().sendMedia({ tenantId: "tenant", connectionId: "account", recipient: "+94771234567", internalMessageId: "message", text: "Caption", media: { type, url: "https://example.com/source" } });
    expect(mocks.findAccount.mock.calls[0]![0].where).toEqual({ id: "account", tenantId: "tenant", deletedAt: null });
    expect(mocks.send.mock.calls[0]![0].payload).toMatchObject({ type, [type]: { link: "https://example.com/checked.pdf", caption: "Caption" } });
    expect(result.providerMessageId).toBe("provider-id");
  });
  it("does not send when attachment validation fails", async () => {
    mocks.attachment.mockRejectedValue(new Error("Private address"));
    await expect(new MetaCloudProviderAdapter().sendMedia({ tenantId: "tenant", connectionId: "account", recipient: "94771234567", internalMessageId: "message", text: "", media: { type: "document", url: "https://example.com/source" } })).rejects.toThrow("Private address");
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
