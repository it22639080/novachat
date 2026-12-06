import { Prisma, prisma } from "@novachat/database";
import type {
  BillingCancelInput,
  BillingInvoicesQuery,
  BillingPaymentProofInput,
  BillingPaymentsQuery,
  BillingSubscribeInput,
  BillingUpgradeInput,
  BillingWebhookInput,
  PlanInput,
  PlanLimits,
  PlanUpdateInput
} from "@novachat/shared-types";
import { badRequest, forbidden, notFound, paymentRequired, serviceUnavailable } from "../../shared/errors/app-error.js";
import { createPagination } from "../../shared/pagination/create-pagination.js";
import { UsageService } from "./usage-service.js";

import { effectiveSubscriptionOrder, effectiveSubscriptionWhere, hasSubscriptionAccess, resolvePlanLimits, planColumnsFromLimits } from "./subscription-billing.js";

const usageService = new UsageService();

type BillingPlanCode = "starter" | "business" | "professional" | "enterprise";

const defaultPlanCatalog: Record<BillingPlanCode, PlanInput> = {
  starter: {
    code: "starter",
    name: "Starter",
    description: "For small teams starting WhatsApp support automation.",
    priceMonthly: 19,
    currency: "USD",
    isActive: true,
    limits: {
      whatsappAccounts: 1,
      teamMembers: 3,
      aiMonthlyReplies: 1000,
      monthlyConversations: 1000,
      monthlyCampaignSends: 1000,
      knowledgeBaseStorageMb: 250,
      chatbots: 2,
      advancedAnalytics: false,
      integrations: false,
      dailyAiCostLimit: 2,
      monthlyAiCostLimit: 30
    }
  },
  business: {
    code: "business",
    name: "Business",
    description: "For growing businesses with CRM, campaigns, and AI automation.",
    priceMonthly: 59,
    currency: "USD",
    isActive: true,
    limits: {
      whatsappAccounts: 3,
      teamMembers: 10,
      aiMonthlyReplies: 10000,
      monthlyConversations: 10000,
      monthlyCampaignSends: 20000,
      knowledgeBaseStorageMb: 2000,
      chatbots: 10,
      advancedAnalytics: true,
      integrations: false,
      dailyAiCostLimit: 10,
      monthlyAiCostLimit: 150
    }
  },
  professional: {
    code: "professional",
    name: "Professional",
    description: "For multi-team operators that need advanced analytics and integrations.",
    priceMonthly: 149,
    currency: "USD",
    isActive: true,
    limits: {
      whatsappAccounts: 10,
      teamMembers: 50,
      aiMonthlyReplies: 50000,
      monthlyConversations: 50000,
      monthlyCampaignSends: 100000,
      knowledgeBaseStorageMb: 10000,
      chatbots: 50,
      advancedAnalytics: true,
      integrations: true,
      dailyAiCostLimit: 35,
      monthlyAiCostLimit: 600
    }
  },
  enterprise: {
    code: "enterprise",
    name: "Enterprise",
    description: "Custom limits for high-volume businesses and agencies.",
    priceMonthly: 499,
    currency: "USD",
    isActive: true,
    limits: {
      whatsappAccounts: 100,
      teamMembers: 1000,
      aiMonthlyReplies: 500000,
      monthlyConversations: 500000,
      monthlyCampaignSends: 1000000,
      knowledgeBaseStorageMb: 100000,
      chatbots: 500,
      advancedAnalytics: true,
      integrations: true,
      dailyAiCostLimit: 250,
      monthlyAiCostLimit: 5000
    }
  }
};

function decimalToNumber(value: Prisma.Decimal | number | string | null | undefined) {
  if (value === null || value === undefined) return 0;
  return Number(value);
}

function parseLimits(value: Prisma.JsonValue, features: Prisma.JsonValue = null): PlanLimits {
  return resolvePlanLimits(value, features);
}

function serializePlan(plan: PlanRecord) {
  return {
    id: plan.id,
    code: plan.code,
    name: plan.name,
    description: plan.description,
    priceMonthly: decimalToNumber(plan.priceMonthly),
    currency: plan.currency,
    limits: parseLimits(plan.limits, plan.featuresJson),
    isActive: plan.isActive,
    createdAt: plan.createdAt.toISOString(),
    updatedAt: plan.updatedAt.toISOString()
  };
}

function serializeSubscription(subscription: SubscriptionRecord | null) {
  if (!subscription) return null;
  return {
    id: subscription.id,
    tenantId: subscription.tenantId,
    status: subscription.status,
    currentPeriodStart: subscription.currentPeriodStart.toISOString(),
    currentPeriodEnd: subscription.currentPeriodEnd.toISOString(),
    endAt: subscription.endAt?.toISOString() ?? null,
    trialEndsAt: subscription.trialEndsAt?.toISOString() ?? null,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    externalSubscription: subscription.externalSubscription,
    plan: serializePlan(subscription.plan),
    createdAt: subscription.createdAt.toISOString(),
    updatedAt: subscription.updatedAt.toISOString()
  };
}

function serializeInvoice(invoice: InvoiceRecord) {
  return {
    id: invoice.id,
    subscriptionId: invoice.subscriptionId,
    number: invoice.number,
    status: invoice.status,
    subtotal: decimalToNumber(invoice.subtotal),
    tax: decimalToNumber(invoice.tax),
    total: decimalToNumber(invoice.total),
    currency: invoice.currency,
    dueAt: invoice.dueAt?.toISOString() ?? null,
    paidAt: invoice.paidAt?.toISOString() ?? null,
    payments: invoice.payments.map((payment) => ({
      id: payment.id,
      amount: decimalToNumber(payment.amount),
      currency: payment.currency,
      status: payment.status,
      provider: payment.provider,
      externalId: payment.externalId,
      createdAt: payment.createdAt.toISOString()
    })),
    createdAt: invoice.createdAt.toISOString(),
    updatedAt: invoice.updatedAt.toISOString()
  };
}

function serializePayment(payment: PaymentRecord) {
  return {
    id: payment.id,
    invoiceId: payment.invoiceId,
    subscriptionId: payment.subscriptionId,
    amount: decimalToNumber(payment.amount),
    currency: payment.currency,
    status: payment.status,
    provider: payment.provider,
    method: payment.method,
    transactionReference: payment.transactionReference,
    reviewedBy: payment.reviewedBy,
    reviewedAt: payment.reviewedAt?.toISOString() ?? null,
    notes: payment.notes,
    proofs: payment.paymentProofs.map((proof) => ({
      id: proof.id,
      invoiceId: proof.invoiceId,
      storageUrl: proof.storageUrl,
      fileName: proof.fileName,
      mimeType: proof.mimeType,
      fileSize: proof.fileSize,
      status: proof.status,
      reviewedBy: proof.reviewedBy,
      reviewedAt: proof.reviewedAt?.toISOString() ?? null,
      rejectionReason: proof.rejectionReason,
      notes: proof.notes,
      createdAt: proof.createdAt.toISOString(),
      updatedAt: proof.updatedAt.toISOString()
    })),
    createdAt: payment.createdAt.toISOString(),
    updatedAt: payment.updatedAt.toISOString()
  };
}

type PlanRecord = Prisma.PlanGetPayload<Record<string, never>>;
type SubscriptionRecord = Prisma.SubscriptionGetPayload<{ include: { plan: true } }>;
type InvoiceRecord = Prisma.InvoiceGetPayload<{ include: { payments: true } }>;
type PaymentRecord = Prisma.PaymentGetPayload<{ include: { paymentProofs: true } }>;

export class BillingService {
  async ensureDefaultPlans(tx: Prisma.TransactionClient = prisma) {
    const plans = [];
    for (const plan of Object.values(defaultPlanCatalog)) {
      plans.push(
        await tx.plan.upsert({
          where: { code: plan.code },
          update: {},
          create: {
            code: plan.code,
            name: plan.name,
            description: plan.description ?? null,
            priceMonthly: new Prisma.Decimal(plan.priceMonthly),
            monthlyPrice: new Prisma.Decimal(plan.priceMonthly),
            yearlyPrice: new Prisma.Decimal(plan.priceMonthly * 10),
            ...planColumnsFromLimits(plan.limits as Prisma.JsonObject),
            currency: plan.currency,
            limits: plan.limits as Prisma.InputJsonValue,
            isActive: plan.isActive
          }
        })
      );
    }
    return plans;
  }

  async plans() {
    await this.ensureDefaultPlans();
    const plans = await prisma.plan.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: { priceMonthly: "asc" }
    });
    return plans.map(serializePlan);
  }

  async createPlan(input: PlanInput) {
    const plan = await prisma.plan.upsert({
      where: { code: input.code },
      update: {
        name: input.name,
        description: input.description ?? null,
        priceMonthly: new Prisma.Decimal(input.priceMonthly),
        monthlyPrice: new Prisma.Decimal(input.priceMonthly),
        ...planColumnsFromLimits(input.limits as Prisma.JsonObject),
        currency: input.currency,
        limits: resolvePlanLimits(input.limits as Prisma.JsonObject) as Prisma.InputJsonValue,
        isActive: input.isActive,
        deletedAt: null
      },
      create: {
        code: input.code,
        yearlyPrice: new Prisma.Decimal(input.priceMonthly * 10),
        name: input.name,
        description: input.description ?? null,
        priceMonthly: new Prisma.Decimal(input.priceMonthly),
        monthlyPrice: new Prisma.Decimal(input.priceMonthly),
        ...planColumnsFromLimits(input.limits as Prisma.JsonObject),
        currency: input.currency,
        limits: resolvePlanLimits(input.limits as Prisma.JsonObject) as Prisma.InputJsonValue,
        isActive: input.isActive
      }
    });
    return serializePlan(plan);
  }

  async updatePlan(code: string, input: PlanUpdateInput) {
    const existing = await prisma.plan.findFirst({ where: { code, deletedAt: null } });
    if (!existing) throw notFound("Plan not found");
    const plan = await prisma.plan.update({
      where: { id: existing.id },
      data: {
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description ?? null } : {}),
        ...(input.priceMonthly !== undefined ? { priceMonthly: new Prisma.Decimal(input.priceMonthly), monthlyPrice: new Prisma.Decimal(input.priceMonthly) } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.limits !== undefined ? { ...planColumnsFromLimits(input.limits as Prisma.JsonObject), limits: { ...(existing.limits as Prisma.JsonObject), ...resolvePlanLimits(input.limits as Prisma.JsonObject) } as Prisma.InputJsonValue, featuresJson: { ...(existing.featuresJson as Prisma.JsonObject ?? {}), advancedAnalytics: input.limits.advancedAnalytics, integrations: input.limits.integrations } } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive, archivedAt: input.isActive ? null : new Date() } : {})
      }
    });
    return serializePlan(plan);
  }

  async subscription(tenantId: string) {
    await this.ensureDefaultPlans();
    const subscription = await this.currentSubscription(tenantId);
    return serializeSubscription(subscription);
  }

  async subscribe(_tenantId: string, _input: BillingSubscribeInput) {
    throw forbidden("Pay by bank transfer and contact support. Only a platform administrator can activate or renew your subscription.");
  }

  async upgrade(_tenantId: string, _input: BillingUpgradeInput) {
    throw forbidden("Contact support to change your plan after paying by bank transfer. Only a platform administrator can renew subscriptions.");
  }

  async cancel(tenantId: string, input: BillingCancelInput) {
    const subscription = await this.currentSubscription(tenantId);
    if (!subscription) throw notFound("Subscription not found");
    const cancelAtPeriodEnd = input.cancelAtPeriodEnd && hasSubscriptionAccess(subscription);

    const updated = await prisma.$transaction(async (tx) => {
      const data = cancelAtPeriodEnd
        ? { cancelAtPeriodEnd: true }
        : { status: "CANCELED" as const, cancelAtPeriodEnd: false, cancelledAt: new Date() };
      const canceled = await tx.subscription.update({
        where: { id: subscription.id },
        data,
        include: { plan: true }
      });
      await tx.tenantUsageLimit.updateMany({
        where: { tenantId },
        data: { billingStatus: cancelAtPeriodEnd ? subscription.status === "ACTIVE" ? "ACTIVE" : "TRIALING" : "CANCELED" }
      });
      if (subscription.status === "PAST_DUE") {
        await tx.invoice.updateMany({
          where: { tenantId, subscriptionId: subscription.id, status: "OPEN", deletedAt: null },
          data: { status: "VOID" }
        });
        await tx.payment.updateMany({
          where: { tenantId, subscriptionId: subscription.id, status: "PENDING", deletedAt: null },
          data: { status: "CANCELED" }
        });
      }
      return canceled;
    });

    return {
      subscription: serializeSubscription(updated),
      message: cancelAtPeriodEnd ? "Subscription will cancel at period end." : "Subscription canceled immediately.",
      reason: input.reason ?? null
    };
  }

  async invoices(tenantId: string, query: BillingInvoicesQuery) {
    const pagination = createPagination(query);
    const where: Prisma.InvoiceWhereInput = {
      tenantId,
      deletedAt: null,
      ...(query.status ? { status: query.status } : {})
    };
    const [total, items] = await prisma.$transaction([
      prisma.invoice.count({ where }),
      prisma.invoice.findMany({
        where,
        include: { payments: { where: { deletedAt: null }, orderBy: { createdAt: "desc" } } },
        orderBy: { [query.sortBy]: query.sortDirection },
        skip: pagination.skip,
        take: pagination.take
      })
    ]);
    return { items: items.map(serializeInvoice), pagination: pagination.meta(total) };
  }

  async payments(tenantId: string, query: BillingPaymentsQuery) {
    const pagination = createPagination(query);
    const where: Prisma.PaymentWhereInput = {
      tenantId,
      deletedAt: null,
      ...(query.status ? { status: query.status } : {})
    };
    const [total, items] = await prisma.$transaction([
      prisma.payment.count({ where }),
      prisma.payment.findMany({
        where,
        include: { paymentProofs: { where: { deletedAt: null }, orderBy: { createdAt: "desc" } } },
        orderBy: { [query.sortBy]: query.sortDirection },
        skip: pagination.skip,
        take: pagination.take
      })
    ]);
    return { items: items.map(serializePayment), pagination: pagination.meta(total) };
  }

  async createPaymentProof(tenantId: string, userId: string, input: BillingPaymentProofInput) {
    const result = await prisma.$transaction(async (tx) => {
      const invoice = await tx.invoice.findFirst({
        where: { id: input.invoiceId, tenantId, deletedAt: null },
        include: { subscription: true }
      });
      if (!invoice) throw notFound("Invoice not found");
      if (invoice.status !== "OPEN" || invoice.subscription?.status === "CANCELED" || invoice.subscription?.status === "CANCELLED") {
        throw badRequest("This invoice is not awaiting payment.");
      }

      const payment =
        (await tx.payment.findFirst({
          where: { tenantId, invoiceId: invoice.id, deletedAt: null, status: "PENDING" },
          orderBy: { createdAt: "desc" }
        })) ??
        (await tx.payment.create({
          data: {
            tenantId,
            invoiceId: invoice.id,
            subscriptionId: invoice.subscriptionId,
            amount: invoice.total,
            currency: invoice.currency,
            status: "PENDING",
            provider: "manual",
            method: "BANK_TRANSFER",
            notes: input.notes ?? null
          }
        }));

      const proof = await tx.paymentProof.create({
        data: {
          tenantId,
          invoiceId: invoice.id,
          paymentId: payment.id,
          uploadedById: userId,
          storageUrl: input.storageUrl,
          fileName: input.fileName,
          mimeType: input.mimeType ?? null,
          fileSize: input.fileSize ?? null,
          status: "PENDING",
          notes: input.notes ?? null,
          metadata: (input.metadata ?? {}) as Prisma.InputJsonValue
        }
      });

      await tx.notification.create({
        data: {
          tenantId,
          title: "Payment proof uploaded",
          body: `A payment receipt was uploaded for invoice ${invoice.number}.`,
          metadata: {
            invoiceId: invoice.id,
            paymentId: payment.id,
            paymentProofId: proof.id
          } as Prisma.InputJsonValue
        }
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          actorUserId: userId,
          action: "billing.payment_proof_uploaded",
          entityType: "PaymentProof",
          entityId: proof.id,
          metadata: {
            invoiceId: invoice.id,
            paymentId: payment.id,
            fileName: input.fileName
          } as Prisma.InputJsonValue
        }
      });

      return {
        payment: await tx.payment.findFirstOrThrow({
          where: { id: payment.id },
          include: { paymentProofs: { where: { deletedAt: null }, orderBy: { createdAt: "desc" } } }
        }),
        proof
      };
    });

    return {
      payment: serializePayment(result.payment),
      proof: {
        id: result.proof.id,
        invoiceId: result.proof.invoiceId,
        paymentId: result.proof.paymentId,
        fileName: result.proof.fileName,
        status: result.proof.status,
        createdAt: result.proof.createdAt.toISOString()
      },
      message: "Payment receipt uploaded. An admin will review it before activating the subscription."
    };
  }

  async usage(tenantId: string) {
    await this.ensureDefaultPlans();
    const [summary, counts, subscription] = await Promise.all([
      usageService.getSummary(tenantId),
      this.countCurrentUsage(tenantId),
      this.currentSubscription(tenantId)
    ]);
    const plan = subscription?.plan ?? (await prisma.plan.findUnique({ where: { code: "starter" } }));
    const limits = plan ? parseLimits(plan.limits, plan.featuresJson) : defaultPlanCatalog.starter.limits;

    return {
      summary,
      counts,
      limits,
      allowances: {
        whatsappAccounts: this.allowance(counts.whatsappAccounts, limits.whatsappAccounts),
        teamMembers: this.allowance(counts.teamMembers, limits.teamMembers),
        monthlyConversations: this.allowance(counts.monthlyConversations, limits.monthlyConversations),
        monthlyCampaignSends: this.allowance(counts.monthlyCampaignSends, limits.monthlyCampaignSends),
        knowledgeBaseStorageMb: this.allowance(counts.knowledgeBaseStorageMb, limits.knowledgeBaseStorageMb),
        chatbots: this.allowance(counts.chatbots, limits.chatbots),
        advancedAnalytics: { enabled: limits.advancedAnalytics },
        integrations: { enabled: limits.integrations }
      }
    };
  }

  async assertPlanAllowance(
    tenantId: string,
    key:
      | "whatsappAccounts"
      | "teamMembers"
      | "monthlyConversations"
      | "monthlyCampaignSends"
      | "knowledgeBaseStorageMb"
      | "chatbots",
    increment = 1
  ) {
    await this.ensureDefaultPlans();
    const subscription = await this.currentSubscription(tenantId);
    const plan = subscription?.plan ?? (await prisma.plan.findUnique({ where: { code: "starter" } }));
    const limits = plan ? parseLimits(plan.limits, plan.featuresJson) : defaultPlanCatalog.starter.limits;
    if (!hasSubscriptionAccess(subscription)) {
      throw paymentRequired("SUBSCRIPTION_INACTIVE", "An active subscription or trial is required. Contact support for renewal after bank transfer.");
    }
    const counts = await this.countCurrentUsage(tenantId);
    const used = counts[key] + increment;
    const limit = limits[key];

    if (used > limit) {
      throw paymentRequired(
        "PLAN_LIMIT_REACHED",
        `${key} limit reached for the current plan. Upgrade the subscription to continue.`,
        { key, used: counts[key], attempted: increment, limit, planName: plan?.name ?? "Starter" }
      );
    }

    return { used: counts[key], attempted: increment, limit, remaining: Math.max(0, limit - used) };
  }

  async assertAdvancedAnalytics(tenantId: string) {
    await this.ensureDefaultPlans();
    const subscription = await this.currentSubscription(tenantId);
    const plan = subscription?.plan ?? (await prisma.plan.findUnique({ where: { code: "starter" } }));
    const limits = plan ? parseLimits(plan.limits, plan.featuresJson) : defaultPlanCatalog.starter.limits;

    if (!limits.advancedAnalytics) {
      throw paymentRequired(
        "ADVANCED_ANALYTICS_REQUIRED",
        "Advanced analytics is not available on the current plan. Upgrade to Business or higher.",
        { planName: plan?.name ?? "Starter" }
      );
    }
  }

  async webhook(provider: "stripe" | "payhere", _input: BillingWebhookInput) {
    throw serviceUnavailable("PAYMENT_PROVIDER_UNAVAILABLE", provider + " payment verification is not configured. Subscriptions are renewed by a platform administrator after bank transfer.");
  }

  private async currentSubscription(tenantId: string) {
    return await prisma.subscription.findFirst({
      where: effectiveSubscriptionWhere(tenantId), include: { plan: true }, orderBy: effectiveSubscriptionOrder
    }) ?? prisma.subscription.findFirst({
      where: { tenantId, deletedAt: null }, include: { plan: true }, orderBy: { createdAt: "desc" }
    });
  }

  private allowance(used: number, limit: number) {
    return {
      used,
      limit,
      remaining: Math.max(0, limit - used),
      exceeded: used >= limit,
      ratio: limit > 0 ? used / limit : 1
    };
  }

  private async countCurrentUsage(tenantId: string) {
    const [whatsappAccounts, teamMembers, monthlyConversations, monthlyCampaignSends, chatbots, documents] =
      await Promise.all([
        prisma.whatsAppAccount.count({ where: { tenantId, deletedAt: null } }),
        prisma.tenantMember.count({ where: { tenantId, deletedAt: null } }),
        prisma.conversation.count({
          where: {
            tenantId,
            deletedAt: null,
            createdAt: { gte: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)) }
          }
        }),
        prisma.campaignRecipient.count({
          where: {
            tenantId,
            deletedAt: null,
            status: { in: ["SENT", "DELIVERED", "READ", "REPLIED"] },
            createdAt: { gte: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)) }
          }
        }),
        prisma.chatbot.count({ where: { tenantId, deletedAt: null } }),
        prisma.knowledgeBaseDocument.findMany({
          where: { tenantId, deletedAt: null },
          select: { fileSize: true }
        })
      ]);

    return {
      whatsappAccounts,
      teamMembers,
      monthlyConversations,
      monthlyCampaignSends,
      chatbots,
      knowledgeBaseStorageMb: Math.ceil(documents.reduce((sum, doc) => sum + (doc.fileSize ?? 0), 0) / (1024 * 1024))
    };
  }
}
