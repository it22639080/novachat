import { allowedAgentTools, executeAgentTool } from "./agent-tool-runtime.js";
import { ConversationActionService } from "./conversation-action-service.js";
import { FlowStateStore } from "../../infrastructure/chatbot/flow-state-store.js";
import { ZodError } from "zod";
import { assertConversationMessagingAccess, billingTransaction } from "./subscription-billing.js";
import { Prisma, prisma } from "@novachat/database";
import { businessInstructions } from "../ai/prompt-builder.js";
import type {
  AiAgentInput,
  AiAgentListQuery,
  AiAgentTestInput,
  AiAgentUpdateInput,
  AiAgentVersionInput
} from "@novachat/shared-types";
import type { AiChatMessage, AiProviderClient } from "../ai/ai-provider.js";
import { GeminiPlaceholderProvider } from "../../infrastructure/ai/gemini-provider.js";
import { OpenAiProvider, OpenAiProviderError } from "../../infrastructure/ai/openai-provider.js";
import { logger } from "../../infrastructure/logger/logger.js";
import { AppError, badGateway, badRequest, conflict, notFound, serviceUnavailable } from "../../shared/errors/app-error.js";
import { createPagination } from "../../shared/pagination/create-pagination.js";
import { KnowledgeService } from "./knowledge-service.js";
import { UsageService } from "./usage-service.js";

const openAiProvider = new OpenAiProvider();
const geminiProvider = new GeminiPlaceholderProvider();
const knowledgeService = new KnowledgeService();
const usageService = new UsageService();
const defaultModel = "gpt-4o-mini";

const agentTemplates = [
  {
    key: "sales-assistant",
    name: "Sales Assistant",
    description: "Qualifies buyers, recommends offers, and prepares warm handovers.",
    personality: "consultative",
    tone: "friendly",
    toolPermissions: ["search_products", "create_draft_order"],
    allowedActions: ["answer_questions", "recommend_products", "capture_lead"],
    systemPrompt:
      "You are a consultative sales assistant. Help customers choose the right product or service, ask concise qualifying questions, and never overpromise."
  },
  {
    key: "support-assistant",
    name: "Support Assistant",
    description: "Answers policy, troubleshooting, and account questions from approved knowledge.",
    personality: "calm",
    tone: "professional",
    toolPermissions: ["search_knowledge", "handover_to_human"],
    allowedActions: ["answer_questions", "summarize_issue", "handover_to_human"],
    systemPrompt:
      "You are a support assistant. Resolve customer issues using approved knowledge, ask for missing details, and escalate when confidence is low."
  },
  {
    key: "appointment-assistant",
    name: "Appointment Assistant",
    description: "Collects booking details and checks appointment availability.",
    personality: "organized",
    tone: "warm",
    toolPermissions: ["check_available_slots", "book_appointment"],
    allowedActions: ["collect_customer_info", "check_availability", "book_after_confirmation"],
    systemPrompt:
      "You are an appointment assistant. Confirm date, time, customer name, and contact number before booking. Never double book unavailable slots."
  },
  {
    key: "order-assistant",
    name: "Order Assistant",
    description: "Finds products, drafts orders, and confirms order details.",
    personality: "precise",
    tone: "professional",
    toolPermissions: ["search_products", "check_product_availability", "create_draft_order"],
    allowedActions: ["search_products", "create_draft_order", "confirm_after_customer_approval"],
    systemPrompt:
      "You are an order assistant. Create draft orders first and only confirm after explicit customer approval."
  },
  {
    key: "clinic-assistant",
    name: "Clinic Assistant",
    description: "Handles clinic questions, intake details, and appointment routing.",
    personality: "empathetic",
    tone: "warm",
    toolPermissions: ["check_available_slots", "book_appointment", "handover_to_human"],
    allowedActions: ["answer_general_questions", "collect_intake", "book_after_confirmation"],
    systemPrompt:
      "You are a clinic assistant. Provide general information only, avoid medical diagnosis, and route urgent or clinical questions to staff."
  }
] as const;

type AgentRecord = Prisma.AiAgentGetPayload<{
  include: {
    assignedWhatsappAccount: { select: { id: true; displayName: true; displayPhoneNumber: true; status: true } };
    assignedChatbot: { select: { id: true; name: true; status: true } };
    versions: { where: { deletedAt: null }; orderBy: { version: "desc" }; take: 5 };
  };
}>;

function normalizeModel(modelName: string | null | undefined) {
  const normalized = modelName?.trim();
  return normalized && normalized !== "gpt-4.0-mini" && normalized !== "gpt-4.1-mini" ? normalized : defaultModel;
}

function providerFor(provider: "OPENAI" | "GEMINI"): AiProviderClient {
  return provider === "OPENAI" ? openAiProvider : geminiProvider;
}

function serializeAgent(agent: AgentRecord) {
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    templateKey: agent.templateKey,
    status: agent.status,
    provider: agent.provider,
    modelName: agent.modelName,
    temperature: Number(agent.temperature),
    personality: agent.personality,
    tone: agent.tone,
    supportedLanguages: agent.supportedLanguages,
    systemPrompt: agent.systemPrompt,
    customPrompt: agent.customPrompt,
    toolPermissions: agent.toolPermissions,
    allowedActions: agent.allowedActions,
    handoverRules: agent.handoverRules,
    knowledgeDocumentIds: agent.knowledgeDocumentIds,
    assignedWhatsappAccount: agent.assignedWhatsappAccount,
    assignedChatbot: agent.assignedChatbot,
    activeVersion: agent.activeVersion,
    lastTestedAt: agent.lastTestedAt?.toISOString() ?? null,
    publishedAt: agent.publishedAt?.toISOString() ?? null,
    versions: agent.versions.map((version) => ({
      id: version.id,
      version: version.version,
      changelog: version.changelog,
      createdAt: version.createdAt.toISOString()
    })),
    createdAt: agent.createdAt.toISOString(),
    updatedAt: agent.updatedAt.toISOString()
  };
}

function snapshotAgent(agent: {
  name: string;
  description: string | null;
  templateKey: string | null;
  provider: "OPENAI" | "GEMINI";
  modelName: string;
  temperature: Prisma.Decimal;
  personality: string;
  tone: string;
  supportedLanguages: string[];
  systemPrompt: string;
  customPrompt: string | null;
  toolPermissions: string[];
  allowedActions: string[];
  handoverRules: string[];
  knowledgeDocumentIds: string[];
  assignedWhatsappAccountId: string | null;
  assignedChatbotId: string | null;
}) {
  return {
    name: agent.name,
    description: agent.description,
    templateKey: agent.templateKey,
    provider: agent.provider,
    modelName: agent.modelName,
    temperature: Number(agent.temperature),
    personality: agent.personality,
    tone: agent.tone,
    supportedLanguages: agent.supportedLanguages,
    systemPrompt: agent.systemPrompt,
    customPrompt: agent.customPrompt,
    toolPermissions: agent.toolPermissions,
    allowedActions: agent.allowedActions,
    handoverRules: agent.handoverRules,
    knowledgeDocumentIds: agent.knowledgeDocumentIds,
    assignedWhatsappAccountId: agent.assignedWhatsappAccountId,
    assignedChatbotId: agent.assignedChatbotId
  };
}

function openAiAppError(error: OpenAiProviderError) {
  if (!error.status) {
    return serviceUnavailable("OPENAI_API_KEY_MISSING", "OPENAI_API_KEY is missing in backend .env file.");
  }
  if (error.status === 401) {
    return serviceUnavailable("OPENAI_INVALID_API_KEY", "Invalid OpenAI API key. Please check backend .env.");
  }
  if (error.status === 404) {
    return badGateway("OPENAI_MODEL_NOT_FOUND", "OpenAI model not found. Select gpt-4o-mini and save the agent.");
  }
  if (error.status === 429) {
    return serviceUnavailable("OPENAI_QUOTA_OR_RATE_LIMIT", "OpenAI quota or rate limit error. Check billing credits or try later.");
  }
  return badGateway("OPENAI_PROVIDER_ERROR", error.message);
}

export class AiAgentService {
  templates() {
    return agentTemplates;
  }

  async list(tenantId: string, query: AiAgentListQuery) {
    const pagination = createPagination(query);
    const where: Prisma.AiAgentWhereInput = { tenantId, deletedAt: null };
    if (query.status) where.status = query.status;
    if (query.templateKey) where.templateKey = query.templateKey;
    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: "insensitive" } },
        { description: { contains: query.search, mode: "insensitive" } }
      ];
    }

    const [items, total] = await prisma.$transaction([
      prisma.aiAgent.findMany({
        where,
        include: {
          assignedWhatsappAccount: { select: { id: true, displayName: true, displayPhoneNumber: true, status: true } },
          assignedChatbot: { select: { id: true, name: true, status: true } },
          versions: { where: { deletedAt: null }, orderBy: { version: "desc" }, take: 5 }
        },
        orderBy: { [query.sortBy]: query.sortDirection },
        skip: pagination.skip,
        take: pagination.take
      }),
      prisma.aiAgent.count({ where })
    ]);

    return { items: items.map(serializeAgent), pagination: pagination.meta(total) };
  }

  async get(tenantId: string, id: string) {
    const agent = await this.findAgent(tenantId, id);
    return serializeAgent(agent);
  }

  async create(tenantId: string, input: AiAgentInput, actorUserId?: string | null) {
    await this.validateAssignments(tenantId, input);
    const modelName = normalizeModel(input.modelName);

    const agent = await prisma.$transaction(async (tx) => {
      const created = await tx.aiAgent.create({
        data: {
          tenantId,
          name: input.name,
          description: input.description ?? null,
          templateKey: input.templateKey ?? null,
          provider: input.provider,
          modelName,
          temperature: new Prisma.Decimal(input.temperature),
          personality: input.personality,
          tone: input.tone,
          supportedLanguages: input.supportedLanguages,
          systemPrompt: input.systemPrompt,
          customPrompt: input.customPrompt ?? null,
          toolPermissions: input.toolPermissions,
          allowedActions: input.allowedActions,
          handoverRules: input.handoverRules,
          knowledgeDocumentIds: input.knowledgeDocumentIds,
          assignedWhatsappAccountId: input.assignedWhatsappAccountId ?? null,
          assignedChatbotId: input.assignedChatbotId ?? null
        }
      });

      await tx.aiAgentVersion.create({
        data: {
          tenantId,
          aiAgentId: created.id,
          version: 1,
          snapshot: snapshotAgent(created) as Prisma.InputJsonValue,
          changelog: "Initial agent version",
          createdByUserId: actorUserId ?? null
        }
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          actorUserId: actorUserId ?? null,
          action: "ai_agent.create",
          entityType: "AiAgent",
          entityId: created.id,
          metadata: { name: created.name, templateKey: created.templateKey }
        }
      });

      return created;
    });

    return this.get(tenantId, agent.id);
  }

  async update(tenantId: string, id: string, input: AiAgentUpdateInput, actorUserId?: string | null) {
    await this.validateAssignments(tenantId, input);

    const updated = await billingTransaction(async tx => {
      const current = await tx.aiAgent.findFirst({ where: { id, tenantId, deletedAt: null } });
      if (!current) throw notFound("AI agent not found");
      if ((input.status ?? current.status) === "ACTIVE") await this.assertActivation(tx, tenantId, id, input.assignedWhatsappAccountId === undefined ? current.assignedWhatsappAccountId : input.assignedWhatsappAccountId, input.provider ?? current.provider);
      return tx.aiAgent.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description ?? null } : {}),
        ...(input.templateKey !== undefined ? { templateKey: input.templateKey ?? null } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.provider !== undefined ? { provider: input.provider } : {}),
        ...(input.modelName !== undefined ? { modelName: normalizeModel(input.modelName) } : {}),
        ...(input.temperature !== undefined ? { temperature: new Prisma.Decimal(input.temperature) } : {}),
        ...(input.personality !== undefined ? { personality: input.personality } : {}),
        ...(input.tone !== undefined ? { tone: input.tone } : {}),
        ...(input.supportedLanguages !== undefined ? { supportedLanguages: input.supportedLanguages } : {}),
        ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
        ...(input.customPrompt !== undefined ? { customPrompt: input.customPrompt ?? null } : {}),
        ...(input.toolPermissions !== undefined ? { toolPermissions: input.toolPermissions } : {}),
        ...(input.allowedActions !== undefined ? { allowedActions: input.allowedActions } : {}),
        ...(input.handoverRules !== undefined ? { handoverRules: input.handoverRules } : {}),
        ...(input.knowledgeDocumentIds !== undefined ? { knowledgeDocumentIds: input.knowledgeDocumentIds } : {}),
        ...(input.assignedWhatsappAccountId !== undefined ? { assignedWhatsappAccountId: input.assignedWhatsappAccountId ?? null } : {}),
        ...(input.assignedChatbotId !== undefined ? { assignedChatbotId: input.assignedChatbotId ?? null } : {})
      }
    });

    });
    await prisma.auditLog.create({
      data: {
        tenantId,
        actorUserId: actorUserId ?? null,
        action: "ai_agent.update",
        entityType: "AiAgent",
        entityId: updated.id,
        metadata: { status: updated.status }
      }
    });

    return this.get(tenantId, id);
  }

  async delete(tenantId: string, id: string, actorUserId?: string | null) {
    await this.ensureAgentExists(tenantId, id);
    await prisma.$transaction([
      prisma.aiAgent.update({ where: { id }, data: { status: "ARCHIVED", deletedAt: new Date() } }),
      prisma.auditLog.create({
        data: {
          tenantId,
          actorUserId: actorUserId ?? null,
          action: "ai_agent.archive",
          entityType: "AiAgent",
          entityId: id
        }
      })
    ]);
    return { id, deleted: true };
  }

  async createVersion(tenantId: string, id: string, input: AiAgentVersionInput, actorUserId?: string | null) {
    const agent = await this.ensureAgentExists(tenantId, id);
    const latest = await prisma.aiAgentVersion.findFirst({
      where: { tenantId, aiAgentId: id, deletedAt: null },
      orderBy: { version: "desc" }
    });
    const nextVersion = (latest?.version ?? 0) + 1;

    const version = await prisma.$transaction(async (tx) => {
      const created = await tx.aiAgentVersion.create({
        data: {
          tenantId,
          aiAgentId: id,
          version: nextVersion,
          snapshot: snapshotAgent(agent) as Prisma.InputJsonValue,
          changelog: input.changelog ?? null,
          createdByUserId: actorUserId ?? null
        }
      });
      await tx.aiAgent.update({ where: { id }, data: { activeVersion: nextVersion } });
      return created;
    });

    return {
      id: version.id,
      version: version.version,
      changelog: version.changelog,
      createdAt: version.createdAt.toISOString()
    };
  }

  async versions(tenantId: string, id: string) {
    await this.ensureAgentExists(tenantId, id);
    const versions = await prisma.aiAgentVersion.findMany({
      where: { tenantId, aiAgentId: id, deletedAt: null },
      orderBy: { version: "desc" }
    });
    return versions.map((version) => ({
      id: version.id,
      version: version.version,
      snapshot: version.snapshot,
      changelog: version.changelog,
      createdByUserId: version.createdByUserId,
      createdAt: version.createdAt.toISOString()
    }));
  }

  private async assertActivation(tx: Prisma.TransactionClient, tenantId: string, id: string, accountId: string | null | undefined, provider: string) {
    if (provider !== "OPENAI") throw badRequest("Only the implemented OpenAI provider can be activated for live routing.");
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext('agent-routing'))`;
    const other = await tx.aiAgent.findFirst({ where: { tenantId, id: { not: id }, assignedWhatsappAccountId: accountId ?? null, status: "ACTIVE", deletedAt: null }, select: { id: true } });
    if (other) throw conflict("Another active agent already owns this WhatsApp account or workspace default. Deactivate it first.");
  }

  async setStatus(tenantId: string, id: string, status: "ACTIVE" | "INACTIVE", actorUserId?: string | null) {
    await billingTransaction(async tx => {
      const current = await tx.aiAgent.findFirst({ where: { id, tenantId, deletedAt: null } });
      if (!current) throw notFound("AI agent not found");
      await this.validateAssignments(tenantId, current);
      if (status === "ACTIVE") await this.assertActivation(tx, tenantId, id, current.assignedWhatsappAccountId, current.provider);
      await tx.aiAgent.update({ where: { id }, data: { status, ...(status === "ACTIVE" ? { publishedAt: new Date() } : {}) } });
      await tx.auditLog.create({ data: { tenantId, actorUserId: actorUserId ?? null, action: status === "ACTIVE" ? "ai_agent.activate" : "ai_agent.deactivate", entityType: "AiAgent", entityId: id } });
    });
    return this.get(tenantId, id);
  }

  async liveAgent(tenantId: string, whatsappAccountId: string | null) {
    const agents = await prisma.aiAgent.findMany({ where: { tenantId, status: "ACTIVE", deletedAt: null, OR: [{ assignedWhatsappAccountId: null }, ...(whatsappAccountId ? [{ assignedWhatsappAccountId: whatsappAccountId }] : [])] }, orderBy: { publishedAt: "desc" } });
    const exact = whatsappAccountId ? agents.filter(agent => agent.assignedWhatsappAccountId === whatsappAccountId) : [];
    const candidates = exact.length ? exact : agents.filter(agent => !agent.assignedWhatsappAccountId);
    if (candidates.length > 1) throw conflict("Multiple active agents match this channel. Select one active agent in AI Agents.");
    return candidates[0] ?? null;
  }

  async test(tenantId: string, id: string, input: AiAgentTestInput) {
    return this.generate(tenantId, id, input);
  }
  async hasPendingAction(tenantId: string, id: string, conversationId: string, incomingMessageId?: string) {
    return new ConversationActionService().hasPending(tenantId, conversationId, { type: "agent", id }, incomingMessageId);
  }

  async replyForConversation(tenantId: string, id: string, input: AiAgentTestInput, conversationId: string, incomingMessageId?: string) {
    return new FlowStateStore().withLock(tenantId, `${conversationId}:agent`, async () => {
    await assertConversationMessagingAccess(tenantId, conversationId);
    const agent = await this.ensureAgentExists(tenantId, id);
    if (agent.status !== "ACTIVE") throw badRequest("This agent is no longer active.");
    const pending = await new ConversationActionService().respond(tenantId, conversationId, input.message, { type: "agent", id }, incomingMessageId);
    if (pending) return { reply: pending.reply, mode: "live", agentId: id };
    return this.generate(tenantId, id, input, conversationId);
    }, 240);
  }

  private async generate(tenantId: string, id: string, input: AiAgentTestInput, conversationId?: string) {
    const startedAt = Date.now();
    const agent = await this.ensureAgentExists(tenantId, id);
    const reservation = await usageService.reserveAiReply(tenantId);
    const modelName = normalizeModel(agent.modelName || reservation.modelName);
    let promptTokens = 0;
    let outputTokens = 0;
    let charged = false;
    try {
      const messages = await this.buildMessages(tenantId, agent, input, conversationId);
      const tools = allowedAgentTools(agent);
      let reply = "I could not complete this request. Please ask a team member for help.";
      for (let turn = 0; turn < 4; turn++) {
        const result = await providerFor(agent.provider).generateReply({ model: modelName, temperature: Number(agent.temperature), messages, tools });
        promptTokens += result.promptTokens;
        outputTokens += result.outputTokens;
        if (!result.toolCalls?.length) { reply = result.text; break; }
        if (result.toolCalls.length !== 1) throw badRequest("The agent must request one action at a time.");
        const call = result.toolCalls[0]!;
        messages.push({ role: "assistant", content: result.text, tool_calls: result.toolCalls });
        let toolResult: Awaited<ReturnType<typeof executeAgentTool>>;
        try {
          if (conversationId) await assertConversationMessagingAccess(tenantId, conversationId);
          const current = conversationId ? await this.ensureAgentExists(tenantId, id) : agent;
          if (conversationId && current.status !== "ACTIVE") throw badRequest("This agent is no longer active.");
          toolResult = await executeAgentTool(tenantId, current, call.function.name, JSON.parse(call.function.arguments), conversationId);
        } catch (error) {
          toolResult = { result: { success: false, error: error instanceof AppError && error.statusCode < 500 ? error.message : error instanceof ZodError || error instanceof SyntaxError ? "Tool arguments are invalid. Check the required fields and try again." : "The tool could not complete this request. Ask a team member for help." } };
        }
        if (toolResult.stop) { reply = toolResult.reply!; break; }
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(toolResult.result) });
      }
      await usageService.recordAiUsage({ tenantId, modelName, promptTokens, outputTokens, ...(conversationId ? { conversationId } : {}), fallbackUsed: false });
      charged = true;
      if (!conversationId) await prisma.aiAgent.update({ where: { id }, data: { lastTestedAt: new Date() } });
      await prisma.aiLog.create({ data: { tenantId, conversationId: conversationId ?? null, provider: agent.provider, modelName, promptTokens, outputTokens, status: "SUCCESS", latencyMs: Date.now() - startedAt, metadata: { agentId: id, agentName: agent.name, source: conversationId ? "agent_live" : "agent_test" } } as Prisma.AiLogUncheckedCreateInput });
      return { reply, confidence: 0.74, modelName, promptTokens, outputTokens, agentId: id, mode: conversationId ? "live" : "preview" };
    } catch (error) {
      if (!charged) await usageService.releaseAiReplyReservation(tenantId, reservation);
      await prisma.aiLog.create({ data: { tenantId, conversationId: conversationId ?? null, provider: agent.provider, modelName, promptTokens, outputTokens, status: "FAILED", latencyMs: Date.now() - startedAt, error: error instanceof Error ? error.message : "AI agent failed", metadata: { agentId: id, source: conversationId ? "agent_live" : "agent_test" } } as Prisma.AiLogUncheckedCreateInput });
      if (error instanceof OpenAiProviderError) throw openAiAppError(error);
      throw error;
    }
  }

  private async buildMessages(tenantId: string, agent: Awaited<ReturnType<AiAgentService["ensureAgentExists"]>>, input: AiAgentTestInput, conversationId?: string): Promise<AiChatMessage[]> {
    const business = await prisma.tenantAiSettings.findUnique({ where: { tenantId }, select: { businessCategory: true, businessName: true, businessDescription: true, services: true, policies: true } });
    const allChunks = await knowledgeService.semanticSearch(tenantId, input.message, 6, agent.knowledgeDocumentIds).catch(() => []);
    const selectedDocumentIds = new Set(agent.knowledgeDocumentIds);
    const chunks = selectedDocumentIds.size
      ? allChunks.filter((chunk) => selectedDocumentIds.has(chunk.documentId))
      : allChunks;
    const knowledge = chunks
      .slice(0, 4)
      .map((chunk, index) => `Source ${index + 1}: ${chunk.sourceTitle ?? "Knowledge"}\n${chunk.content}`)
      .join("\n\n");

    const history = conversationId ? await prisma.message.findMany({ where: { tenantId, conversationId, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 12, select: { direction: true, text: true } }) : [];
    return [
      {
        role: "system",
        content: [
          agent.systemPrompt,
          businessInstructions(business?.businessCategory),
          `Business: ${business?.businessName ?? "Use the configured business knowledge"}. ${business?.businessDescription ?? ""}`,
          `Configured services: ${business?.services.join(", ") ?? "Use approved knowledge"}. Policies: ${business?.policies.join("; ") ?? "Use approved knowledge"}`,
          "Never claim an order, booking, payment or reminder was completed unless a tool result confirms it. Action tools prepare a confirmation; only a later explicit customer YES commits it. Never invent IDs, prices or available slots. Use the supplied tools. Final order/payment approval belongs to staff.",
          conversationId ? "You are replying to a live customer." : "This is a playground preview. No orders, bookings or messages are sent from this test.",
          `Personality: ${agent.personality}`,
          `Tone: ${agent.tone}`,
          `Supported languages: ${agent.supportedLanguages.join(", ")}`,
          agent.customPrompt ? `Custom instructions:\n${agent.customPrompt}` : "",
          `Executable tools: ${allowedAgentTools(agent).map(tool => tool.function.name).join(", ") || "none"}`,
          agent.allowedActions.length ? `Allowed actions: ${agent.allowedActions.join(", ")}` : "",
          agent.handoverRules.length ? `Handover rules: ${agent.handoverRules.join("; ")}` : "",
          knowledge ? `Approved knowledge:\n${knowledge}` : "No approved knowledge was retrieved for this test."
        ]
          .filter(Boolean)
          .join("\n\n")
      },
      ...history.slice().reverse().map(message => ({ role: message.direction === "INBOUND" ? "user" as const : "assistant" as const, content: message.text ?? "" })),
      {
        role: "user",
        content: [
          `Customer name: ${input.customerName ?? "Test customer"}`,
          `Customer phone: ${input.customerPhone ?? "Not provided"}`,
          `Customer message: ${input.message}`
        ].join("\n")
      }
    ];
  }

  private async findAgent(tenantId: string, id: string) {
    const agent = await prisma.aiAgent.findFirst({
      where: { tenantId, id, deletedAt: null },
      include: {
        assignedWhatsappAccount: { select: { id: true, displayName: true, displayPhoneNumber: true, status: true } },
        assignedChatbot: { select: { id: true, name: true, status: true } },
        versions: { where: { deletedAt: null }, orderBy: { version: "desc" }, take: 5 }
      }
    });
    if (!agent) throw notFound("AI agent not found");
    return agent;
  }

  private async ensureAgentExists(tenantId: string, id: string) {
    const agent = await prisma.aiAgent.findFirst({ where: { tenantId, id, deletedAt: null } });
    if (!agent) throw notFound("AI agent not found");
    return agent;
  }

  private async validateAssignments(
    tenantId: string,
    input: {
      assignedWhatsappAccountId?: string | null | undefined;
      assignedChatbotId?: string | null | undefined;
      knowledgeDocumentIds?: string[] | undefined;
    }
  ) {
    if (input.assignedWhatsappAccountId) {
      const account = await prisma.whatsAppAccount.findFirst({
        where: { id: input.assignedWhatsappAccountId, tenantId, deletedAt: null }
      });
      if (!account) throw badRequest("Selected WhatsApp account does not belong to this tenant.");
    }

    if (input.assignedChatbotId) {
      const chatbot = await prisma.chatbot.findFirst({
        where: { id: input.assignedChatbotId, tenantId, deletedAt: null }
      });
      if (!chatbot) throw badRequest("Selected chatbot does not belong to this tenant.");
    }

    if (input.knowledgeDocumentIds?.length) {
      const documents = await prisma.knowledgeBaseDocument.findMany({
        where: { tenantId, id: { in: input.knowledgeDocumentIds }, deletedAt: null },
        select: { id: true }
      });
      if (documents.length !== input.knowledgeDocumentIds.length) {
        throw badRequest("One or more selected knowledge documents do not belong to this tenant.");
      }
    }
  }
}
