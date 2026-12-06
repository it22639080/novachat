import type { Request, Response } from "express";
import { DashboardService } from "../../application/services/dashboard-service.js";
import { unauthorized } from "../../shared/errors/app-error.js";
import { sendSuccess } from "../../shared/http/api-response.js";

const dashboardService = new DashboardService();

export class DashboardController {
  async overview(req: Request, res: Response) {
    if (!req.tenant?.id) throw unauthorized("Tenant context is required");
    res.setHeader("Cache-Control", "private, no-store");
    sendSuccess(res, await dashboardService.overview(req.tenant.id));
  }
}
