import type { Request, Response } from "express";
import { WebPushService, pushConfigured, pushEndpointSchema, pushSubscriptionSchema } from "../../application/services/web-push-service.js";
import { env } from "../../config/env.js";
import { sendSuccess } from "../../shared/http/api-response.js";
import { unauthorized } from "../../shared/errors/app-error.js";
const service = new WebPushService();
export class WebPushController {
  async test(req: Request, res: Response) {
    if (!req.user || !req.tenant) throw unauthorized();
    sendSuccess(res, await service.testDelivery(req.tenant.id, req.user.id), 202);
  }
  async config(_req: Request, res: Response) {
    res.setHeader("Cache-Control", "private, no-store");
    sendSuccess(res, { configured: pushConfigured(), publicKey: env.WEB_PUSH_PUBLIC_KEY ?? null });
  }
  async status(req: Request, res: Response) {
    if (!req.user || !req.tenant) throw unauthorized();
    res.setHeader("Cache-Control", "private, no-store");
    sendSuccess(res, await service.status(req.tenant.id, req.user.id, pushEndpointSchema.parse(req.body.endpoint)));
  }
  async subscribe(req: Request, res: Response) {
    if (!req.user || !req.tenant) throw unauthorized();
    sendSuccess(res, await service.subscribe(req.tenant.id, req.user.id, pushSubscriptionSchema.parse(req.body)));
  }
  async unsubscribe(req: Request, res: Response) {
    if (!req.user) throw unauthorized();
    sendSuccess(res, await service.unsubscribe(req.user.id, pushEndpointSchema.parse(req.body.endpoint)));
  }
}
