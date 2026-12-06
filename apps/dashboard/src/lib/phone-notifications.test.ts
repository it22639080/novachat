import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const post = vi.hoisted(() => vi.fn());
vi.mock("./api-client", () => ({ apiClient: { post } }));
import { applicationServerKey, disablePhoneNotifications, pushSupported } from "./phone-notifications";
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });
describe("phone notification controls", () => {
  it("does not support insecure phone origins", () => {
    vi.stubGlobal("window", { isSecureContext: false, PushManager: {}, Notification: {} });
    vi.stubGlobal("navigator", { serviceWorker: {} });
    expect(pushSupported()).toBe(false);
  });
  it("decodes a URL-safe application key", () => {
    expect([...new Uint8Array(applicationServerKey("AQID-_8"))]).toEqual([1, 2, 3, 251, 255]);
  });
  it("unsubscribes the browser even if the backend is down during sign-out", async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("navigator", { serviceWorker: { getRegistration: vi.fn().mockResolvedValue({ pushManager: { getSubscription: vi.fn().mockResolvedValue({ endpoint: "https://fcm.googleapis.com/send/test", unsubscribe }) } }) } });
    post.mockRejectedValue(new Error("offline"));
    await expect(disablePhoneNotifications()).rejects.toThrow("offline");
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
describe("notification service worker", () => {
  function worker() {
    const handlers: Record<string, (event: any) => void> = {};
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const openWindow = vi.fn().mockResolvedValue(undefined);
    const self = { location: { origin: "https://dashboard.example.test" }, registration: { showNotification }, clients: { matchAll: vi.fn().mockResolvedValue([]), openWindow }, addEventListener: (name: string, handler: any) => { handlers[name] = handler; } };
    runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), { self, URL });
    return { handlers, showNotification, openWindow };
  }
  it.each(["https://evil.test/steal", "http://[", "/admin/users"])("keeps notification clicks inside the notification page for %s", async url => {
    const { handlers, showNotification } = worker();
    let wait: Promise<unknown> = Promise.resolve();
    handlers.push!({ data: { json: () => ({ url, body: "Customer secret" }) }, waitUntil: (promise: Promise<unknown>) => { wait = promise; } });
    await wait;
    expect(showNotification.mock.calls[0]?.[1]).toMatchObject({ data: { url: "/notifications" }, body: "New workspace activity. Open NovaChat to view your notifications." });
  });
  it("shows a notification even if the payload is malformed", async () => {
    const { handlers, showNotification } = worker();
    handlers.push!({ data: { json: () => { throw new Error("invalid"); } }, waitUntil: () => undefined });
    expect(showNotification).toHaveBeenCalledOnce();
  });
  it("opens the matching workspace notification page when tapped", async () => {
    const { handlers, openWindow } = worker();
    let wait: Promise<unknown> = Promise.resolve();
    handlers.notificationclick!({ notification: { close: vi.fn(), data: { url: "/notifications?workspace=abc" } }, waitUntil: (promise: Promise<unknown>) => { wait = promise; } });
    await wait;
    expect(openWindow).toHaveBeenCalledWith("https://dashboard.example.test/notifications?workspace=abc");
  });
});
