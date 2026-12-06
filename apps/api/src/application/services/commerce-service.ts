import { assertSubscriptionAccess, billingTransaction } from "./subscription-billing.js";
import { randomUUID } from "node:crypto";
import { restoreUnshippedCancellation } from "./inventory-service.js";
import { whatsAppOutboundService } from "./whatsapp-outbound-service.js";
import { Prisma, prisma } from "@novachat/database";
import type {
  AiCommerceToolInput,
  OrderConfirmationInput,
  OrderInput,
  OrdersQuery,
  OrderStatusUpdateInput,
  OrderUpdateInput,
  ProductCategoryInput,
  ProductInput,
  ProductsQuery,
  ProductUpdateInput
} from "@novachat/shared-types";
import { badRequest, conflict, forbidden, notFound } from "../../shared/errors/app-error.js";
import { createPagination } from "../../shared/pagination/create-pagination.js";

type Actor = {
  userId?: string | null;
};

const highValueApprovalThreshold = 500_000;

function assertOrderEdit(order: { status: string; confirmedAt?: Date | null; paymentStatus?: string; deliveryStatus?: string }, input: OrderUpdateInput | OrderStatusUpdateInput) {
  const committed = Boolean(order.confirmedAt) || ["CONFIRMED", "PAID", "FULFILLED"].includes(order.status);
  if (committed && "items" in input && input.items) throw badRequest("Confirmed order items cannot be changed. Create a new draft for different items.");
  if (!committed && (input.paymentStatus === "SUCCEEDED" || input.paymentStatus === "REFUNDED" || input.deliveryStatus && ["SHIPPED", "DELIVERED", "RETURNED"].includes(input.deliveryStatus)) && input.status !== "CONFIRMED") throw badRequest("Confirm the order before recording payment or dispatch.");
  if (input.status === "PAID" && (input.paymentStatus ?? order.paymentStatus) !== "SUCCEEDED") throw badRequest("Record a successful payment before marking the order paid.");
  if (input.status === "REFUNDED" && (input.paymentStatus ?? order.paymentStatus) !== "REFUNDED") throw badRequest("Record the refund payment status before marking the order refunded.");
  if (input.status === "FULFILLED" && !["DELIVERED", "NOT_REQUIRED"].includes(input.deliveryStatus ?? order.deliveryStatus ?? "")) throw badRequest("Mark delivery Delivered or Not required before fulfilling the order.");
  if (order.deliveryStatus === "RETURNED" && input.deliveryStatus && input.deliveryStatus !== "RETURNED") throw badRequest("Returned orders cannot be dispatched again. Create a new order.");
  if (["CANCELLED", "REFUNDED"].includes(order.status) && (input.paymentStatus === "SUCCEEDED" && input.paymentStatus !== order.paymentStatus || input.deliveryStatus && input.deliveryStatus !== order.deliveryStatus && ["READY", "SHIPPED", "DELIVERED"].includes(input.deliveryStatus))) throw badRequest("Cancelled or refunded orders cannot be paid or dispatched again.");
  if (!input.status || input.status === order.status) return;
  // A refund can follow cancellation without reopening the order or reserving stock again.
  if (order.status === "CANCELLED" && input.status === "REFUNDED") return;
  if (["CANCELLED", "REFUNDED"].includes(order.status)) throw badRequest("Cancelled or refunded orders cannot be reopened. Create a new draft instead.");
  if (committed && ["DRAFT", "PENDING"].includes(input.status)) throw badRequest("A confirmed order cannot return to draft or pending.");
  if (!committed && ["PAID", "FULFILLED"].includes(input.status)) throw badRequest("Confirm the order first to reserve its stock.");
}

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

function toNumber(value: Prisma.Decimal | number | null | undefined) {
  return value === null || value === undefined ? 0 : Number(value);
}

function serializeImage(image: {
  id: string;
  url: string;
  alt: string | null;
  position: number;
}) {
  return image;
}

function serializeProduct(product: ProductRecord) {
  return {
    id: product.id,
    categoryId: product.categoryId,
    category: product.category,
    sku: product.sku,
    color: product.color,
    size: product.size,
    name: product.name,
    description: product.description,
    price: toNumber(product.price),
    currency: product.currency,
    stockQuantity: product.stockQuantity,
    status: product.status,
    isActive: product.isActive,
    images: product.images.map(serializeImage),
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString()
  };
}

function serializeOrder(order: OrderRecord) {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    customerId: order.customerId,
    conversationId: order.conversationId,
    customerName: order.customerName ?? order.customer?.name ?? null,
    customerPhone: order.customerPhone ?? order.customer?.phone ?? null,
    customerEmail: order.customerEmail ?? order.customer?.email ?? null,
    deliveryAddress: order.deliveryAddress,
    status: order.status,
    paymentStatus: order.paymentStatus,
    deliveryStatus: order.deliveryStatus,
    source: order.source,
    subtotalAmount: toNumber(order.subtotalAmount),
    totalAmount: toNumber(order.totalAmount),
    currency: order.currency,
    notes: order.notes,
    requiresApproval: order.requiresApproval,
    approvedAt: order.approvedAt?.toISOString() ?? null,
    confirmedAt: order.confirmedAt?.toISOString() ?? null,
    dispatchedAt: order.dispatchedAt?.toISOString() ?? null,
    stockReviewRequired: order.stockReviewRequired,
    customer: order.customer,
    items: order.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      name: item.name,
      sku: item.sku,
      quantity: item.quantity,
      restockedQuantity: item.restockedQuantity,
      unitPrice: toNumber(item.unitPrice),
      lineTotal: toNumber(item.lineTotal)
    })),
    timeline: order.timeline.map((event) => ({
      id: event.id,
      type: event.type,
      message: event.message,
      metadata: event.metadata,
      createdAt: event.createdAt.toISOString()
    })),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString()
  };
}

type ProductRecord = Prisma.ProductGetPayload<{
  include: {
    category: { select: { id: true; name: true; slug: true } };
    images: { where: { deletedAt: null }; orderBy: { position: "asc" } };
  };
}>;

const orderInclude = {
  customer: { select: { id: true, name: true, phone: true, email: true } },
  items: { where: { deletedAt: null }, orderBy: { createdAt: "asc" as const } },
  timeline: { where: { deletedAt: null }, orderBy: { createdAt: "asc" as const } }
};

type OrderRecord = Prisma.OrderGetPayload<{
  include: typeof orderInclude;
}>;

const productInclude = {
  category: { select: { id: true, name: true, slug: true } },
  images: { where: { deletedAt: null }, orderBy: { position: "asc" as const } }
};

async function resolveCategory(tenantId: string, input: ProductInput | ProductUpdateInput) {
  if (input.categoryId === null) {
    return null;
  }

  if (input.categoryId) {
    const category = await prisma.productCategory.findFirst({
      where: { id: input.categoryId, tenantId, deletedAt: null },
      select: { id: true }
    });
    if (!category) {
      throw notFound("Product category not found");
    }
    return category.id;
  }

  if (input.categoryName) {
    const slug = slugify(input.categoryName);
    const category = await prisma.productCategory.upsert({
      where: { tenantId_slug: { tenantId, slug } },
      update: { deletedAt: null },
      create: { tenantId, name: input.categoryName, slug },
      select: { id: true }
    });
    return category.id;
  }

  return undefined;
}

async function nextOrderNumber(tx: Prisma.TransactionClient, tenantId: string) {
  const count = await tx.order.count({ where: { tenantId } });
  return `ORD-${String(count + 1).padStart(6, "0")}`;
}

async function resolveOrderItems(
  tx: Prisma.TransactionClient,
  tenantId: string,
  items: OrderInput["items"]
) {
  const resolved = [];

  for (const item of items) {
    if (item.productId) {
      const product = await tx.product.findFirst({
        where: { id: item.productId, tenantId, deletedAt: null },
        select: { id: true, sku: true, name: true, color: true, size: true, price: true, currency: true, stockQuantity: true, status: true }
      });

      if (!product) {
        throw notFound("Product not found");
      }

      resolved.push({
        productId: product.id,
        name: item.name ?? [product.name, product.color, product.size].filter(Boolean).join(" / "),
        sku: item.sku ?? product.sku,
        quantity: item.quantity,
        unitPrice: item.unitPrice ?? toNumber(product.price),
        stockQuantity: product.stockQuantity,
        productStatus: product.status
      });
      continue;
    }

    if (!item.name || item.unitPrice === undefined) {
      throw badRequest("Manual order items require name and unitPrice");
    }

    resolved.push({
      productId: null,
      name: item.name,
      sku: item.sku,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      stockQuantity: null,
      productStatus: null
    });
  }

  return resolved;
}

async function productWithRelations(productId: string) {
  return prisma.product.findUniqueOrThrow({
    where: { id: productId },
    include: productInclude
  });
}

async function orderWithRelations(orderId: string) {
  return prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    include: orderInclude
  });
}

async function assertOrderReferences(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: { customerId?: string | null | undefined; conversationId?: string | null | undefined }
) {
  if (input.customerId && !await tx.customer.findFirst({
    where: { id: input.customerId, tenantId, deletedAt: null }, select: { id: true }
  })) {
    throw notFound("Customer not found in this tenant");
  }
  if (input.conversationId && !await tx.conversation.findFirst({
    where: { id: input.conversationId, tenantId, deletedAt: null }, select: { id: true }
  })) {
    throw notFound("Conversation not found in this tenant");
  }
}

export class CommerceService {
  async productCategories(tenantId: string) {
    return prisma.productCategory.findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { name: "asc" },
      select: { id: true, name: true, slug: true }
    });
  }

  async createProductCategory(tenantId: string, input: ProductCategoryInput) {
    const slug = input.slug ? slugify(input.slug) : slugify(input.name);
    const category = await prisma.productCategory.upsert({
      where: { tenantId_slug: { tenantId, slug } },
      update: { name: input.name, deletedAt: null },
      create: { tenantId, name: input.name, slug },
      select: { id: true, name: true, slug: true }
    });
    return category;
  }

  async products(tenantId: string, query: ProductsQuery) {
    const pagination = createPagination(query);
    const where = {
      tenantId,
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(query.color ? { color: { equals: query.color, mode: "insensitive" as const } } : {}),
      ...(query.size ? { size: { equals: query.size, mode: "insensitive" as const } } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: "insensitive" as const } },
              { sku: { contains: query.search, mode: "insensitive" as const } },
              { color: { contains: query.search, mode: "insensitive" as const } },
              { size: { contains: query.search, mode: "insensitive" as const } },
              { description: { contains: query.search, mode: "insensitive" as const } }
            ]
          }
        : {})
    };

    const [items, total] = await prisma.$transaction([
      prisma.product.findMany({
        where,
        include: productInclude,
        orderBy: { [query.sortBy]: query.sortDirection },
        skip: pagination.skip,
        take: pagination.take
      }),
      prisma.product.count({ where })
    ]);

    return { items: items.map(serializeProduct), pagination: pagination.meta(total) };
  }

  async createProduct(tenantId: string, input: ProductInput, actor: Actor = {}) {
    const categoryId = await resolveCategory(tenantId, input);
    const productId = await prisma.$transaction(async (tx) => {
      const product = await tx.product.create({
        data: {
          tenantId,
          ...(categoryId !== undefined ? { categoryId } : {}),
          ...(input.sku !== undefined ? { sku: input.sku } : {}),
          color: input.color || null,
          size: input.size || null,
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
          price: input.price,
          currency: input.currency,
          stockQuantity: input.stockQuantity,
          status: input.status,
          isActive: input.isActive ?? input.status === "ACTIVE"
        }
      });

      await tx.stockMovement.create({ data: { tenantId, productId: product.id, reference: `opening:${product.id}`,
        type: "OPENING", quantity: input.stockQuantity, balanceAfter: input.stockQuantity, reason: "Product created",
        actorUserId: actor.userId ?? null } });

      if (input.images.length) {
        await tx.productImage.createMany({
          data: input.images.map((image) => ({
            tenantId,
            productId: product.id,
            url: image.url,
            alt: image.alt ?? null,
            position: image.position
          }))
        });
      }

      return product.id;
    });

    return serializeProduct(await productWithRelations(productId));
  }

  async updateProduct(tenantId: string, productId: string, input: ProductUpdateInput, actor: Actor = {}) {
    const categoryId = await resolveCategory(tenantId, input);
    const product = await billingTransaction(async (tx) => {
      const existing = await tx.product.findFirst({ where: { id: productId, tenantId, deletedAt: null } });
      if (!existing) throw notFound("Product not found");
      if (input.stockQuantity !== undefined && input.expectedStockQuantity !== undefined && existing.stockQuantity !== input.expectedStockQuantity) throw conflict("Stock changed since you opened this product. Refresh before editing its quantity.");
      if (input.images) {
        await tx.productImage.updateMany({
          where: { tenantId, productId },
          data: { deletedAt: new Date() }
        });
      }

      const data: Prisma.ProductUncheckedUpdateInput = {
        ...(categoryId !== undefined ? { categoryId } : {}),
        ...(input.sku !== undefined ? { sku: input.sku } : {}),
        ...(input.color !== undefined ? { color: input.color || null } : {}),
        ...(input.size !== undefined ? { size: input.size || null } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.price !== undefined ? { price: input.price } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.stockQuantity !== undefined ? { stockQuantity: input.stockQuantity } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.isActive === undefined && input.status ? { isActive: input.status === "ACTIVE" } : {})
      };

      await tx.product.update({
        where: { id: productId },
        data
      });
      if (input.stockQuantity !== undefined && input.stockQuantity !== existing.stockQuantity) {
        await tx.stockMovement.create({ data: { tenantId, productId, reference: `edit:${randomUUID()}`, type: "ADJUSTMENT",
          quantity: input.stockQuantity - existing.stockQuantity, balanceAfter: input.stockQuantity,
          reason: input.stockReason ?? "Product stock edited", actorUserId: actor.userId ?? null } });
      }

      if (input.images?.length) {
        await tx.productImage.createMany({
          data: input.images.map((image) => ({
            tenantId,
            productId,
            url: image.url,
            alt: image.alt ?? null,
            position: image.position
          }))
        });
      }

      return productId;
    });

    return serializeProduct(await productWithRelations(product));
  }

  async deleteProduct(tenantId: string, productId: string) {
    const product = await prisma.product.findFirst({ where: { id: productId, tenantId, deletedAt: null } });
    if (!product) {
      throw notFound("Product not found");
    }

    await prisma.product.update({
      where: { id: productId },
      data: { deletedAt: new Date(), isActive: false, status: "ARCHIVED" }
    });

    return { deleted: true };
  }

  async orders(tenantId: string, query: OrdersQuery) {
    const pagination = createPagination(query);
    const where = {
      tenantId,
      deletedAt: null,
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.conversationId ? { conversationId: query.conversationId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}),
      ...(query.deliveryStatus ? { deliveryStatus: query.deliveryStatus } : {}),
      ...(query.source ? { source: query.source } : {}),
      ...(query.search
        ? {
            OR: [
              { orderNumber: { contains: query.search, mode: "insensitive" as const } },
              { customerName: { contains: query.search, mode: "insensitive" as const } },
              { customerPhone: { contains: query.search, mode: "insensitive" as const } }
            ]
          }
        : {})
    };

    const [items, total] = await prisma.$transaction([
      prisma.order.findMany({
        where,
        include: orderInclude,
        orderBy: { [query.sortBy]: query.sortDirection },
        skip: pagination.skip,
        take: pagination.take
      }),
      prisma.order.count({ where })
    ]);

    return { items: items.map(serializeOrder), pagination: pagination.meta(total) };
  }

  async order(tenantId: string, orderId: string) {
    const order = await prisma.order.findFirst({
      where: { id: orderId, tenantId, deletedAt: null },
      include: orderInclude
    });
    if (!order) {
      throw notFound("Order not found");
    }
    return serializeOrder(order);
  }

  async createOrder(tenantId: string, input: OrderInput, actor: Actor, idempotencyId?: string, quote?: { productId: string; price: number; currency: string }) {
    if (!["DRAFT", "PENDING"].includes(input.status)) throw badRequest("Create a draft or pending order first, then confirm it to reserve stock.");
    assertOrderEdit({ status: "DRAFT" }, input);
    const orderId = await billingTransaction(async (tx) => {
      if (idempotencyId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext('orders'))`;
        const existing = await tx.order.findFirst({ where: { id: idempotencyId, tenantId, deletedAt: null }, select: { id: true } });
        if (existing) return existing.id;
        await assertSubscriptionAccess(tenantId, tx);
        const customer = await tx.customer.findFirst({ where: { id: input.customerId ?? "", tenantId, deletedAt: null, status: "ACTIVE" }, select: { id: true } });
        if (!customer) throw forbidden("Customer messaging is unavailable.");
      }
      await assertOrderReferences(tx, tenantId, input);
      if (quote) {
        const product = await tx.product.findFirst({ where: { id: quote.productId, tenantId, deletedAt: null, status: "ACTIVE" } });
        if (!product || Number(product.price) !== quote.price || product.currency !== quote.currency || product.stockQuantity < input.items.reduce((sum, item) => sum + item.quantity, 0)) {
          throw badRequest("The product price or availability changed. Please start again to confirm current details.");
        }
      }
      const items = await resolveOrderItems(tx, tenantId, input.items);
      const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
      const requiresApproval = input.requiresApproval ?? subtotal >= highValueApprovalThreshold;
      const orderNumber = await nextOrderNumber(tx, tenantId);

      const order = await tx.order.create({
        data: {
          tenantId,
          orderNumber,
          ...(idempotencyId ? { id: idempotencyId } : {}),
          ...(input.customerId !== undefined ? { customerId: input.customerId } : {}),
          ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
          ...(input.customerName !== undefined ? { customerName: input.customerName } : {}),
          ...(input.customerPhone !== undefined ? { customerPhone: input.customerPhone } : {}),
          ...(input.customerEmail !== undefined ? { customerEmail: input.customerEmail } : {}),
          ...(input.deliveryAddress !== undefined ? { deliveryAddress: input.deliveryAddress } : {}),
          status: input.status,
          paymentStatus: input.paymentStatus,
          deliveryStatus: input.deliveryStatus,
          source: input.source,
          currency: input.currency,
          subtotalAmount: subtotal,
          totalAmount: subtotal,
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          requiresApproval
        }
      });

      await tx.orderItem.createMany({
        data: items.map((item) => ({
          tenantId,
          orderId: order.id,
          productId: item.productId,
          name: item.name,
          sku: item.sku ?? null,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          lineTotal: item.unitPrice * item.quantity
        }))
      });

      await tx.orderTimelineEvent.create({
        data: {
          tenantId,
          orderId: order.id,
          actorUserId: actor.userId ?? null,
          type: "ORDER_CREATED",
          message: `Order ${orderNumber} created as ${input.status.toLowerCase()}`
        },
      });

      const owners = await tx.tenantMember.findMany({ where: { tenantId, deletedAt: null, status: "ACTIVE", role: { in: ["OWNER", "ADMIN"] } }, select: { userId: true } });
      if (owners.length) await tx.notification.createMany({ data: owners.map(owner => ({
        tenantId, userId: owner.userId, title: "New customer order",
        body: `${orderNumber} · ${input.currency} ${subtotal.toFixed(2)} · ${input.status.toLowerCase()}`,
        metadata: { orderId: order.id, source: input.source }
      })) });

      return order.id;
    });

    return serializeOrder(await orderWithRelations(orderId));
  }

  async updateOrder(tenantId: string, orderId: string, input: OrderUpdateInput, actor: Actor) {
    const updatedOrderId = await billingTransaction(async (tx) => {
      const existing = await tx.order.findFirst({ where: { id: orderId, tenantId, deletedAt: null } });
      if (!existing) throw notFound("Order not found");
      assertOrderEdit(existing, input);
      if (input.status === "CONFIRMED" && ["DRAFT", "PENDING"].includes(existing.status)) throw badRequest("Save the draft, then use Confirm order to reserve stock.");
      await assertOrderReferences(tx, tenantId, {
        customerId: input.customerId ?? existing.customerId,
        conversationId: input.conversationId ?? existing.conversationId
      });
      let totals: { subtotalAmount?: number; totalAmount?: number } = {};
      if (input.items) {
        const items = await resolveOrderItems(tx, tenantId, input.items);
        await tx.orderItem.deleteMany({ where: { tenantId, orderId } });
        await tx.orderItem.createMany({
          data: items.map((item) => ({
            tenantId,
            orderId,
            productId: item.productId,
            name: item.name,
            sku: item.sku ?? null,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            lineTotal: item.unitPrice * item.quantity
          }))
        });
        const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
        totals = { subtotalAmount: subtotal, totalAmount: subtotal };
      }

      await tx.orderTimelineEvent.create({
        data: {
          tenantId,
          orderId,
          actorUserId: actor.userId ?? null,
          type: "ORDER_UPDATED",
          message: "Order details updated"
        }
      });

      const data: Prisma.OrderUncheckedUpdateInput = {
        ...(input.customerId !== undefined ? { customerId: input.customerId } : {}),
        ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
        ...(input.customerName !== undefined ? { customerName: input.customerName } : {}),
        ...(input.customerPhone !== undefined ? { customerPhone: input.customerPhone } : {}),
        ...(input.customerEmail !== undefined ? { customerEmail: input.customerEmail } : {}),
        ...(input.deliveryAddress !== undefined ? { deliveryAddress: input.deliveryAddress } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.paymentStatus !== undefined ? { paymentStatus: input.paymentStatus } : {}),
        ...(input.deliveryStatus !== undefined ? { deliveryStatus: input.deliveryStatus } : {}),
        ...(!existing.dispatchedAt && input.deliveryStatus && ["SHIPPED", "DELIVERED", "RETURNED"].includes(input.deliveryStatus) ? { dispatchedAt: new Date() } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.requiresApproval !== undefined ? { requiresApproval: input.requiresApproval } : {}),
        ...totals
      };

      await tx.order.update({
        where: { id: orderId },
        data
      });
      if (input.status === "CANCELLED" && existing.status !== "CANCELLED") {
        await restoreUnshippedCancellation(tx, tenantId, { ...existing, deliveryStatus: input.deliveryStatus ?? existing.deliveryStatus }, actor);
      }

      return orderId;
    });

    return serializeOrder(await orderWithRelations(updatedOrderId));
  }

  async updateOrderStatus(tenantId: string, orderId: string, input: OrderStatusUpdateInput, actor: Actor) {
    const order = await prisma.order.findFirst({ where: { id: orderId, tenantId, deletedAt: null } });
    if (!order) {
      throw notFound("Order not found");
    }

    assertOrderEdit(order, input);
    if (input.status === "CONFIRMED" && ["DRAFT", "PENDING"].includes(order.status)) return this.confirmOrder(tenantId, orderId, actor, input);

    await billingTransaction(async tx => {
      const current = await tx.order.findFirst({ where: { id: orderId, tenantId, deletedAt: null } });
      if (!current) throw notFound("Order not found");
      assertOrderEdit(current, input);
      if (input.status === "CONFIRMED" && ["DRAFT", "PENDING"].includes(current.status)) throw badRequest("Use Confirm order to reserve stock.");
      await tx.order.update({
        where: { id: orderId },
        data: {
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.paymentStatus !== undefined ? { paymentStatus: input.paymentStatus } : {}),
          ...(input.deliveryStatus !== undefined ? { deliveryStatus: input.deliveryStatus } : {}),
          ...(!current.dispatchedAt && input.deliveryStatus && ["SHIPPED", "DELIVERED", "RETURNED"].includes(input.deliveryStatus) ? { dispatchedAt: new Date() } : {})
        }
      });
      if (input.status === "CANCELLED" && current.status !== "CANCELLED") {
        await restoreUnshippedCancellation(tx, tenantId, { ...current, deliveryStatus: input.deliveryStatus ?? current.deliveryStatus }, actor);
      }
      await tx.orderTimelineEvent.create({
        data: {
          tenantId,
          orderId,
          actorUserId: actor.userId ?? null,
          type: "STATUS_UPDATED",
          message: input.note ?? "Order status updated",
          metadata: input as Prisma.InputJsonValue
        }
      });
    });

    return serializeOrder(await orderWithRelations(orderId));
  }

  async approveOrder(tenantId: string, orderId: string, actor: Actor) {
    const order = await prisma.order.findFirst({ where: { id: orderId, tenantId, deletedAt: null } });
    if (!order) {
      throw notFound("Order not found");
    }

    await prisma.$transaction([
      prisma.order.update({
        where: { id: orderId },
        data: { approvedAt: new Date(), approvedByUserId: actor.userId ?? null }
      }),
      prisma.orderTimelineEvent.create({
        data: {
          tenantId,
          orderId,
          actorUserId: actor.userId ?? null,
          type: "ORDER_APPROVED",
          message: "High-value order approved by staff"
        }
      })
    ]);

    return serializeOrder(await orderWithRelations(orderId));
  }

  async confirmOrder(tenantId: string, orderId: string, actor: Actor, statusInput?: OrderStatusUpdateInput) {
    const confirmedOrderId = await billingTransaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: orderId, tenantId, deletedAt: null },
        include: { items: { where: { deletedAt: null } } }
      });

      if (!order) {
        throw notFound("Order not found");
      }

      if (order.status !== "DRAFT" && order.status !== "PENDING") {
        throw badRequest("Only draft or pending orders can be confirmed");
      }

      if (order.requiresApproval && !order.approvedAt) {
        throw forbidden("This high-value order requires staff approval before confirmation");
      }

      for (const item of order.items) {
        if (!item.productId) {
          continue;
        }

        const product = await tx.product.findFirst({
          where: { id: item.productId, tenantId, deletedAt: null },
          select: { stockQuantity: true, name: true }
        });
        if (!product || product.stockQuantity < item.quantity) {
          throw badRequest(`Not enough stock for ${item.name}`);
        }
        const reserved = await tx.product.updateMany({
          where: { id: item.productId, tenantId, deletedAt: null, stockQuantity: { gte: item.quantity }, status: "ACTIVE", isActive: true },
          data: { stockQuantity: { decrement: item.quantity } }
        });
        if (reserved.count !== 1) throw badRequest(`Not enough available stock for ${item.name}`);
        await tx.stockMovement.create({ data: { tenantId, productId: item.productId, orderId, orderItemId: item.id,
          reference: `confirm:${item.id}`, type: "ORDER_CONFIRMED", quantity: -item.quantity,
          balanceAfter: product.stockQuantity - item.quantity, reason: `Stock reserved for ${order.orderNumber ?? order.id}`, actorUserId: actor.userId ?? null } });
      }

      await tx.order.update({
        where: { id: orderId },
        data: {
          status: "CONFIRMED",
          confirmedAt: new Date(),
          ...(statusInput?.paymentStatus ? { paymentStatus: statusInput.paymentStatus } : {}),
          ...(statusInput?.deliveryStatus ? { deliveryStatus: statusInput.deliveryStatus } : {})
          , ...(statusInput?.deliveryStatus && ["SHIPPED", "DELIVERED", "RETURNED"].includes(statusInput.deliveryStatus) ? { dispatchedAt: new Date() } : {})
        }
      });

      await tx.orderTimelineEvent.create({
        data: {
          tenantId,
          orderId,
          actorUserId: actor.userId ?? null,
          type: "ORDER_CONFIRMED",
          message: statusInput?.note ?? "Order confirmed by staff"
        }
      });

      return orderId;
    });

    return serializeOrder(await orderWithRelations(confirmedOrderId));
  }

  async confirmationConversations(tenantId: string, orderId: string) {
    const order = await prisma.order.findFirst({ where: { id: orderId, tenantId, deletedAt: null } });
    if (!order) throw notFound("Order not found");
    const digits = order.customerPhone?.replace(/\D/g, "");
    if (!order.customerId && !digits) return [];
    return prisma.conversation.findMany({ where: { tenantId, deletedAt: null,
      ...(order.customerId ? { customerId: order.customerId } : { customer: { phone: { in: [digits!, `+${digits}`, order.customerPhone!] } } }) },
      select: { id: true, subject: true, whatsappAccount: { select: { phoneNumberId: true, displayName: true, displayPhoneNumber: true } } },
      orderBy: { lastMessageAt: "desc" }, take: 100 });
  }

  async sendConfirmation(tenantId: string, orderId: string, input: OrderConfirmationInput, actor: Actor) {
    const order = await prisma.order.findFirst({
      where: { id: orderId, tenantId, deletedAt: null },
      include: orderInclude
    });
    if (!order) {
      throw notFound("Order not found");
    }

    if (!order.confirmedAt || ["CANCELLED", "REFUNDED"].includes(order.status)) throw badRequest("Confirm an active order before sending its confirmation.");
    const conversationId = input.conversationId ?? order.conversationId;
    if (!conversationId) throw badRequest("Select a conversation with this customer before sending confirmation.");
    const conversation = await prisma.conversation.findFirst({ where: { id: conversationId, tenantId, deletedAt: null }, include: { customer: true, whatsappAccount: true } });
    if (!conversation) throw notFound("Conversation not found in this workspace.");
    const phone = (value: string | null | undefined) => value?.replace(/\D/g, "");
    if (order.customerId ? conversation.customerId !== order.customerId : !phone(order.customerPhone) || phone(order.customerPhone) !== phone(conversation.customer.phone)) throw badRequest("Select a conversation belonging to this order's customer.");
    const simulated = !conversation.whatsappAccount || conversation.whatsappAccount.phoneNumberId === "simulator";
    if (simulated !== (input.channel === "SIMULATOR")) throw badRequest("The selected conversation does not match the confirmation channel.");

    const message =
      input.message ??
      `Order ${order.orderNumber ?? order.id} confirmation: ${order.items
        .map((item) => `${item.quantity} x ${item.name}`)
        .join(", ")}. Total ${order.currency} ${Number(order.totalAmount).toFixed(2)}.`;

    const delivery = await whatsAppOutboundService.enqueueConversationText({ tenantId, conversationId, text: message, origin: "AGENT" });
    await prisma.orderTimelineEvent.create({
      data: {
        tenantId,
        orderId,
        actorUserId: actor.userId ?? null,
        type: delivery.queued ? "CONFIRMATION_QUEUED" : "CONFIRMATION_SIMULATED",
        message: delivery.queued ? "WhatsApp confirmation queued. Check the Inbox for delivery status." : "Confirmation added to the simulator conversation.",
        metadata: { channel: input.channel, messageId: delivery.message.id, conversationId }
      }
    });

    return { queued: delivery.queued, simulated: !delivery.queued, channel: input.channel, conversationId, messageId: delivery.message.id };
  }
}

export class AiCommerceToolService {
  private readonly commerce = new CommerceService();

  async execute(tenantId: string, input: AiCommerceToolInput, actor?: Actor) {
    const logInput = input.input as Prisma.InputJsonValue;
    try {
      const result = await this.executeTool(tenantId, input);
      await prisma.aiToolCallLog.create({
        data: {
          tenantId,
          actorUserId: actor?.userId ?? null,
          conversationId: input.conversationId ?? null,
          orderId: typeof result === "object" && result && "id" in result ? String(result.id) : null,
          toolName: input.toolName,
          status: "SUCCESS",
          input: logInput,
          output: result as Prisma.InputJsonValue
        }
      });
      return result;
    } catch (error) {
      await prisma.aiToolCallLog.create({
        data: {
          tenantId,
          actorUserId: actor?.userId ?? null,
          conversationId: input.conversationId ?? null,
          toolName: input.toolName,
          status: error instanceof Error && error.message.includes("confirmation") ? "BLOCKED" : "FAILED",
          input: logInput,
          error: error instanceof Error ? error.message : "AI commerce tool failed"
        }
      });
      throw error;
    }
  }

  private async executeTool(tenantId: string, tool: AiCommerceToolInput) {
    if (tool.toolName === "search_products") {
      return this.commerce.products(tenantId, {
        page: 1,
        pageSize: 10,
        sortDirection: "desc",
        sortBy: "createdAt",
        search: typeof tool.input.query === "string" ? tool.input.query : undefined,
        status: "ACTIVE"
      });
    }

    if (tool.toolName === "check_product_availability") {
      const productId = String(tool.input.productId ?? "");
      const quantity = Number(tool.input.quantity ?? 1);
      const product = await prisma.product.findFirst({
        where: { id: productId, tenantId, deletedAt: null },
        select: { id: true, name: true, stockQuantity: true, status: true }
      });
      if (!product) {
        throw notFound("Product not found");
      }
      return { ...product, requestedQuantity: quantity, available: product.status === "ACTIVE" && product.stockQuantity >= quantity };
    }

    if (tool.toolName === "create_draft_order") {
      return this.commerce.createOrder(
        tenantId,
        {
          ...(tool.input as OrderInput),
          status: "DRAFT",
          source: "AI",
          conversationId: tool.conversationId ?? (tool.input.conversationId as string | undefined)
        },
        { userId: null }
      );
    }

    if (tool.toolName === "confirm_order") {
      throw forbidden("AI cannot create final orders without customer confirmation and staff-controlled confirmation");
    }

    if (tool.toolName === "update_order_status") {
      const orderId = String(tool.input.orderId ?? "");
      return this.commerce.updateOrderStatus(
        tenantId,
        orderId,
        tool.input as OrderStatusUpdateInput,
        { userId: null }
      );
    }

    if (tool.toolName === "get_order_status") {
      return this.commerce.order(tenantId, String(tool.input.orderId ?? ""));
    }

    throw badRequest("Unsupported AI commerce tool");
  }
}
