import { beforeEach, describe, expect, it, vi } from "vitest";
import { proto } from "@whiskeysockets/baileys";

const mocks = vi.hoisted(() => ({ find: vi.fn(), update: vi.fn() }));
vi.mock("@novachat/database", () => ({ prisma: { whatsAppWebSession: { findFirstOrThrow: mocks.find, updateMany: mocks.update } } }));
vi.mock("../../config/env.js", () => ({ env: { WHATSAPP_SESSION_ENCRYPTION_KEY: "test-only-session-encryption-key-not-for-production" } }));

import { WhatsAppWebAuthStore } from "./whatsapp-web-auth-store.js";
import { decryptSessionState } from "../crypto/session-crypto.js";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.find.mockResolvedValue({ encryptedSessionState: null });
  mocks.update.mockResolvedValue({ count: 1 });
});

describe("durable WhatsApp Web credentials", () => {
  it("keeps the socket credential object current and restores encrypted credentials and Signal keys", async () => {
    const store = await WhatsAppWebAuthStore.create("tenant", "connection");
    const state = store.authenticationState;
    await store.updateCredentials({ registered: true, me: { id: "94771234567@s.whatsapp.net", name: "Test account" } });
    await state.keys.set({ session: { peer: Buffer.from("synthetic-session-key") } });
    expect(state.creds.registered).toBe(true);
    expect(store.authenticationState.creds).toBe(state.creds);
    const encryptedSessionState = mocks.update.mock.lastCall![0].data.encryptedSessionState as string;
    expect(encryptedSessionState).not.toContain("synthetic-session-key");
    mocks.find.mockResolvedValue({ encryptedSessionState });
    const restored = await WhatsAppWebAuthStore.create("tenant", "connection");
    expect(restored.authenticationState.creds.registered).toBe(true);
    expect((await restored.authenticationState.keys.get("session", ["peer"])).peer).toEqual(Buffer.from("synthetic-session-key"));
    expect(mocks.find).toHaveBeenCalledWith({ where: { id: "connection", tenantId: "tenant", deletedAt: null } });
  });

  it("serializes simultaneous snapshots instead of letting a slow older save overwrite newer keys", async () => {
    const store = await WhatsAppWebAuthStore.create("tenant", "connection");
    let finish!: () => void;
    mocks.update.mockImplementationOnce(() => new Promise<{ count: number }>(resolve => { finish = () => resolve({ count: 1 }); }));
    const first = store.updateCredentials({ registered: true });
    const second = store.authenticationState.keys.set({ session: { peer: Buffer.from("latest-key") } });
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    finish();
    await Promise.all([first, second]);
    expect(mocks.update).toHaveBeenCalledTimes(2);
    const latest = decryptSessionState<{ creds: { registered: boolean }; keys: { session: object } }>(mocks.update.mock.lastCall![0].data.encryptedSessionState);
    expect(latest.creds.registered).toBe(true);
    expect(latest.keys.session).toHaveProperty("peer");
  });

  it("retries a failed save when credentials are flushed before reconnect", async () => {
    const store = await WhatsAppWebAuthStore.create("tenant", "connection");
    mocks.update.mockRejectedValueOnce(new Error("Temporary database failure"));
    await expect(store.updateCredentials({ registered: true })).rejects.toThrow("Temporary database failure");
    await store.flush();
    expect(mocks.update).toHaveBeenCalledTimes(2);
    expect(decryptSessionState<{ creds: { registered: boolean } }>(mocks.update.mock.lastCall![0].data.encryptedSessionState).creds.registered).toBe(true);
  });

  it("does not revive credentials after the session was disconnected by another process", async () => {
    const store = await WhatsAppWebAuthStore.create("tenant", "connection");
    mocks.update.mockResolvedValue({ count: 0 });
    await expect(store.updateCredentials({ registered: true })).rejects.toThrow("no longer eligible");
    expect(mocks.update.mock.lastCall![0].where).toEqual({ id: "connection", tenantId: "tenant", deletedAt: null, explicitDisconnect: false });
  });

  it("rejects a stale owner's credential save after a hosting handover", async () => {
    const store = await WhatsAppWebAuthStore.create("tenant", "connection", "old-api-instance");
    const currentOwner = "new-api-instance";
    mocks.update.mockImplementation(async ({ where }) => ({ count: where.connectedInstanceId === currentOwner ? 1 : 0 }));
    await expect(store.updateCredentials({ registered: true })).rejects.toThrow("no longer eligible");
    await store.delete();
    expect(mocks.update.mock.lastCall![0].where.connectedInstanceId).toBe("old-api-instance");
  });

  it("drains pending saves before logout and ignores late credential events", async () => {
    const store = await WhatsAppWebAuthStore.create("tenant", "connection");
    let finish!: () => void;
    mocks.update.mockImplementationOnce(() => new Promise<{ count: number }>(resolve => { finish = () => resolve({ count: 1 }); }));
    const save = store.updateCredentials({ registered: true });
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    const logout = store.delete();
    await store.updateCredentials({ registered: true });
    finish();
    await Promise.all([save, logout]);
    expect(mocks.update).toHaveBeenCalledTimes(2);
    expect(mocks.update.mock.lastCall![0]).toMatchObject({ where: { id: "connection", tenantId: "tenant", deletedAt: null }, data: { encryptedSessionState: null } });
  });

  it("restores app-state sync keys as Baileys protocol objects", async () => {
    const store = await WhatsAppWebAuthStore.create("tenant", "connection");
    await store.authenticationState.keys.set({ "app-state-sync-key": { key: { keyData: Buffer.from("test-sync-key"), timestamp: 1234 } } });
    mocks.find.mockResolvedValue({ encryptedSessionState: mocks.update.mock.lastCall![0].data.encryptedSessionState });
    const restored = await WhatsAppWebAuthStore.create("tenant", "connection");
    const key = (await restored.authenticationState.keys.get("app-state-sync-key", ["key"])).key!;
    expect(key.keyData).toEqual(Buffer.from("test-sync-key"));
    expect(key).toBeInstanceOf(proto.Message.AppStateSyncKeyData);
  });
});
