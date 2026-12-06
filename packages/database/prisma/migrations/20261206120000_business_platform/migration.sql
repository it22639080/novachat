-- Additive changes only: existing products, orders, and tenant records are preserved.
ALTER TABLE "Product" ADD COLUMN "color" TEXT, ADD COLUMN "size" TEXT;

CREATE TABLE "BusinessProfile" (
  "tenantId" TEXT NOT NULL,
  "displayName" TEXT NOT NULL,
  "businessType" TEXT NOT NULL DEFAULT 'MIXED',
  "headline" TEXT NOT NULL DEFAULT '',
  "description" TEXT NOT NULL DEFAULT '',
  "logoUrl" TEXT,
  "contactEmail" TEXT,
  "address" TEXT NOT NULL DEFAULT '',
  "openingHours" TEXT NOT NULL DEFAULT '',
  "policies" TEXT NOT NULL DEFAULT '',
  "theme" TEXT NOT NULL DEFAULT 'EMERALD',
  "whatsappAccountId" TEXT,
  "showStockQuantity" BOOLEAN NOT NULL DEFAULT false,
  "isPublished" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BusinessProfile_pkey" PRIMARY KEY ("tenantId"),
  CONSTRAINT "BusinessProfile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BusinessProfile_whatsappAccountId_fkey" FOREIGN KEY ("whatsappAccountId") REFERENCES "WhatsAppAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "BusinessProfile_whatsappAccountId_idx" ON "BusinessProfile"("whatsappAccountId");
