import { createHmac, timingSafeEqual } from "node:crypto";
import express, { type RequestHandler } from "express";
import { env } from "../../config/env.js";
import { AppError, badRequest, forbidden, serviceUnavailable } from "../../shared/errors/app-error.js";

export const whatsAppWebhookPaths = ["/api/webhooks/whatsapp", "/api/v1/webhooks/whatsapp"];

const rawJson = express.raw({ type: "application/json", limit: env.REQUEST_JSON_LIMIT, inflate: false });

// Runs before the application's JSON parser. Authenticate the exact bytes before
// decoding or allowing the public route to invoke any message processing.
export const signedWhatsAppWebhookBody: RequestHandler = (req, res, next) => {
  const secret = env.META_APP_SECRET;
  if (!secret) {
    next(serviceUnavailable("WHATSAPP_WEBHOOK_NOT_CONFIGURED", "WhatsApp webhook signature verification is not configured."));
    return;
  }
  if (!req.is("application/json") || ![undefined, "identity"].includes(req.header("content-encoding"))) {
    next(new AppError({ statusCode: 415, code: "UNSUPPORTED_WEBHOOK_BODY", message: "WhatsApp webhooks require uncompressed JSON." }));
    return;
  }
  rawJson(req, res, (error?: unknown) => {
    if (error) {
      const status = (error as { status?: number }).status;
      next(new AppError({ statusCode: status === 413 ? 413 : 400, code: "INVALID_WEBHOOK_BODY", message: "Invalid WhatsApp webhook body." }));
      return;
    }
    try {
      const signature = req.header("x-hub-signature-256");
      if (!Buffer.isBuffer(req.body) || !signature || !/^sha256=[a-f\d]{64}$/i.test(signature)) {
        throw forbidden("Invalid WhatsApp webhook signature.");
      }
      const expected = createHmac("sha256", secret).update(req.body).digest();
      const received = Buffer.from(signature.slice(7), "hex");
      if (!timingSafeEqual(expected, received)) throw forbidden("Invalid WhatsApp webhook signature.");

      let body: unknown;
      try { body = JSON.parse(req.body.toString("utf8")); }
      catch { throw badRequest("Invalid WhatsApp webhook JSON."); }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("WhatsApp webhook payload must be an object.");
      req.body = body;
      req.whatsAppWebhookVerified = true;
      next();
    } catch (err) { next(err); }
  });
};

// Keep a guard on the route as well, so mounting apiRouter elsewhere cannot
// accidentally expose an unverified webhook ingestion path.
export const requireVerifiedWhatsAppWebhook: RequestHandler = (req, _res, next) => {
  if (req.whatsAppWebhookVerified !== true) {
    next(forbidden("Invalid WhatsApp webhook signature."));
    return;
  }
  next();
};
