import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

const mocks = vi.hoisted(() => {
  const calls: Array<{ fn: any; name: string }> = [];
  const delegates = new Map();
  const makeCall = (name: string) => {
    const fn = vi.fn(() => { throw new Error(`Unexpected database access: ${name}`); });
    calls.push({ fn, name });
    return fn;
  };
  const db: any = new Proxy({}, { get(_target, model: string) {
    if (!delegates.has(model)) {
      const methods = new Map();
      delegates.set(model, model.startsWith("$") ? makeCall(model) : new Proxy({}, { get(_t, method: string) {
        if (!methods.has(method)) methods.set(method, makeCall(`${model}.${method}`));
        return methods.get(method);
      } }));
    }
    return delegates.get(model);
  } });
  const redisData = new Map<string, string>();
  const redis = {
    get: vi.fn(async (key: string) => redisData.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, _ex: string, _ttl: number, nx?: string) => {
      if (nx && redisData.has(key)) return null;
      redisData.set(key, value);
      return "OK";
    }),
    del: vi.fn(async (key: string) => Number(redisData.delete(key))),
    eval: vi.fn(async (_script: string, _count: number, key: string, token: string) => {
      if (redisData.get(key) === token) redisData.delete(key);
      return 1;
    })
  };
  return { db, calls, redis, redisData };
});
vi.mock("@novachat/database", async (load) => ({ ...await load<any>(), prisma: mocks.db }));
vi.mock("../../infrastructure/redis/redis.js", () => ({ redisConnection: mocks.redis }));
vi.mock("../../infrastructure/realtime/realtime.js", () => ({ publishTenantEvent: vi.fn(), publishTenantUserEvent: vi.fn() }));
vi.mock("../../infrastructure/whatsapp-web/whatsapp-web-session-manager.js", () => ({ whatsAppWebSessionManager: {} }));
vi.mock("../../infrastructure/logger/logger.js", async () => {
  const { default: pino } = await import("pino");
  return { logger: pino({ enabled: false }) };
});

import express from "express";
import { createHmac } from "node:crypto";
import { gzipSync } from "node:zlib";
import { createApp } from "../../app.js";
import { env } from "../../config/env.js";
import { apiRouter } from "../../presentation/routes/index.js";
import { errorHandler } from "../../presentation/middleware/error-handler.js";
import { TokenService } from "../../infrastructure/auth/token-service.js";
import { AiAssistantEngineService } from "./ai-assistant-engine-service.js";
import { WhatsAppService } from "./whatsapp-service.js";
import { InboxService } from "./inbox-service.js";
import { CrmService } from "./crm-service.js";
import type { PlatformRole } from "@novachat/shared-types";

const tenantId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const accountId = "33333333-3333-4333-8333-333333333333";
const user = { id: userId, email: "permissions@example.test", name: "Permission test", isSuperAdmin: false };
const tokens = new TokenService();
const appSecret = "synthetic-test-app-secret-only";
const originalSecret = env.META_APP_SECRET;
const originalVerifyToken = env.META_WEBHOOK_VERIFY_TOKEN;

beforeEach(() => {
  for (const { fn, name } of mocks.calls) fn.mockReset().mockImplementation(() => { throw new Error(`Unexpected database access: ${name}`); });
  vi.clearAllMocks();
  mocks.db.rolePermission.findMany.mockResolvedValue([]);
  env.META_APP_SECRET = appSecret;
  env.META_WEBHOOK_VERIFY_TOKEN = "synthetic-verify-token";
});
afterEach(() => {
  vi.restoreAllMocks();
  env.META_APP_SECRET = originalSecret;
  env.META_WEBHOOK_VERIFY_TOKEN = originalVerifyToken;
});

function member(role: PlatformRole) {
  mocks.db.tenantMember.findFirst.mockResolvedValue({ tenantId, role });
  mocks.db.tenant.findFirst.mockResolvedValue({ status: "ACTIVE" });
  // Deliberately stale claims: current membership must decide authorization.
  return tokens.createAccessToken({ user, tenant: { id: tenantId, role: "OWNER", permissions: ["*"] } });
}

const tenantWrites = apiRouter.stack.flatMap((layer: any) => {
  const route = layer.route;
  if (!route || !route.stack.some((handler: any) => handler.handle.name === "tenantContext")) return [];
  return Object.keys(route.methods).filter((method) => ["post", "put", "patch", "delete"].includes(method))
    // Personal device preferences are covered by the user/tenant binding regressions.
    .filter((method) => !(method === "post" && ["/push/status", "/push/subscribe"].includes(route.path)))
    .map((method) => ({ method, path: route.path as string }));
});

describe("tenant write authorization", () => {
  it.each(["/api", "/api/v1"])("blocks workspace writes for VIEWER through %s, despite stale OWNER claims", async (prefix) => {
    expect(tenantWrites.length).toBeGreaterThan(80);
    const token = member("VIEWER");
    const app = createApp();
    for (const route of tenantWrites) {
      const path = route.path.replace(/:[A-Za-z]+/g, accountId);
      const response = await (request(app) as any)[route.method](`${prefix}${path}`).set("Authorization", `Bearer ${token}`).send({});
      expect(response.status, `${route.method.toUpperCase()} ${path}`).toBe(403);
      expect(response.body.error.message).toContain("read-only");
    }
    expect(mocks.calls.filter(({ name, fn }) => /\.(create|update|delete|upsert)/.test(name) && fn.mock.calls.length)).toEqual([]);
  });

  it.each(["AGENT", "MANAGER"] as const)("denies %s AI settings changes and WhatsApp deletion", async (role) => {
    const token = member(role);
    const update = vi.spyOn(AiAssistantEngineService.prototype, "updateSettings").mockResolvedValue({} as any);
    const remove = vi.spyOn(WhatsAppService.prototype, "deleteAccount").mockResolvedValue({ deleted: true });
    expect((await request(createApp()).patch("/api/v1/ai/settings").set("Authorization", `Bearer ${token}`).send({ isEnabled: true })).status).toBe(403);
    expect((await request(createApp()).delete(`/api/v1/whatsapp/accounts/${accountId}`).set("Authorization", `Bearer ${token}`)).status).toBe(403);
    expect(update).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled();
  });

  it.each(["OWNER", "ADMIN"] as const)("preserves allowed %s settings and account management", async (role) => {
    const token = member(role);
    const update = vi.spyOn(AiAssistantEngineService.prototype, "updateSettings").mockResolvedValue({ isEnabled: true } as any);
    const remove = vi.spyOn(WhatsAppService.prototype, "deleteAccount").mockResolvedValue({ deleted: true });
    expect((await request(createApp()).patch("/api/v1/ai/settings").set("Authorization", `Bearer ${token}`).send({ isEnabled: true })).status).toBe(200);
    expect((await request(createApp()).delete(`/api/v1/whatsapp/accounts/${accountId}`).set("Authorization", `Bearer ${token}`)).status).toBe(200);
    expect(update).toHaveBeenCalledWith(tenantId, expect.objectContaining({ isEnabled: true }));
    expect(remove).toHaveBeenCalledWith(tenantId, accountId);
  });

  it("respects current configured permissions instead of a token wildcard", async () => {
    const token = member("ADMIN");
    mocks.db.rolePermission.findMany.mockResolvedValue([{ permission: { key: "conversations.read" } }]);
    const update = vi.spyOn(AiAssistantEngineService.prototype, "updateSettings").mockResolvedValue({} as any);
    const response = await request(createApp()).patch("/api/v1/ai/settings").set("Authorization", `Bearer ${token}`).send({ isEnabled: true });
    expect(response.status).toBe(403); expect(update).not.toHaveBeenCalled();
  });

  it("allows delegated AI management but keeps channel administration restricted", async () => {
    const token = member("MANAGER");
    mocks.db.rolePermission.findMany.mockResolvedValue([{ permission: { key: "ai.manage" } }, { permission: { key: "tenant.manage" } }]);
    const update = vi.spyOn(AiAssistantEngineService.prototype, "updateSettings").mockResolvedValue({} as any);
    expect((await request(createApp()).patch("/api/v1/ai/settings").set("Authorization", `Bearer ${token}`).send({ isEnabled: true })).status).toBe(200);
    expect((await request(createApp()).delete(`/api/v1/whatsapp/accounts/${accountId}`).set("Authorization", `Bearer ${token}`)).status).toBe(403);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("retains AGENT conversation actions", async () => {
    const token = member("AGENT");
    const toggle = vi.spyOn(AiAssistantEngineService.prototype, "toggleConversation").mockResolvedValue({} as any);
    const response = await request(createApp()).patch(`/api/v1/conversations/${accountId}/ai-toggle`).set("Authorization", `Bearer ${token}`).send({ humanHandover: true });
    expect(response.status).toBe(200); expect(toggle).toHaveBeenCalled();
  });

  it("retains VIEWER read access to settings and accounts", async () => {
    const token = member("VIEWER");
    vi.spyOn(AiAssistantEngineService.prototype, "getSettings").mockResolvedValue({} as any);
    vi.spyOn(WhatsAppService.prototype, "listAccounts").mockResolvedValue([]);
    vi.spyOn(InboxService.prototype, "getThread").mockResolvedValue({} as any);
    expect((await request(createApp()).get("/api/v1/ai/settings").set("Authorization", `Bearer ${token}`)).status).toBe(200);
    expect((await request(createApp()).get("/api/v1/whatsapp/accounts").set("Authorization", `Bearer ${token}`)).status).toBe(200);
    expect((await request(createApp()).get(`/api/v1/inbox/conversations/${accountId}/messages`).set("Authorization", `Bearer ${token}`)).status).toBe(200);
  });

  it("retains MANAGER CRM access while denying AGENT CRM writes", async () => {
    const create = vi.spyOn(CrmService.prototype, "createCustomer").mockResolvedValue({} as any);
    const body = { phone: "+15550001234", name: "Test customer" };
    expect((await request(createApp()).post("/api/v1/customers").set("Authorization", `Bearer ${member("MANAGER")}`).send(body)).status).toBe(201);
    expect((await request(createApp()).post("/api/v1/customers").set("Authorization", `Bearer ${member("AGENT")}`).send(body)).status).toBe(403);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("retains platform administrator access with an explicit tenant", async () => {
    mocks.db.tenant.count.mockResolvedValue(1);
    mocks.db.tenant.findFirst.mockResolvedValue({ status: "ACTIVE" });
    const token = tokens.createAccessToken({ user: { ...user, isSuperAdmin: true } });
    const remove = vi.spyOn(WhatsAppService.prototype, "deleteAccount").mockResolvedValue({ deleted: true });
    const response = await request(createApp()).delete(`/api/v1/whatsapp/accounts/${accountId}`).set("Authorization", `Bearer ${token}`).set("x-tenant-id", tenantId);
    expect(response.status).toBe(200); expect(remove).toHaveBeenCalledWith(tenantId, accountId);
  });

  it("denies removed membership before invoking the write service", async () => {
    const token = member("OWNER"); mocks.db.tenantMember.findFirst.mockResolvedValue(null);
    const remove = vi.spyOn(WhatsAppService.prototype, "deleteAccount").mockResolvedValue({ deleted: true });
    expect((await request(createApp()).delete(`/api/v1/whatsapp/accounts/${accountId}`).set("Authorization", `Bearer ${token}`)).status).toBe(403);
    expect(remove).not.toHaveBeenCalled();
  });
});

const payload = '{\n  "object": "whatsapp_business_account", "entry": [], "text": "ආයුබෝවන් 👋"\n}';
const sign = (body: string | Buffer, secret = appSecret) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

describe("WhatsApp webhook authenticity", () => {
  it.each(["/api/webhooks/whatsapp", "/api/v1/webhooks/whatsapp", "/API/V1/WEBHOOKS/WHATSAPP/?test=1"])("processes correctly signed original bytes through %s", async (path) => {
    const handle = vi.spyOn(WhatsAppService.prototype, "handleWebhook").mockResolvedValue({ messages: 0, statuses: 0 } as any);
    const response = await request(createApp()).post(path).set("Content-Type", "application/json").set("X-Hub-Signature-256", sign(payload)).send(payload);
    expect(response.status).toBe(200);
    expect(handle).toHaveBeenCalledTimes(1);
    expect(handle).toHaveBeenCalledWith(JSON.parse(payload));
  });

  it.each([undefined, "", "sha1=" + "a".repeat(40), "sha256=12", "sha256=" + "z".repeat(64), "sha256=" + "0".repeat(64), sign(payload, "wrong-secret")])("rejects missing, malformed or forged signature %s", async (signature) => {
    const handle = vi.spyOn(WhatsAppService.prototype, "handleWebhook").mockResolvedValue({} as any);
    const call = request(createApp()).post("/api/v1/webhooks/whatsapp").set("Content-Type", "application/json");
    if (signature !== undefined) call.set("X-Hub-Signature-256", signature);
    const response = await call.send(payload);
    expect(response.status).toBe(403); expect(handle).not.toHaveBeenCalled();
    expect(mocks.db.whatsAppAccount.findFirst).not.toHaveBeenCalled();
  });

  it.each([payload.replace("ආයුබෝවන්", "tampered"), JSON.stringify(JSON.parse(payload))])("rejects payload changes, including whitespace-only rewrites", async (changedBody) => {
    const handle = vi.spyOn(WhatsAppService.prototype, "handleWebhook").mockResolvedValue({} as any);
    const response = await request(createApp()).post("/api/v1/webhooks/whatsapp").set("Content-Type", "application/json").set("X-Hub-Signature-256", sign(payload)).send(changedBody);
    expect(response.status).toBe(403); expect(handle).not.toHaveBeenCalled();
  });

  it("rejects duplicate signature values", async () => {
    const response = await request(createApp()).post("/api/v1/webhooks/whatsapp").set("Content-Type", "application/json").set("X-Hub-Signature-256", `${sign(payload)}, ${sign(payload)}`).send(payload);
    expect(response.status).toBe(403);
  });

  it("fails closed when the Meta app secret is missing", async () => {
    env.META_APP_SECRET = undefined;
    const handle = vi.spyOn(WhatsAppService.prototype, "handleWebhook").mockResolvedValue({} as any);
    const response = await request(createApp()).post("/api/v1/webhooks/whatsapp").set("X-Hub-Signature-256", sign(payload)).set("Content-Type", "application/json").send(payload);
    expect(response.status).toBe(503); expect(handle).not.toHaveBeenCalled();
    expect(response.body.error?.code).toBe("WHATSAPP_WEBHOOK_NOT_CONFIGURED");
  });

  it.each(["{", "[]", "null", "true"])("rejects signed invalid/non-object JSON: %s", async (body) => {
    const handle = vi.spyOn(WhatsAppService.prototype, "handleWebhook").mockResolvedValue({} as any);
    const response = await request(createApp()).post("/api/v1/webhooks/whatsapp").set("Content-Type", "application/json").set("X-Hub-Signature-256", sign(body)).send(body);
    expect(response.status).toBe(400); expect(handle).not.toHaveBeenCalled();
  });

  it("rejects compressed bodies instead of authenticating transformed bytes", async () => {
    const compressed = gzipSync(payload);
    const response = await request(createApp()).post("/api/v1/webhooks/whatsapp").set("Content-Type", "application/json").set("Content-Encoding", "gzip").set("X-Hub-Signature-256", sign(payload)).send(compressed);
    expect(response.status).toBe(415);
  });

  it("rejects non-JSON requests", async () => {
    const response = await request(createApp()).post("/api/v1/webhooks/whatsapp").set("Content-Type", "text/plain").set("X-Hub-Signature-256", sign(payload)).send(payload);
    expect(response.status).toBe(415);
  });

  it("enforces the body size limit before processing", async () => {
    const handle = vi.spyOn(WhatsAppService.prototype, "handleWebhook").mockResolvedValue({} as any);
    const body = JSON.stringify({ padding: "x".repeat(16 * 1024 * 1024) });
    const response = await request(createApp()).post("/api/v1/webhooks/whatsapp").set("Content-Type", "application/json").set("X-Hub-Signature-256", sign(body)).send(body);
    expect(response.status).toBe(413); expect(handle).not.toHaveBeenCalled();
  });

  it("keeps the router closed if mounted without the verified raw-body middleware", async () => {
    const app = express(); app.use(express.json()); app.use("/api", apiRouter); app.use(errorHandler);
    const response = await request(app).post("/api/webhooks/whatsapp").send({ whatsAppWebhookVerified: true, entry: [] });
    expect(response.status).toBe(403);
  });

  it.each(["/api/webhooks/whatsapp", "/api/v1/webhooks/whatsapp"])("preserves the GET verification-token handshake at %s", async (path) => {
    env.META_APP_SECRET = undefined;
    mocks.db.whatsAppAccount.findFirst.mockResolvedValue(null);
    const query = { "hub.mode": "subscribe", "hub.verify_token": "synthetic-verify-token", "hub.challenge": "challenge-123" };
    const good = await request(createApp()).get(path).query(query);
    expect(good.status).toBe(200); expect(good.text).toBe("challenge-123");
    const bad = await request(createApp()).get(path).query({ ...query, "hub.verify_token": "wrong-token" });
    expect(bad.status).toBe(403);
  });
});

