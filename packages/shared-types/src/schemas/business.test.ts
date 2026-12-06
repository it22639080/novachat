import { describe, expect, it } from "vitest";
import { businessProfileSchema, businessReportQuerySchema, publicBusinessParamsSchema, publicCatalogQuerySchema } from "./business.js";
import { productInputSchema } from "./commerce.js";

describe("business contracts", () => {
  it("keeps new websites private by default", () => {
    expect(businessProfileSchema.parse({ displayName: "NovaTech" })).toMatchObject({ isPublished: false, businessType: "MIXED", whatsappAccountId: null, showStockQuantity: false });
  });
  it.each(["javascript:alert(1)", "data:image/svg+xml,test", "http://example.test/logo.png"])("rejects unsafe logo URL %s", logoUrl => {
    expect(businessProfileSchema.safeParse({ displayName: "Shop", logoUrl }).success).toBe(false);
  });
  it.each(["2026-02-31", "2026-13-06", "yesterday"])("rejects invalid report date %s", date => {
    expect(businessReportQuerySchema.safeParse({ date }).success).toBe(false);
  });
  it("validates public slugs and bounded pagination", () => {
    expect(publicBusinessParamsSchema.safeParse({ slug: "../admin" }).success).toBe(false);
    expect(publicCatalogQuerySchema.safeParse({ productPage: -1 }).success).toBe(false);
    expect(publicCatalogQuerySchema.safeParse({ servicePage: 10001 }).success).toBe(false);
  });
  it("keeps variants optional for existing products and validates stock", () => {
    expect(productInputSchema.parse({ name: "Shirt", price: 1500, color: " Black ", size: " L ", stockQuantity: 4 })).toMatchObject({ color: "Black", size: "L", stockQuantity: 4 });
    expect(productInputSchema.safeParse({ name: "Shirt", price: 1500, stockQuantity: -1 }).success).toBe(false);
    expect(productInputSchema.safeParse({ name: "Service package", price: 7500 }).success).toBe(true);
  });
});
