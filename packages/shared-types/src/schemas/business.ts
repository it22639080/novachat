import { z } from "zod";

export const businessProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(160),
  businessType: z.enum(["RETAIL", "SERVICES", "MIXED"]).default("MIXED"),
  headline: z.string().trim().max(180).default(""),
  description: z.string().trim().max(4000).default(""),
  logoUrl: z
    .string()
    .url()
    .max(2048)
    .refine((value) => new URL(value).protocol === "https:", "Use an HTTPS image URL")
    .nullable()
    .default(null),
  contactEmail: z.string().trim().email().max(254).nullable().default(null),
  address: z.string().trim().max(500).default(""),
  openingHours: z.string().trim().max(1000).default(""),
  policies: z.string().trim().max(3000).default(""),
  theme: z.enum(["EMERALD", "BLUE", "VIOLET"]).default("EMERALD"),
  whatsappAccountId: z.string().uuid().nullable().default(null),
  showStockQuantity: z.boolean().default(false),
  isPublished: z.boolean().default(false)
});
export const publicBusinessParamsSchema = z.object({
  slug: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
});
export const publicCatalogQuerySchema = z.object({
  search: z.string().trim().max(120).default(""),
  productPage: z.coerce.number().int().min(1).max(10000).default(1),
  servicePage: z.coerce.number().int().min(1).max(10000).default(1)
});
export const businessReportQuerySchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => {
      const date = new Date(`${value}T00:00:00Z`);
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
    }, "Use a valid calendar date")
    .optional()
});
export type BusinessProfileInput = z.infer<typeof businessProfileSchema>;
export type BusinessProfileView = BusinessProfileInput & {
  slug: string;
  publicPath: string;
  updatedAt: string | null;
  accounts: Array<{ id: string; label: string; status: string }>;
};
export type PublicBusiness = {
  profile: Pick<
    BusinessProfileInput,
    | "displayName"
    | "businessType"
    | "headline"
    | "description"
    | "logoUrl"
    | "contactEmail"
    | "address"
    | "openingHours"
    | "policies"
    | "theme"
  >;
  whatsappNumber: string | null;
  products: Array<{
    id: string;
    name: string;
    sku: string | null;
    color: string | null;
    size: string | null;
    description: string | null;
    price: number;
    currency: string;
    inStock: boolean;
    stockQuantity: number | null;
    image: { url: string; alt: string | null } | null;
  }>;
  services: Array<{
    id: string;
    name: string;
    description: string | null;
    durationMinutes: number;
    price: number | null;
    currency: string;
  }>;
  pagination: {
    productPage: number;
    servicePage: number;
    pageSize: number;
    productsTotal: number;
    servicesTotal: number;
  };
};
export type BusinessReport = {
  businessName: string;
  date: string;
  timezone: string;
  generatedAt: string;
  ordersCreated: number;
  appointments: number;
  unansweredInquiries: number;
  pendingOrders: number;
  paidOrderValue: Array<{ currency: string; amount: number }>;
  lowStockTotal: number;
  lowStock: Array<{
    id: string;
    name: string;
    sku: string | null;
    color: string | null;
    size: string | null;
    stockQuantity: number;
  }>;
  popularProducts: Array<{ name: string; quantity: number }>;
};
