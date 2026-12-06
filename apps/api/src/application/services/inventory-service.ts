import { Prisma, prisma } from "@novachat/database";
import type { OrderRestockInput, StockAdjustmentInput, StockMovementsQuery } from "@novachat/shared-types";
import { badRequest, conflict, notFound } from "../../shared/errors/app-error.js";
import { createPagination } from "../../shared/pagination/create-pagination.js";
import { billingTransaction } from "./subscription-billing.js";

type Actor = { userId?: string | null };

export async function restoreOrderItems(tx: Prisma.TransactionClient, tenantId: string, orderId: string,
  items: Array<{ itemId: string; quantity: number }>, reference: string, reason: string, actor: Actor) {
  for (const requested of items) {
    const item = await tx.orderItem.findFirst({ where: { id: requested.itemId, tenantId, orderId, deletedAt: null } });
    if (!item?.productId) throw badRequest("Only product items from this order can be restocked.");
    if (requested.quantity > item.quantity - item.restockedQuantity) throw badRequest(`Restock quantity exceeds the remaining quantity for ${item.name}.`);
    const product = await tx.product.findFirst({ where: { id: item.productId, tenantId } });
    if (!product) throw notFound("Product not found in this workspace.");
    const balance = product.stockQuantity + requested.quantity;
    if (balance > 2147483647) throw badRequest("Stock quantity exceeds the supported limit.");
    await tx.product.update({ where: { id: product.id }, data: {
      stockQuantity: balance,
      // Never republish an archived or deleted product while receiving returns.
      ...(product.status === "OUT_OF_STOCK" && !product.deletedAt ? { status: "ACTIVE", isActive: true } : {})
    } });
    await tx.orderItem.update({ where: { id: item.id }, data: { restockedQuantity: { increment: requested.quantity } } });
    await tx.stockMovement.create({ data: { tenantId, productId: product.id, orderId, orderItemId: item.id,
      actorUserId: actor.userId ?? null, reference: `${reference}:${item.id}`, type: reference.startsWith("cancel:") ? "CANCELLATION" : "RETURN",
      quantity: requested.quantity, balanceAfter: balance, reason } });
  }
}

export async function restoreUnshippedCancellation(tx: Prisma.TransactionClient, tenantId: string,
  order: { id: string; confirmedAt: Date | null; dispatchedAt: Date | null; deliveryStatus: string }, actor: Actor) {
  if (!order.confirmedAt || order.dispatchedAt || !["PENDING", "READY", "NOT_REQUIRED"].includes(order.deliveryStatus)) return;
  const items = await tx.orderItem.findMany({ where: { tenantId, orderId: order.id, deletedAt: null, productId: { not: null } } });
  const remaining = items.filter(item => item.quantity > item.restockedQuantity).map(item => ({ itemId: item.id, quantity: item.quantity - item.restockedQuantity }));
  if (!remaining.length) return;
  await restoreOrderItems(tx, tenantId, order.id, remaining, `cancel:${order.id}`, "Unshipped order cancelled", actor);
  await tx.orderTimelineEvent.create({ data: { tenantId, orderId: order.id, actorUserId: actor.userId ?? null,
    type: "STOCK_RESTORED", message: "Unshipped items returned to available stock." } });
}

export class InventoryService {
  async history(tenantId: string, productId: string, query: StockMovementsQuery) {
    if (!await prisma.product.findFirst({ where: { id: productId, tenantId } })) throw notFound("Product not found");
    const pagination = createPagination(query);
    const where = { tenantId, productId };
    const [items, total] = await prisma.$transaction([
      prisma.stockMovement.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: pagination.skip, take: pagination.take }),
      prisma.stockMovement.count({ where })
    ]);
    return { items, pagination: pagination.meta(total) };
  }

  async adjust(tenantId: string, productId: string, input: StockAdjustmentInput, actor: Actor) {
    return billingTransaction(async tx => {
      const reference = `adjust:${productId}:${input.requestId}`;
      const prior = await tx.stockMovement.findFirst({ where: { tenantId, reference } });
      if (prior) {
        if (prior.quantity !== input.quantity || prior.reason !== input.reason) throw conflict("This adjustment request was already used. Refresh and try again.");
        return prior;
      }
      const product = await tx.product.findFirst({ where: { id: productId, tenantId, deletedAt: null } });
      if (!product) throw notFound("Product not found");
      const balance = product.stockQuantity + input.quantity;
      if (balance < 0 || balance > 2147483647) throw badRequest("Stock must remain between zero and 2,147,483,647.");
      await tx.product.update({ where: { id: productId }, data: { stockQuantity: balance,
        ...(["ACTIVE", "OUT_OF_STOCK"].includes(product.status) ? { status: balance > 0 ? "ACTIVE" : "OUT_OF_STOCK", isActive: true } : {}) } });
      return tx.stockMovement.create({ data: { tenantId, productId, actorUserId: actor.userId ?? null, reference,
        type: "ADJUSTMENT", quantity: input.quantity, balanceAfter: balance, reason: input.reason } });
    });
  }

  async restock(tenantId: string, orderId: string, input: OrderRestockInput, actor: Actor) {
    return billingTransaction(async tx => {
      const order = await tx.order.findFirst({ where: { id: orderId, tenantId, deletedAt: null } });
      if (!order) throw notFound("Order not found");
      if (order.stockReviewRequired) throw badRequest("This historical return predates stock history. Review the opening balance and record any necessary stock adjustment from Products instead.");
      if (!order.confirmedAt) throw badRequest("This order never reserved stock.");
      if (!["CANCELLED", "REFUNDED"].includes(order.status) && order.deliveryStatus !== "RETURNED") throw badRequest("Cancel/refund the order or mark delivery Returned before receiving stock back.");
      const reference = `return:${orderId}:${input.requestId}`;
      const previous = await tx.stockMovement.findMany({ where: { tenantId, orderId, reference: { startsWith: `${reference}:` } } });
      if (previous.length) {
        if (previous.length !== input.items.length || previous.some(movement => movement.reason !== input.reason ||
          !input.items.some(item => item.itemId === movement.orderItemId && item.quantity === movement.quantity))) throw conflict("This restock request was already used with different items.");
        return { restocked: false, alreadyProcessed: true };
      }
      await restoreOrderItems(tx, tenantId, orderId, input.items, reference, input.reason, actor);
      await tx.orderTimelineEvent.create({ data: { tenantId, orderId, actorUserId: actor.userId ?? null,
        type: "STOCK_RESTORED", message: input.reason, metadata: { requestId: input.requestId, items: input.items } } });
      return { restocked: true, alreadyProcessed: false };
    });
  }
}
