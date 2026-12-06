import { prisma } from "@novachat/database";
import { z } from "zod";
import { availabilityQuerySchema } from "@novachat/shared-types";
import type { AiToolDefinition } from "../ai/ai-provider.js";
import { forbidden } from "../../shared/errors/app-error.js";
import { ConversationActionService } from "./conversation-action-service.js";
import { AppointmentService } from "./appointment-service.js";
import { KnowledgeService } from "./knowledge-service.js";

type Agent = { id: string; toolPermissions: string[]; allowedActions: string[]; knowledgeDocumentIds: string[] };
const str = { type: "string" };
const definitions: Array<{ name: string; description: string; properties: Record<string, unknown>; required: string[] }> = [
  { name: "search_products", description: "Find products and their actual IDs, prices, colour, size and stock. Put the product name in query; use color and size for an exact variant. Ask which variant the customer wants if ambiguous; never invent stock.", properties: { query: str, color: str, size: str }, required: ["query"] },
  { name: "check_product_availability", description: "Check an existing product's stock.", properties: { productId: str, quantity: { type: "integer", minimum: 1, maximum: 999 } }, required: ["productId", "quantity"] },
  { name: "create_draft_order", description: "Prepare a draft order confirmation. This does not create an order until the customer replies YES to the confirmation prompt.", properties: { productId: str, quantity: { type: "integer", minimum: 1, maximum: 999 }, customerName: str, notes: str }, required: ["productId", "quantity"] },
  { name: "list_services", description: "List active services and their IDs before checking booking availability.", properties: {}, required: [] },
  { name: "check_available_slots", description: "Check real staff availability for a service on a date (YYYY-MM-DD) in an IANA timezone.", properties: { serviceId: str, date: str, timezone: str }, required: ["serviceId", "date", "timezone"] },
  { name: "book_appointment", description: "Prepare a booking confirmation using a slot returned by check_available_slots. A subsequent customer YES is required to save it.", properties: { serviceId: str, staffUserId: str, startsAt: str, timezone: str, customerName: str }, required: ["serviceId", "staffUserId", "startsAt", "timezone"] },
  { name: "search_knowledge", description: "Search the agent's approved tenant knowledge.", properties: { query: str }, required: ["query"] },
  { name: "handover_to_human", description: "Pause automatic replies and ask a team member to continue.", properties: {}, required: [] }
];

export function allowedAgentTools(agent: Agent): AiToolDefinition[] {
  return definitions.filter(definition => {
    const name = definition.name;
    if (name === "list_services") return agent.toolPermissions.some(permission => ["list_services", "check_available_slots", "book_appointment"].includes(permission));
    if (!agent.toolPermissions.includes(name)) return false;
    if (name === "create_draft_order") return agent.allowedActions.some(action => ["create_draft_order", "capture_lead", "confirm_after_customer_approval"].includes(action));
    if (name === "book_appointment") return agent.allowedActions.some(action => ["book_appointment", "book_after_confirmation"].includes(action));
    return true;
  }).map(({ name, description, properties, required }) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } } }));
}

export async function executeAgentTool(tenantId: string, agent: Agent, name: string, value: unknown, conversationId?: string): Promise<{ stop?: boolean; reply?: string; result?: unknown }> {
  if (!allowedAgentTools(agent).some(tool => tool.function.name === name)) throw forbidden("This agent cannot use that tool.");
  const input = z.record(z.unknown()).parse(value);
  if (name === "create_draft_order" || name === "book_appointment") {
    if (!conversationId) return { stop: true, reply: "Preview only: this action would ask the customer to confirm details. No order or booking was created." };
    const prepared = await new ConversationActionService().prepare(tenantId, conversationId,
      { ...input, kind: name === "create_draft_order" ? "order" : "booking" }, { type: "agent", id: agent.id });
    return { stop: true, reply: prepared.reply };
  }
  if (name === "handover_to_human") {
    if (conversationId) await prisma.conversation.updateMany({ where: { id: conversationId, tenantId, deletedAt: null }, data: { humanHandover: true, status: "PENDING" } });
    return { stop: true, reply: conversationId ? "A team member will continue this conversation." : "Preview only: this would hand the conversation to a team member." };
  }
  if (name === "search_products") {
    const query = z.string().trim().max(180).parse(input.query);
    const color = z.string().trim().min(1).max(60).optional().parse(input.color);
    const size = z.string().trim().min(1).max(40).optional().parse(input.size);
    return { result: await prisma.product.findMany({ where: { tenantId, deletedAt: null, status: { in: ["ACTIVE", "OUT_OF_STOCK"] }, isActive: true,
      OR: [{ name: { contains: query, mode: "insensitive" } }, { sku: { contains: query, mode: "insensitive" } }],
      ...(color ? { color: { equals: color, mode: "insensitive" as const } } : {}), ...(size ? { size: { equals: size, mode: "insensitive" as const } } : {})
    }, select: { id: true, name: true, sku: true, color: true, size: true, status: true, price: true, currency: true, stockQuantity: true }, take: 10 }) };
  }
  if (name === "check_product_availability") {
    const args = z.object({ productId: z.string().uuid(), quantity: z.coerce.number().int().min(1).max(999) }).parse(input);
    const product = await prisma.product.findFirst({ where: { id: args.productId, tenantId, deletedAt: null, status: { in: ["ACTIVE", "OUT_OF_STOCK"] }, isActive: true }, select: { id: true, name: true, color: true, size: true, status: true, stockQuantity: true, price: true, currency: true } });
    return { result: { product, available: Boolean(product && product.status === "ACTIVE" && product.stockQuantity >= args.quantity) } };
  }
  if (name === "list_services") return { result: await prisma.serviceOffering.findMany({ where: { tenantId, deletedAt: null, isActive: true }, select: { id: true, name: true, durationMinutes: true, price: true, currency: true }, take: 30 }) };
  if (name === "check_available_slots") return { result: await new AppointmentService().availability(tenantId, availabilityQuerySchema.parse(input)) };
  const query = z.string().trim().min(1).max(2000).parse(input.query);
  return { result: await new KnowledgeService().semanticSearch(tenantId, query, 5, agent.knowledgeDocumentIds) };
}
