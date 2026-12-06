import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:http", () => ({ request: mocks.request }));
vi.mock("node:https", () => ({ request: mocks.request }));
import { fetchPublicWebsite, isPublicAddress, validatePublicWebsite } from "./public-website.js";
import { fetchPublicAttachment } from "./public-attachment.js";

type Page = { status?: number; headers?: Record<string, string>; chunks?: Buffer[] };
let pages: Page[];
beforeEach(() => {
  vi.resetAllMocks();
  pages = [{}];
  mocks.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  mocks.request.mockImplementation((_url, options, callback) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void };
    req.end = () => queueMicrotask(() => {
      const page = pages.shift() ?? {};
      const response = Readable.from(page.chunks ?? [Buffer.from("<p>Public website</p>")]);
      Object.assign(response, { statusCode: page.status ?? 200, headers: { "content-type": "text/html", ...page.headers } });
      callback(response);
    });
    options.signal.addEventListener("abort", () => req.emit("error", new Error("aborted")), { once: true });
    return req;
  });
});
afterEach(() => vi.restoreAllMocks());

describe("public attachments", () => {
  it("downloads a bounded PDF with a pinned public address", async () => {
    pages = [{ chunks: [Buffer.from("%PDF-1.7 content")], headers: { "content-type": "application/pdf" } }];
    const result = await fetchPublicAttachment("https://example.com/doc.pdf", "document");
    expect(result.mimeType).toBe("application/pdf"); expect(result.data.toString()).toBe("%PDF-1.7 content");
    const options = mocks.request.mock.calls[0]![1]; const callback = vi.fn();
    options.lookup("example.com", {}, callback); expect(callback).toHaveBeenCalledWith(null, "93.184.216.34", 4);
  });
  it.each(["http://example.com/file", "https://127.0.0.1/file", "https://169.254.169.254/file", "file:///private.pdf"])("rejects unsafe attachment %s", async url => {
    await expect(fetchPublicAttachment(url, "document")).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it("rejects a redirect whose DNS changes to a private address", async () => {
    pages = [{ status: 302, headers: { location: "/private.pdf" } }];
    mocks.lookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]).mockResolvedValueOnce([{ address: "10.0.0.1", family: 4 }]);
    await expect(fetchPublicAttachment("https://example.com/doc.pdf", "document")).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });
  it("rejects HTML disguised as a PDF", async () => {
    pages = [{ chunks: [Buffer.from("<html>login</html>")], headers: { "content-type": "application/pdf" } }];
    await expect(fetchPublicAttachment("https://example.com/doc.pdf", "document")).rejects.toThrow("PDF");
  });
  it("rejects oversized streamed content even without content-length", async () => {
    pages = [{ chunks: [Buffer.alloc(6 * 1024 * 1024)] }];
    await expect(fetchPublicAttachment("https://example.com/image.png", "image")).rejects.toThrow("size limit");
  });
  it("rejects compressed responses and redirect loops", async () => {
    pages = [{ headers: { "content-encoding": "gzip" } }];
    await expect(fetchPublicAttachment("https://example.com/doc.pdf", "document")).rejects.toThrow("Compressed");
    pages = Array.from({ length: 4 }, () => ({ status: 302, headers: { location: "/next.pdf" } }));
    await expect(fetchPublicAttachment("https://example.com/doc.pdf", "document")).rejects.toThrow("redirects");
  });
});

describe("public website imports", () => {
  it.each([
    "http://localhost/", "http://api/", "http://service.local/", "http://internal.home.arpa/",
    "http://127.0.0.1/", "http://2130706433/", "http://0x7f000001/", "http://0177.0.0.1/",
    "http://0.0.0.0/", "http://10.1.2.3/", "http://172.16.0.1/", "http://192.168.1.1/",
    "http://169.254.169.254/", "http://100.100.100.200/", "http://198.18.0.1/", "http://224.0.0.1/",
    "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://[fc00::1]/", "http://[fe80::1]/",
    "http://[64:ff9b::7f00:1]/", "http://[2002:7f00:1::]/", "file:///etc/passwd", "ftp://example.com/",
    "https://user:password@example.com/", "http://example.com:6379/"
  ])("rejects unsafe URL %s without any connection", async (url) => {
    await expect(fetchPublicWebsite(url)).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each(["127.0.0.1", "10.0.0.1", "::1", "::ffff:10.0.0.1", "fd00::1"])("rejects mixed public/private DNS answers: %s", async (address) => {
    mocks.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }, { address, family: address.includes(":") ? 6 : 4 }]);
    await expect(validatePublicWebsite("https://example.com/")).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("connects only to the validated IP while retaining the hostname for Host/TLS", async () => {
    mocks.lookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]).mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    await expect(fetchPublicWebsite("https://example.com/pricing")).resolves.toContain("Public website");
    const [url, options] = mocks.request.mock.calls[0]!;
    expect(url.hostname).toBe("example.com");
    expect(options.agent).toBe(false);
    const callback = vi.fn();
    options.lookup("example.com", {}, callback);
    expect(callback).toHaveBeenCalledWith(null, "93.184.216.34", 4);
    options.lookup("example.com", { all: true }, callback);
    expect(callback).toHaveBeenLastCalledWith(null, [{ address: "93.184.216.34", family: 4 }]);
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
  });

  it("supports public IPv6 and rejects reserved IPv6", () => {
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
    expect(isPublicAddress("2001:4860:4860::8888")).toBe(true);
    expect(isPublicAddress("2001:db8::1")).toBe(false);
    expect(isPublicAddress("3fff::1")).toBe(false);
  });

  it.each(["http://127.0.0.1/admin", "http://169.254.169.254/", "file:///etc/passwd"])("blocks redirects to %s", async (location) => {
    pages = [{ status: 302, headers: { location } }];
    await expect(fetchPublicWebsite("https://example.com/")).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("rechecks DNS for a same-host redirect before the next connection", async () => {
    pages = [{ status: 301, headers: { location: "/new" } }];
    mocks.lookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]).mockResolvedValueOnce([{ address: "10.0.0.1", family: 4 }]);
    await expect(fetchPublicWebsite("https://example.com/")).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("follows bounded relative redirects to public pages", async () => {
    pages = [{ status: 302, headers: { location: "/pricing" } }, {}];
    await expect(fetchPublicWebsite("https://example.com/")).resolves.toContain("Public website");
    expect(mocks.request.mock.calls[1]![0].pathname).toBe("/pricing");
  });

  it("stops redirect loops", async () => {
    pages = Array.from({ length: 5 }, () => ({ status: 302, headers: { location: "/again" } }));
    await expect(fetchPublicWebsite("https://example.com/")).rejects.toThrow("too many redirects");
    expect(mocks.request).toHaveBeenCalledTimes(4);
  });

  it.each([
    { headers: { "content-type": "application/octet-stream" } },
    { headers: { "content-encoding": "gzip" } },
    { headers: { "content-length": String(2 * 1024 * 1024 + 1) } },
    { chunks: [Buffer.alloc(1024 * 1024), Buffer.alloc(1024 * 1024 + 1)] },
    { status: 500 }
  ])("rejects unsupported or excessive responses", async (page) => {
    pages = [page];
    await expect(fetchPublicWebsite("https://example.com/")).rejects.toMatchObject({ statusCode: 400 });
  });

  it("bounds DNS resolution time and never connects after a late DNS answer", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    let finish!: (value: unknown) => void;
    mocks.lookup.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const result = fetchPublicWebsite("https://example.com/");
    controller.abort();
    await expect(result).rejects.toThrow("timed out");
    finish([{ address: "93.184.216.34", family: 4 }]);
    await Promise.resolve();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
