import type { Request, Response } from "express";
import { prisma } from "@novachat/database";
import {
  businessProfileSchema,
  businessReportQuerySchema,
  publicBusinessParamsSchema,
  publicCatalogQuerySchema
} from "@novachat/shared-types";
import { BusinessService } from "../../application/services/business-service.js";
import { BusinessReportService } from "../../application/services/business-report-service.js";
import { unauthorized } from "../../shared/errors/app-error.js";
import { sendSuccess } from "../../shared/http/api-response.js";
const businesses = new BusinessService();
const reports = new BusinessReportService();
function tenant(req: Request) {
  if (!req.tenant?.id) throw unauthorized();
  return req.tenant.id;
}

export class BusinessController {
  async profile(req: Request, res: Response) {
    sendSuccess(res, await businesses.profile(tenant(req)));
  }
  async updateProfile(req: Request, res: Response) {
    sendSuccess(
      res,
      await businesses.updateProfile(tenant(req), businessProfileSchema.parse(req.body))
    );
  }
  async publicBusiness(req: Request, res: Response) {
    res.setHeader("Cache-Control", "no-store");
    sendSuccess(
      res,
      await businesses.publicBusiness(
        publicBusinessParamsSchema.parse(req.params).slug,
        publicCatalogQuerySchema.parse(req.query)
      )
    );
  }
  async report(req: Request, res: Response) {
    res.setHeader("Cache-Control", "private, no-store");
    sendSuccess(
      res,
      await reports.daily(tenant(req), businessReportQuerySchema.parse(req.query).date)
    );
  }
  async notifications(req: Request, res: Response) {
    if (!req.user) throw unauthorized();
    res.setHeader("Cache-Control", "private, no-store");
    sendSuccess(
      res,
      await prisma.notification.findMany({
        where: {
          tenantId: tenant(req),
          userId: req.user.id,
          deletedAt: null,
          status: { not: "ARCHIVED" }
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 10,
        select: { id: true, title: true, body: true, createdAt: true }
      })
    );
  }
}
