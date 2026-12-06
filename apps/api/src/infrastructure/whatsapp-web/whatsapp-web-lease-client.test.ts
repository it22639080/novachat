import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ construct: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), on: vi.fn() }));
vi.mock("ioredis", () => ({ Redis: mocks.construct }));
vi.mock("../../config/env.js", () => ({ env: { REDIS_URL: "redis://localhost:6379" } }));
vi.mock("../logger/logger.js", () => ({ logger: { warn: vi.fn() } }));
import { closeWhatsAppWebLeaseClient, getWhatsAppWebLeaseClient } from "./whatsapp-web-lease-client.js";

let client: { status: string; connect: typeof mocks.connect; disconnect: typeof mocks.disconnect; on: typeof mocks.on };
beforeEach(() => {
  vi.resetAllMocks();
  client = { status: "wait", connect: mocks.connect, disconnect: mocks.disconnect, on: mocks.on };
  mocks.construct.mockReturnValue(client);
  mocks.connect.mockImplementation(async () => { client.status = "ready"; });
});
afterEach(() => closeWhatsAppWebLeaseClient());

describe("bounded WhatsApp ownership connection", () => {
  it("shares one initial Redis connection between simultaneous session starts", async () => {
    const clients = await Promise.all([getWhatsAppWebLeaseClient(), getWhatsAppWebLeaseClient()]);
    expect(clients).toEqual([client, client]);
    expect(mocks.construct).toHaveBeenCalledTimes(1);
    expect(mocks.connect).toHaveBeenCalledTimes(1);
  });

  it("refuses ownership work while Redis is offline, then resumes once it is ready", async () => {
    await getWhatsAppWebLeaseClient();
    client.status = "reconnecting";
    await expect(getWhatsAppWebLeaseClient()).rejects.toMatchObject({ code: "WHATSAPP_WEB_LEASE_UNAVAILABLE" });
    client.status = "ready";
    expect(await getWhatsAppWebLeaseClient()).toBe(client);
    expect(mocks.connect).toHaveBeenCalledTimes(1);
  });

  it("recovers after the initial Redis connection fails", async () => {
    mocks.connect.mockRejectedValueOnce(new Error("Redis unavailable"));
    await expect(getWhatsAppWebLeaseClient()).rejects.toThrow("Redis unavailable");
    expect(await getWhatsAppWebLeaseClient()).toBe(client);
    expect(mocks.connect).toHaveBeenCalledTimes(2);
  });

  it("closes only the dedicated ownership connection on shutdown", async () => {
    await getWhatsAppWebLeaseClient();
    closeWhatsAppWebLeaseClient();
    expect(mocks.disconnect).toHaveBeenCalledTimes(1);
    closeWhatsAppWebLeaseClient();
    expect(mocks.disconnect).toHaveBeenCalledTimes(1);
  });
});
