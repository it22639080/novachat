import { Prisma, prisma } from "@novachat/database";
import { AppError } from "../../shared/errors/app-error.js";

export const campaignBlocked = (message: string) => new AppError({ statusCode: 409, code: "CAMPAIGN_BLOCKED", message });

// Called after allowance checks, immediately before the provider request. Never trust the launch-time audience snapshot.
export async function assertCampaignDispatch(tenantId: string, campaignId: string, recipientId: string) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, tenantId, deletedAt: null }, select: { status: true, audience: true } });
  if (campaign?.status !== "RUNNING") throw campaignBlocked("Campaign is no longer running.");
  const recipient = await prisma.campaignRecipient.findFirst({ where: { id: recipientId, tenantId, campaignId, deletedAt: null, status: "PENDING" } });
  if (!recipient) throw campaignBlocked("Recipient is no longer pending.");
  const digits = recipient.phone.replace(/\D/g, "");
  const customers = await prisma.$queryRaw<Array<{ id: string; phone: string; status: string; deletedAt: Date | null; customFields: Prisma.JsonValue }>>`
    SELECT "id", "phone", "status", "deletedAt", "customFields" FROM "Customer"
    WHERE "tenantId" = ${tenantId} AND ("id" = ${recipient.customerId ?? ""}
      OR regexp_replace("phone", '[^0-9]', '', 'g') = ${digits})`;
  const fields = (value: Prisma.JsonValue | null) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const audience = fields(campaign.audience);
  const optedOut = customers.some(customer => {
    const consent = fields(customer.customFields);
    return customer.deletedAt || customer.status !== "ACTIVE" || consent.whatsappOptOut === true || consent.marketingOptOut === true || consent.unsubscribed === true;
  });
  const optedIn = customers.some(customer => {
    const consent = fields(customer.customFields);
    return customer.phone.replace(/\D/g, "") === digits && (consent.whatsappOptIn === true || consent.marketingOptIn === true || consent.optIn === true);
  });
  const wrongCustomer = recipient.customerId && !customers.some(customer => customer.id === recipient.customerId && customer.phone.replace(/\D/g, "") === digits);
  if (!digits || optedOut || wrongCustomer || audience.optInOnly !== false && !optedIn) {
    await prisma.campaignRecipient.updateMany({ where: { id: recipientId, tenantId, campaignId, status: "PENDING" }, data: { status: "OPTED_OUT", error: "Current customer consent or eligibility does not allow this send." } });
    throw campaignBlocked("Recipient consent no longer allows this send.");
  }
}
