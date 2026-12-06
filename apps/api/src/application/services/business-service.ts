import { prisma } from "@novachat/database";
import {
  businessProfileSchema,
  type BusinessProfileInput,
  type BusinessProfileView,
  type PublicBusiness
} from "@novachat/shared-types";
import { badRequest, notFound } from "../../shared/errors/app-error.js";
import { assertSubscriptionAccess, isMessagingAccessBlocked } from "./subscription-billing.js";

const publicPageSize = 20;
const whatsappNumber = (value: string) => {
  const digits = value.replace(/\D/g, "");
  return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
};

export class BusinessService {
  async profile(tenantId: string): Promise<BusinessProfileView> {
    const tenant = await prisma.tenant.findFirst({
      where: { id: tenantId, deletedAt: null },
      select: { name: true, slug: true, businessProfile: true }
    });
    if (!tenant) throw notFound("Business not found");
    const accounts = await prisma.whatsAppAccount.findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true, displayPhoneNumber: true, displayName: true, status: true }
    });
    return {
      ...businessProfileSchema.parse(tenant.businessProfile ?? { displayName: tenant.name }),
      slug: tenant.slug,
      publicPath: `/store/${tenant.slug}`,
      updatedAt: tenant.businessProfile?.updatedAt.toISOString() ?? null,
      accounts: accounts.map((account) => ({
        id: account.id,
        label: `${account.displayName ?? "WhatsApp"} · ${account.displayPhoneNumber}`,
        status: account.status
      }))
    };
  }

  async updateProfile(tenantId: string, input: BusinessProfileInput) {
    // Ownership must be checked even for an unpublished draft.
    const account = input.whatsappAccountId
      ? await prisma.whatsAppAccount.findFirst({
          where: { id: input.whatsappAccountId, tenantId, deletedAt: null },
          select: { status: true, displayPhoneNumber: true }
        })
      : null;
    if (input.whatsappAccountId && !account)
      throw badRequest("Select a WhatsApp account from this workspace.");
    if (input.isPublished) {
      await assertSubscriptionAccess(tenantId);
      if (
        !account ||
        account.status !== "CONNECTED" ||
        !whatsappNumber(account.displayPhoneNumber)
      ) {
        throw badRequest("Connect and select a valid WhatsApp number before publishing.");
      }
    }
    await prisma.businessProfile.upsert({
      where: { tenantId },
      create: { tenantId, ...input },
      update: input
    });
    return this.profile(tenantId);
  }

  async publicBusiness(
    slug: string,
    query: { search: string; productPage: number; servicePage: number }
  ): Promise<PublicBusiness> {
    const tenant = await prisma.tenant.findFirst({
      where: {
        slug,
        deletedAt: null,
        status: { in: ["ACTIVE", "APPROVED"] },
        businessProfile: { isPublished: true }
      },
      select: { id: true, businessProfile: true }
    });
    if (!tenant?.businessProfile) throw notFound("This business website is not available.");
    try {
      await assertSubscriptionAccess(tenant.id);
    } catch (error) {
      if (isMessagingAccessBlocked(error))
        throw notFound("This business website is not available.");
      throw error;
    }
    const saved = tenant.businessProfile;
    const profile = businessProfileSchema.parse(saved);
    const account = saved.whatsappAccountId
      ? await prisma.whatsAppAccount.findFirst({
          where: {
            id: saved.whatsappAccountId,
            tenantId: tenant.id,
            deletedAt: null,
            status: "CONNECTED"
          },
          select: { displayPhoneNumber: true }
        })
      : null;
    const scope = { tenantId: tenant.id, deletedAt: null, isActive: true };
    const productWhere = {
      ...scope,
      status: { in: ["ACTIVE" as const, "OUT_OF_STOCK" as const] },
      ...(query.search
        ? {
            OR: ["name", "sku", "description", "color", "size"].map((field) => ({
              [field]: { contains: query.search, mode: "insensitive" as const }
            }))
          }
        : {})
    };
    const serviceWhere = {
      ...scope,
      ...(query.search ? { name: { contains: query.search, mode: "insensitive" as const } } : {})
    };
    const [products, productsTotal, services, servicesTotal] = await Promise.all([
      profile.businessType === "SERVICES"
        ? []
        : prisma.product.findMany({
            where: productWhere,
            take: publicPageSize,
            skip: (query.productPage - 1) * publicPageSize,
            orderBy: [{ name: "asc" }, { id: "asc" }],
            select: {
              id: true,
              name: true,
              sku: true,
              color: true,
              size: true,
              description: true,
              price: true,
              currency: true,
              status: true,
              stockQuantity: true,
              images: {
                where: { tenantId: tenant.id, deletedAt: null },
                orderBy: { position: "asc" },
                take: 1,
                select: { url: true, alt: true }
              }
            }
          }),
      profile.businessType === "SERVICES" ? 0 : prisma.product.count({ where: productWhere }),
      profile.businessType === "RETAIL"
        ? []
        : prisma.serviceOffering.findMany({
            where: serviceWhere,
            take: publicPageSize,
            skip: (query.servicePage - 1) * publicPageSize,
            orderBy: [{ name: "asc" }, { id: "asc" }],
            select: {
              id: true,
              name: true,
              description: true,
              durationMinutes: true,
              price: true,
              currency: true
            }
          }),
      profile.businessType === "RETAIL" ? 0 : prisma.serviceOffering.count({ where: serviceWhere })
    ]);
    // Explicit public projection: no owner identities, customer records, account credentials, or private drafts.
    const {
      displayName,
      businessType,
      headline,
      description,
      logoUrl,
      contactEmail,
      address,
      openingHours,
      policies,
      theme
    } = profile;
    return {
      profile: {
        displayName,
        businessType,
        headline,
        description,
        logoUrl,
        contactEmail,
        address,
        openingHours,
        policies,
        theme
      },
      whatsappNumber: account ? whatsappNumber(account.displayPhoneNumber) : null,
      products: products.map(({ images, stockQuantity, price, status, ...product }) => ({
        ...product,
        price: Number(price),
        inStock: status === "ACTIVE" && stockQuantity > 0,
        stockQuantity: profile.showStockQuantity ? stockQuantity : null,
        image: images[0] ?? null
      })),
      services: services.map((service) => ({
        ...service,
        price: service.price === null ? null : Number(service.price)
      })),
      pagination: {
        productPage: query.productPage,
        servicePage: query.servicePage,
        pageSize: publicPageSize,
        productsTotal,
        servicesTotal
      }
    };
  }
}
