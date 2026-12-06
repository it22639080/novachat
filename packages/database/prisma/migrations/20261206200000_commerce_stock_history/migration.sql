-- Preserve existing stock as an opening balance; do not replay historical orders.
ALTER TABLE "Order" ADD COLUMN "dispatchedAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "stockReviewRequired" BOOLEAN NOT NULL DEFAULT false;
-- Legacy cancelled/returned orders may already have been restocked manually.
-- Do not infer missing history or permit a second automatic return against it.
UPDATE "Order" SET "stockReviewRequired" = true WHERE "status" IN ('CANCELLED', 'REFUNDED') OR "deliveryStatus" = 'RETURNED';
ALTER TABLE "OrderItem" ADD COLUMN "restockedQuantity" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_restockedQuantity_check" CHECK ("restockedQuantity" >= 0 AND "restockedQuantity" <= "quantity");
UPDATE "Order" o SET "dispatchedAt" = o."updatedAt"
WHERE o."deliveryStatus" IN ('SHIPPED', 'DELIVERED', 'RETURNED') OR EXISTS (
  SELECT 1 FROM "OrderTimelineEvent" e WHERE e."orderId" = o."id" AND e."tenantId" = o."tenantId"
  AND e."metadata"->>'deliveryStatus' IN ('SHIPPED', 'DELIVERED', 'RETURNED')
);
CREATE TABLE "StockMovement" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "orderId" TEXT,
  "orderItemId" TEXT,
  "actorUserId" TEXT,
  "reference" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "balanceAfter" INTEGER NOT NULL,
  "reason" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StockMovement_balanceAfter_check" CHECK ("balanceAfter" >= 0),
  CONSTRAINT "StockMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StockMovement_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "StockMovement_tenantId_reference_key" ON "StockMovement"("tenantId", "reference");
CREATE INDEX "StockMovement_tenantId_productId_createdAt_idx" ON "StockMovement"("tenantId", "productId", "createdAt");
CREATE INDEX "StockMovement_tenantId_orderId_idx" ON "StockMovement"("tenantId", "orderId");
INSERT INTO "StockMovement" ("id", "tenantId", "productId", "reference", "type", "quantity", "balanceAfter", "reason")
SELECT gen_random_uuid()::text, "tenantId", "id", 'opening:' || "id", 'OPENING', "stockQuantity", "stockQuantity", 'Opening balance when stock history was enabled'
FROM "Product";
