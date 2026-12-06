import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, apiClient, SESSION_REFRESH_EVENT } from "./api-client";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const success = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data }), { status: 200 });
const unauthorized = () =>
  new Response(
    JSON.stringify({ success: false, error: { code: "UNAUTHORIZED", message: "Expired" } }),
    { status: 401 }
  );

describe("API session refresh", () => {
  it("shares one refresh among simultaneous expired requests and retries both", async () => {
    const seen = new Map<string, number>();
    let refreshes = 0;
    let releaseRefresh: () => void = () => {};
    const waitForRefresh = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const browser = new EventTarget();
    const refreshed = vi.fn();
    browser.addEventListener(SESSION_REFRESH_EVENT, refreshed);
    vi.stubGlobal("window", browser);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const path = new URL(url).pathname;
        if (path.endsWith("/auth/refresh")) {
          refreshes++;
          await waitForRefresh;
          return success({ activeTenant: { id: "selected-tenant" } });
        }
        const count = (seen.get(path) ?? 0) + 1;
        seen.set(path, count);
        return count === 1 ? unauthorized() : success({ path });
      })
    );
    const customers = apiClient.get("/customers");
    const inbox = apiClient.get("/inbox/conversations");
    await vi.waitFor(() => expect(refreshes).toBe(1));
    releaseRefresh();
    await expect(Promise.all([customers, inbox])).resolves.toHaveLength(2);
    expect(refreshes).toBe(1);
    expect([...seen.values()]).toEqual([2, 2]);
    expect(refreshed).toHaveBeenCalledOnce();
  });
  it("does not retry protected operations when refresh fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.fn(async () => unauthorized());
    vi.stubGlobal("fetch", fetch);
    await expect(apiClient.get("/customers")).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("handled API failures", () => {
  it("does not send cookies or refresh a session for anonymous storefront requests", async () => {
    const fetch = vi.fn(async () => unauthorized());
    vi.stubGlobal("fetch", fetch);
    await expect(apiClient.get("/public/businesses/shop", { anonymous: true })).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledOnce();
    expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].credentials).toBe("omit");
  });
  it.each([
    [
      400,
      "VALIDATION_ERROR",
      "Validation failed",
      { fieldErrors: { password: ["Password must include a symbol."] } }
    ],
    [409, "CONFLICT", "An account with this email already exists", undefined],
    [429, "RATE_LIMITED", "Please try again later", undefined],
    [503, "DATABASE_UNAVAILABLE", "Database unavailable", undefined]
  ])(
    "keeps registration HTTP %s errors available to the form without logging private response bodies",
    async (status, code, message, details) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const fetch = vi.fn(
        async () =>
          new Response(JSON.stringify({ success: false, error: { code, message, details } }), {
            status: Number(status)
          })
      );
      vi.stubGlobal("fetch", fetch);
      await expect(
        apiClient.post("/auth/register", { email: "owner@example.test" })
      ).rejects.toMatchObject({ name: "ApiClientError", status, code, message, details });
      expect(fetch).toHaveBeenCalledOnce();
      expect(log).not.toHaveBeenCalled();
    }
  );

  it.each([
    "",
    "<html>upstream secret detail</html>",
    '{"success":false}',
    '{"success":false,"error":{}}'
  ])(
    "handles malformed server failures without crashing or exposing the response: %s",
    async (body) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(body, { status: 502 }))
      );
      await expect(apiClient.post("/auth/register", {})).rejects.toMatchObject({
        status: 502,
        code: "HTTP_ERROR"
      });
      await expect(apiClient.post("/auth/register", {})).rejects.not.toThrow(
        "upstream secret detail"
      );
    }
  );

  it("rejects a malformed success envelope instead of treating registration as successful", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"success":true}', { status: 200 }))
    );
    await expect(apiClient.post("/auth/register", {})).rejects.toMatchObject({
      code: "INVALID_RESPONSE"
    });
  });

  it("rejects application failures even when the HTTP status is 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            '{"success":false,"error":{"code":"FAILED","message":"Could not create workspace"}}'
          )
      )
    );
    await expect(apiClient.post("/auth/register", {})).rejects.toThrow(
      "Could not create workspace"
    );
  });

  it("explains network failures without printing request details", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );
    await expect(apiClient.post("/auth/register", {})).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
      message: expect.stringContaining("API is running")
    });
  });

  it.each(["/auth/register", "/auth/verify-email", "/auth/resend-verification"])(
    "does not rotate the session for public auth errors at %s",
    async (path) => {
      const fetch = vi.fn(async () => unauthorized());
      vi.stubGlobal("fetch", fetch);
      await expect(apiClient.post(path, {})).rejects.toBeInstanceOf(ApiClientError);
      expect(fetch).toHaveBeenCalledOnce();
    }
  );

  it("passes explicit tenant and cancellation state to the dashboard request", async () => {
    const fetch = vi.fn(async () => success({ totals: {} }));
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    await apiClient.get("/dashboard/overview", {
      tenantId: "tenant-two",
      signal: controller.signal
    });
    const options = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(new Headers(options.headers).get("x-tenant-id")).toBe("tenant-two");
    expect(options.signal).toBe(controller.signal);
    expect(options.credentials).toBe("include");
  });

  it("preserves cancellation instead of showing a network error", async () => {
    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw controller.signal.reason;
      })
    );
    await expect(
      apiClient.get("/dashboard/overview", { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
