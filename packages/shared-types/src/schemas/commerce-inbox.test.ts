import { describe, expect, it } from "vitest";
import { customerInputSchema } from "./crm.js";
import { inboxSendMessageSchema, inboxThreadQuerySchema } from "./inbox.js";
import { orderRestockSchema, stockAdjustmentSchema } from "./commerce.js";
const id = "11111111-1111-4111-8111-111111111111";
describe("customer and inbox forms", () => {
  it("allows omitted and blank optional customer fields", () => {
    expect(customerInputSchema.parse({ phone: "+94771234567", name: "  ", email: "" })).toMatchObject({ name: undefined, email: undefined });
    expect(customerInputSchema.safeParse({ phone: "+94771234567" }).success).toBe(true);
  });
  it("rejects invalid non-empty email with a field error", () => {
    const result = customerInputSchema.safeParse({ phone: "+94771234567", email: "not-an-email" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.flatten().fieldErrors.email).toContain("Enter a valid email address.");
  });
  it("accepts an attachment without a caption", () => {
    expect(inboxSendMessageSchema.parse({ type: "document", mediaUrl: "https://example.com/file.pdf" }).text).toBe("");
  });
  it.each([{ type: "text", text: " " }, { type: "image", text: "caption" }, { type: "image", mediaUrl: "http://example.com/file" }, { type: "document", mediaUrl: "https://example.com/file", text: "a".repeat(1025) }])("rejects incomplete or invalid message %j", value => {
    expect(inboxSendMessageSchema.safeParse(value).success).toBe(false);
  });
  it("caps page size and validates history cursors", () => {
    expect(inboxThreadQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(inboxThreadQuerySchema.safeParse({ before: "bad-cursor" }).success).toBe(false);
  });
  it("rejects duplicate restock items and zero adjustments", () => {
    expect(orderRestockSchema.safeParse({ requestId: id, reason: "Return", items: [{ itemId: id, quantity: 1 }, { itemId: id, quantity: 1 }] }).success).toBe(false);
    expect(stockAdjustmentSchema.safeParse({ requestId: id, reason: "Adjustment", quantity: 0 }).success).toBe(false);
  });
});
