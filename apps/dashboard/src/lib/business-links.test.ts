import { describe, expect, it } from "vitest";
import { businessWhatsAppLink } from "./business-links";
describe("business WhatsApp links", () => {
  it.each([null, "javascript:alert(1)", "+94 77 123", "94770000000?phone=other"])("rejects invalid contact %s", value => {
    expect(businessWhatsAppLink(value, "Hi")).toBeNull();
  });
  it("preserves Sinhala, variants, and punctuation as message text", () => {
    const text = "කළු T-shirt / L & SKU #42?";
    const link = new URL(businessWhatsAppLink("94771234567", text)!);
    expect(link.origin).toBe("https://wa.me");
    expect(link.pathname).toBe("/94771234567");
    expect(link.searchParams.get("text")).toBe(text);
    expect([...link.searchParams.keys()]).toEqual(["text"]);
  });
});
