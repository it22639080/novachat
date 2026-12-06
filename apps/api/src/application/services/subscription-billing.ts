import { Prisma, prisma } from "@novachat/database";
import { planLimitsSchema } from "@novachat/shared-types";
import { AppError, paymentRequired } from "../../shared/errors/app-error.js";

// PAST_DUE checkout records carry the requested plan, never an entitlement.
// A pending upgrade must not replace an existing paid plan or trial.
export function effectiveSubscriptionWhere(tenantId: string): Prisma.SubscriptionWhereInput {
  return { tenantId, deletedAt: null, status: { not: "PAST_DUE" } };
}

// An older checkout may be approved after a newer checkout was requested.
// Select by activation time so a superseded request cannot hide the paid plan.
export const effectiveSubscriptionOrder: Prisma.SubscriptionOrderByWithRelationInput[] = [
  { startAt: { sort: "desc", nulls: "last" } },
  { createdAt: "desc" }
];

export function hasSubscriptionAccess(subscription: { status: string; endAt: Date | null; currentPeriodEnd: Date } | null) {
  return Boolean(subscription && ["ACTIVE", "TRIAL", "TRIALING"].includes(subscription.status) &&
    (subscription.endAt ?? subscription.currentPeriodEnd).getTime() > Date.now());
}

export async function assertSubscriptionAccess(tenantId: string, tx: Prisma.TransactionClient = prisma) {
  const tenant = await tx.tenant.findFirst({ where: { id: tenantId, deletedAt: null }, select: { status: true } });
  if (!tenant || !["ACTIVE", "APPROVED"].includes(tenant.status)) {
    throw new AppError({ statusCode: 403, code: "TENANT_INACTIVE", message: "Messaging and automation are disabled for this workspace." });
  }
  const subscription = await tx.subscription.findFirst({
    where: effectiveSubscriptionWhere(tenantId),
    select: { status: true, endAt: true, currentPeriodEnd: true },
    orderBy: effectiveSubscriptionOrder
  });
  if (!hasSubscriptionAccess(subscription)) {
    throw paymentRequired("SUBSCRIPTION_INACTIVE", "An active subscription or trial is required. Contact support for renewal after paying by bank transfer.");
  }
}

export function isMessagingAccessBlocked(error: unknown): error is AppError {
  return error instanceof AppError && ["SUBSCRIPTION_INACTIVE", "TENANT_INACTIVE", "CUSTOMER_INACTIVE"].includes(error.code);
}

export async function assertConversationMessagingAccess(tenantId: string, conversationId: string) {
  await assertSubscriptionAccess(tenantId);
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, tenantId, deletedAt: null },
    select: { customer: { select: { status: true, deletedAt: true } } }
  });
  if (!conversation || conversation.customer.deletedAt || conversation.customer.status !== "ACTIVE") {
    throw new AppError({ statusCode: 403, code: "CUSTOMER_INACTIVE", message: "Messaging is disabled for this customer." });
  }
}

export function nextBillingMonth(start: Date) {
  const end = new Date(start);
  const day = end.getUTCDate();
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(day, lastDay));
  return end;
}

// Admin-created plans and older registrations use legacy limit names.
// Normalize those records without rewriting saved plan settings.
export function resolvePlanLimits(value: Prisma.JsonValue, featureFlags: Prisma.JsonValue = null) {
  const saved = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const flags = saved.features ?? featureFlags;
  const features = flags && typeof flags === "object" && !Array.isArray(flags) ? flags : {};
  return planLimitsSchema.parse({
    whatsappAccounts: saved.whatsappAccounts ?? 1,
    teamMembers: saved.teamMembers ?? saved.seats ?? 3,
    aiMonthlyReplies: saved.aiMonthlyReplies ?? saved.aiResponses ?? 1000,
    monthlyConversations: saved.monthlyConversations ?? saved.monthlyMessages ?? 1000,
    monthlyMessages: saved.monthlyMessages ?? Number(saved.monthlyConversations ?? 1000) + Number(saved.monthlyCampaignSends ?? 1000),
    monthlyCampaignSends: saved.monthlyCampaignSends ?? saved.monthlyMessages ?? 1000,
    knowledgeBaseStorageMb: saved.knowledgeBaseStorageMb ?? (saved.knowledgeBaseStorageLimitBytes !== undefined
      ? Math.ceil(Number(saved.knowledgeBaseStorageLimitBytes) / (1024 * 1024)) : 250),
    chatbots: saved.chatbots ?? 2,
    advancedAnalytics: saved.advancedAnalytics ?? features.advancedAnalytics ?? false,
    integrations: saved.integrations ?? features.integrations ?? false,
    dailyAiCostLimit: saved.dailyAiCostLimit ?? 2,
    monthlyAiCostLimit: saved.monthlyAiCostLimit ?? 30
  });
}

// Keep the legacy Plan columns synchronized with the canonical billing limits.
export function planColumnsFromLimits(value: Prisma.JsonValue) {
  const limits = resolvePlanLimits(value);
  return {
    aiReplyLimit: limits.aiMonthlyReplies,
    whatsappMessageLimit: limits.monthlyMessages!,
    agentLimit: limits.teamMembers,
    whatsappAccountLimit: limits.whatsappAccounts,
    knowledgeBaseStorageLimitBytes: BigInt(limits.knowledgeBaseStorageMb) * 1024n * 1024n
  };
}

export async function billingTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (attempt >= 2 || !(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2034") throw error;
    }
  }
}

export async function syncSubscriptionUsage(
  tx: Prisma.TransactionClient,
  tenantId: string,
  plan: { name: string; limits: Prisma.JsonValue },
  status: "ACTIVE" | "TRIALING",
  start: Date,
  end: Date
) {
  const limits = resolvePlanLimits(plan.limits);
  const saved = plan.limits && typeof plan.limits === "object" && !Array.isArray(plan.limits) ? plan.limits : {};
  const data = {
    planName: plan.name,
    billingStatus: status,
    aiMonthlyReplyLimit: limits.aiMonthlyReplies,
    whatsappMonthlyMessageLimit: saved.monthlyMessages !== undefined
      ? Number(saved.monthlyMessages) : limits.monthlyCampaignSends + limits.monthlyConversations,
    // Legacy admin plans do not set cost caps: preserve the tenant's existing caps.
    ...(saved.dailyAiCostLimit !== undefined ? { dailyAiCostLimit: new Prisma.Decimal(limits.dailyAiCostLimit) } : {}),
    ...(saved.monthlyAiCostLimit !== undefined ? { monthlyAiCostLimit: new Prisma.Decimal(limits.monthlyAiCostLimit) } : {}),
    billingCycleStart: start,
    billingCycleEnd: end
  };
  await tx.tenantUsageLimit.upsert({ where: { tenantId }, update: data, create: { tenantId, ...data } });
  // Preserve consumption and credits; reservation policies recheck the new limits.
  await tx.tenantUsageCounter.upsert({
    where: { tenantId },
    update: { aiDisabledDueToLimit: false, whatsappDisabledDueToLimit: false },
    create: { tenantId }
  });
  await tx.tenantCreditBalance.upsert({ where: { tenantId }, update: {}, create: { tenantId } });
}
