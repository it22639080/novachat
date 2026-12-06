import { randomUUID } from "node:crypto";
import { prisma } from "@novachat/database";
import { z } from "zod";
import { appointmentInputSchema, dateTimeInTimeZone, isValidTimeZone, orderInputSchema, zonedTimeCandidates } from "@novachat/shared-types";
import { redisConnection } from "../../infrastructure/redis/redis.js";
import { FlowStateStore } from "../../infrastructure/chatbot/flow-state-store.js";
import { badRequest, forbidden } from "../../shared/errors/app-error.js";
import { assertConversationMessagingAccess } from "./subscription-billing.js";
import { CommerceService } from "./commerce-service.js";
import { AppointmentService } from "./appointment-service.js";

const requestSchema = z.object({
  kind: z.enum(["order", "booking"]),
  productId: z.string().uuid().optional(), quantity: z.coerce.number().int().min(1).max(999).default(1),
  serviceId: z.string().uuid().optional(), staffUserId: z.string().uuid().optional(),
  startsAt: z.string().max(80).optional(), timezone: z.string().max(80).refine(isValidTimeZone, "Use a valid IANA timezone").default("UTC"),
  customerName: z.string().trim().max(160).optional(), notes: z.string().trim().max(1000).optional()
});
export type ConversationActionRequest = z.input<typeof requestSchema>;
export type ActionOrigin = { type: "flow" | "agent"; id: string; nodeId?: string };
type PendingAction = {
  id: string; origin: ActionOrigin; request: z.infer<typeof requestSchema>;
  step: "name" | "time" | "confirm" | "complete"; prompt: string; expiresAt: number;
  price?: number; currency?: string; reply?: string; recordId?: string; confirmationMessageId?: string;
};
const locks = new FlowStateStore();
const appointments = new AppointmentService();
const commerce = new CommerceService();
const key = (tenantId: string, conversationId: string) => `conversation:action:${tenantId}:${conversationId}`;
const sameOrigin = (a: ActionOrigin, b: ActionOrigin) => a.type === b.type && a.id === b.id && a.nodeId === b.nodeId;
const isYes = (value: string) => ["yes", "confirm", "ඔව්", "ow"].includes(value.trim().toLowerCase());
const isNo = (value: string) => ["no", "cancel", "නැහැ", "epa"].includes(value.trim().toLowerCase());

export class ConversationActionService {
  async hasPending(tenantId: string, conversationId: string, origin: ActionOrigin, incomingMessageId?: string) {
    const raw = await redisConnection.get(key(tenantId, conversationId));
    if (!raw) return false;
    const pending = JSON.parse(raw) as PendingAction;
    return sameOrigin(pending.origin, origin) && (pending.step !== "complete" || Boolean(incomingMessageId && pending.confirmationMessageId === incomingMessageId));
  }

  async prepare(tenantId: string, conversationId: string, input: ConversationActionRequest, origin: ActionOrigin) {
    await assertConversationMessagingAccess(tenantId, conversationId);
    const conversation = await this.conversation(tenantId, conversationId);
    const pending: PendingAction = { id: randomUUID(), origin, request: requestSchema.parse({ ...input, timezone: input.timezone ?? conversation.tenant.timezone }), step: "confirm", prompt: "", expiresAt: Date.now() + 10 * 60_000 };
    pending.request.customerName ||= conversation.customer.name ?? undefined;
    await this.assertOrigin(tenantId, conversationId, pending);
    await this.describe(tenantId, conversationId, pending);
    await this.save(tenantId, conversationId, pending);
    return { reply: pending.prompt, done: false };
  }

  async respond(tenantId: string, conversationId: string, message: string, origin: ActionOrigin, incomingMessageId?: string) {
    return locks.withLock(tenantId, `${conversationId}:action`, async () => {
      const raw = await redisConnection.get(key(tenantId, conversationId));
      if (!raw) return null;
      const pending = JSON.parse(raw) as PendingAction;
      if (!sameOrigin(pending.origin, origin)) return null;
      if (pending.step === "complete") return origin.type === "agent" && (!incomingMessageId || pending.confirmationMessageId !== incomingMessageId) ? null : { reply: pending.reply!, done: true, recordId: pending.recordId };
      if (pending.expiresAt <= Date.now()) {
        await redisConnection.del(key(tenantId, conversationId));
        return { reply: "That confirmation expired. Please start the order or booking again.", done: true };
      }
      await assertConversationMessagingAccess(tenantId, conversationId);
      await this.assertOrigin(tenantId, conversationId, pending);
      if (isNo(message)) {
        pending.step = "complete"; pending.reply = "Cancelled. No order or booking was created.";
      } else if (pending.step === "name") {
        pending.request.customerName = z.string().trim().min(2).max(160).parse(message);
        await this.describe(tenantId, conversationId, pending);
      } else if (pending.step === "time") {
        pending.request.startsAt = this.parseTime(message, pending.request.timezone);
        await this.describe(tenantId, conversationId, pending);
      } else if (!isYes(message)) {
        return { reply: `${pending.prompt}\nReply YES to confirm or CANCEL to stop.`, done: false };
      } else {
        // Recover the saved record when a previous write succeeded but the receipt cache failed.
        const prior = pending.request.kind === "order"
          ? await prisma.order.findFirst({ where: { id: pending.id, tenantId, conversationId, deletedAt: null } })
          : await prisma.appointment.findFirst({ where: { id: pending.id, tenantId, conversationId, deletedAt: null } });
        if (prior) {
          pending.step = "complete"; pending.recordId = prior.id;
          pending.reply = `Your ${pending.request.kind === "order" ? "draft order" : "booking"} was saved (${prior.id}). Our team can help with any changes.`;
          if (incomingMessageId) pending.confirmationMessageId = incomingMessageId;
          await this.save(tenantId, conversationId, pending);
          return { reply: pending.reply, done: true, recordId: prior.id };
        }
        const oldPrice = pending.price;
        const oldCurrency = pending.currency;
        await this.describe(tenantId, conversationId, pending);
        if (pending.step !== "confirm" || oldPrice !== pending.price || oldCurrency !== pending.currency) {
          await this.save(tenantId, conversationId, pending);
          return { reply: `${pending.prompt}\nPlease confirm these current details.`, done: false };
        }
        const conversation = await this.conversation(tenantId, conversationId);
        if (pending.request.kind === "order") {
          const order = await commerce.createOrder(tenantId, orderInputSchema.parse({
            customerId: conversation.customerId, conversationId, customerName: pending.request.customerName,
            customerPhone: conversation.customer.phone, notes: pending.request.notes,
            status: "DRAFT", source: "AI", currency: pending.currency,
            items: [{ productId: pending.request.productId, quantity: pending.request.quantity }]
          }), { userId: null }, pending.id, { productId: pending.request.productId!, price: pending.price!, currency: pending.currency! });
          pending.recordId = order.id;
          pending.reply = `Draft order ${order.orderNumber ?? order.id} was saved. Total: ${order.currency} ${order.totalAmount.toFixed(2)}. Our team will confirm the order and payment.`;
        } else {
          const service = await this.service(tenantId, pending.request.serviceId);
          const appointment = await appointments.createAppointment(tenantId, appointmentInputSchema.parse({
            customerId: conversation.customerId, conversationId, customerName: pending.request.customerName,
            customerPhone: conversation.customer.phone, serviceId: service.id, staffUserId: pending.request.staffUserId,
            title: service.name, startsAt: pending.request.startsAt, timezone: pending.request.timezone,
            description: pending.request.notes, source: "AI", status: "CONFIRMED"
          }), { userId: null }, pending.id);
          pending.recordId = appointment.id;
          pending.reply = `Booking saved (${appointment.id}): ${service.name}, ${dateTimeInTimeZone(new Date(appointment.startsAt), appointment.timezone).replace("T", " ")} (${appointment.timezone}).`;
        }
        pending.step = "complete";
      }
      if (pending.step === "complete" && incomingMessageId) pending.confirmationMessageId = incomingMessageId;
      await this.save(tenantId, conversationId, pending);
      return { reply: pending.step === "complete" ? pending.reply! : pending.prompt, done: pending.step === "complete", recordId: pending.recordId };
    });
  }

  private async assertOrigin(tenantId: string, conversationId: string, pending: PendingAction) {
    if (pending.origin.type !== "agent") return;
    const conversation = await this.conversation(tenantId, conversationId);
    const candidates = await prisma.aiAgent.findMany({ where: { tenantId, status: "ACTIVE", deletedAt: null, OR: [{ assignedWhatsappAccountId: null }, ...(conversation.whatsappAccountId ? [{ assignedWhatsappAccountId: conversation.whatsappAccountId }] : [])] }, select: { id: true, assignedWhatsappAccountId: true } });
    const exact = candidates.filter(agent => conversation.whatsappAccountId && agent.assignedWhatsappAccountId === conversation.whatsappAccountId);
    const selected = exact.length ? exact : candidates.filter(agent => !agent.assignedWhatsappAccountId);
    if (selected.length !== 1 || selected[0]!.id !== pending.origin.id) throw forbidden("The active agent for this conversation changed. Please start again.");
    const agent = await prisma.aiAgent.findFirst({ where: { id: pending.origin.id, tenantId, status: "ACTIVE", deletedAt: null, OR: [{ assignedWhatsappAccountId: null }, { assignedWhatsappAccountId: conversation.whatsappAccountId }] } });
    const tool = pending.request.kind === "order" ? "create_draft_order" : "book_appointment";
    const allowed = pending.request.kind === "order" ? ["create_draft_order", "capture_lead", "confirm_after_customer_approval"] : ["book_appointment", "book_after_confirmation"];
    if (!agent || !agent.toolPermissions.includes(tool) || !agent.allowedActions.some(action => allowed.includes(action))) throw forbidden("This agent no longer has permission to complete this action.");
  }

  private async describe(tenantId: string, conversationId: string, pending: PendingAction) {
    const request = pending.request;
    const conversation = await this.conversation(tenantId, conversationId);
    if (!request.customerName) { pending.step = "name"; pending.prompt = "What name should we use for your order or booking?"; return; }
    if (request.kind === "order") {
      const product = await prisma.product.findFirst({ where: { id: request.productId ?? "", tenantId, deletedAt: null, status: "ACTIVE" } });
      if (!product) throw badRequest("This product is unavailable. Please choose an active product.");
      if (product.stockQuantity < request.quantity) throw badRequest("There is not enough stock for this quantity. Please choose a smaller quantity or contact our team.");
      pending.price = Number(product.price); pending.currency = product.currency;
      pending.prompt = `Create a draft order for ${request.quantity} × ${[product.name, product.color, product.size].filter(Boolean).join(" / ")}, total ${product.currency} ${(Number(product.price) * request.quantity).toFixed(2)}?\nName: ${request.customerName}\nContact: ${conversation.customer.phone}${request.notes ? `\nDetails: ${request.notes}` : ""}\nReply YES to confirm or CANCEL to stop. Payment and final approval remain with our team.`;
    } else {
      const service = await this.service(tenantId, request.serviceId);
      const staff = await prisma.tenantMember.findFirst({ where: { tenantId, userId: request.staffUserId ?? "", status: "ACTIVE", deletedAt: null } });
      if (!staff) throw badRequest("Please select an available staff member.");
      if (!request.startsAt) { pending.step = "time"; pending.prompt = `What date and time would you like for ${service.name}? Use YYYY-MM-DD HH:mm (${request.timezone}).`; return; }
      request.startsAt = this.parseTime(request.startsAt, request.timezone);
      const startsAt = new Date(request.startsAt);
      if (!Number.isFinite(startsAt.getTime()) || startsAt <= new Date()) throw badRequest("Please choose a future appointment time.");
      const available = await appointments.availability(tenantId, { serviceId: service.id, staffUserId: request.staffUserId!, date: dateTimeInTimeZone(startsAt, request.timezone).slice(0, 10), timezone: request.timezone });
      if (!available.slots.some(slot => slot.available && new Date(slot.startsAt).getTime() === startsAt.getTime())) throw badRequest("That time is unavailable. Please choose another available slot.");
      pending.prompt = `Book ${service.name} on ${dateTimeInTimeZone(startsAt, request.timezone).replace("T", " ")} (${request.timezone})?\nName: ${request.customerName}\nContact: ${conversation.customer.phone}\nReply YES to confirm or CANCEL to stop.`;
    }
    pending.step = "confirm";
  }

  private parseTime(value: string, timezone: string) {
    if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value.trim())) {
      const date = new Date(value.trim());
      if (Number.isFinite(date.getTime())) return date.toISOString();
    }
    const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(value.trim());
    const candidates = match ? zonedTimeCandidates(match[1]!, match[2]!, timezone) : [];
    if (candidates.length !== 1) throw badRequest("Use YYYY-MM-DD HH:mm for an unambiguous local time, or an ISO date with timezone offset.");
    return candidates[0]!.toISOString();
  }
  private async service(tenantId: string, id?: string) {
    const service = await prisma.serviceOffering.findFirst({ where: { id: id ?? "", tenantId, deletedAt: null, isActive: true } });
    if (!service) throw badRequest("This service is unavailable. Please select an active service.");
    return service;
  }
  private async conversation(tenantId: string, id: string) {
    const conversation = await prisma.conversation.findFirst({ where: { id, tenantId, deletedAt: null }, include: { customer: true, tenant: { select: { timezone: true } } } });
    if (!conversation || conversation.customer.status !== "ACTIVE" || conversation.customer.deletedAt) throw forbidden("Customer messaging is unavailable.");
    return conversation;
  }
  private async save(tenantId: string, conversationId: string, pending: PendingAction) {
    await redisConnection.set(key(tenantId, conversationId), JSON.stringify(pending), "EX", pending.step === "complete" ? 86400 : 600);
  }
}
