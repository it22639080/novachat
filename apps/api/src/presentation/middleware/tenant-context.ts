import type { NextFunction, Request, Response } from "express";
import { tenantIdParamSchema } from "@novachat/shared-types";
import { prisma } from "@novachat/database";
import { PrismaMembershipRepository } from "../../infrastructure/repositories/prisma-membership-repository.js";
import { TenantAccessService } from "../../application/services/tenant-access-service.js";
import { forbidden, unauthorized } from "../../shared/errors/app-error.js";

const tenantAccessService = new TenantAccessService(new PrismaMembershipRepository());
const approvedTenantStatuses = ["ACTIVE", "APPROVED"] as const;

export function tenantContext(req: Request, _res: Response, next: NextFunction) {
  void (async () => {
    if (!req.user) {
      throw unauthorized();
    }

    const paramTenantId = req.params.tenantId;
    const headerTenantId = req.header("x-tenant-id");
    const tenantId = paramTenantId ?? headerTenantId ?? req.tenant?.id;
    const parsed = tenantIdParamSchema.parse({ tenantId });

    // A token identifies a workspace; membership, role and approval may have changed since issuance.
    const role = await tenantAccessService.assertTenantAccess(req.user, parsed.tenantId);
    const tenant = await prisma.tenant.findFirst({
      where: { id: parsed.tenantId, deletedAt: null },
      select: { status: true, rejectionReason: true }
    });

    if (!tenant) {
      throw forbidden("Tenant access denied");
    }

    if (!req.user.isSuperAdmin && !approvedTenantStatuses.includes(tenant.status as (typeof approvedTenantStatuses)[number])) {
      throw forbidden(
        tenant.status === "REJECTED" && tenant.rejectionReason
          ? `Tenant account rejected: ${tenant.rejectionReason}`
          : `Tenant account is ${tenant.status}. Admin approval is required before dashboard APIs can be used.`
      );
    }

    req.tenant = {
      id: parsed.tenantId,
      role,
      permissions: []
    };

    // Device preferences affect only the authenticated user's phone, never workspace settings.
    const personalPushPreference = req.method === "POST" && ["/push/status", "/push/subscribe"].includes(req.route?.path);
    // Read-only is a role boundary, including if an old token claimed write permissions.
    if (!req.user.isSuperAdmin && role === "VIEWER" && !personalPushPreference && ["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      throw forbidden("Viewer access is read-only.");
    }

    next();
  })().catch(next);
}
