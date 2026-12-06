import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { AppError, badRequest } from "../../shared/errors/app-error.js";

const blockedV4 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["168.63.129.16", 32], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]
] as const) blockedV4.addSubnet(address, prefix, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new BlockList();
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  blockedV6.addSubnet(address, prefix, "ipv6");
}

export function isPublicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !blockedV4.check(address, "ipv4");
  // Excludes mapped IPv4, NAT64, link-local, unique-local and transition addresses.
  return family === 6 && globalV6.check(address, "ipv6") && !blockedV6.check(address, "ipv6");
}

const unsafeDestination = () => badRequest("Knowledge sources must use a public HTTP or HTTPS website on port 80 or 443.");
export function publicWebsiteUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw unsafeDestination(); }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      (url.port && !["80", "443"].includes(url.port)) ||
      (isIP(hostname) ? !isPublicAddress(hostname) : !hostname.includes(".") ||
        /(^|\.)(localhost|local|internal|test|invalid|onion)$/.test(hostname) || hostname.endsWith(".home.arpa"))) {
    throw unsafeDestination();
  }
  url.hash = "";
  return url;
}

const timeoutMs = 10_000;
const maxBytes = 2 * 1024 * 1024;
const maxRedirects = 3;

export async function resolveDestination(url: URL, signal: AbortSignal) {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await new Promise<LookupAddress[]>((resolve, reject) => {
    const abort = () => reject(badRequest("Website source timed out."));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) { abort(); return; }
    lookup(hostname, { all: true, verbatim: true }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
  if (!Array.isArray(addresses) || !addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) throw unsafeDestination();
  signal.throwIfAborted();
  return addresses[0]!;
}

export async function validatePublicWebsite(value: string) {
  const url = publicWebsiteUrl(value);
  try {
    await resolveDestination(url, AbortSignal.timeout(timeoutMs));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw badRequest("Could not resolve the public website source.");
  }
  return url;
}

async function requestPage(url: URL, signal: AbortSignal) {
  const destination = await resolveDestination(url, signal);
  return new Promise<{ text?: string; location?: string }>((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
      agent: false,
      signal,
      // Keep the original hostname for Host/TLS, but connect only to the checked IP.
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [destination]);
        else callback(null, destination.address, destination.family);
      },
      headers: { "user-agent": "NovaChatAI-KnowledgeBot/1.0", accept: "text/html, text/plain, application/xhtml+xml", "accept-encoding": "identity" }
    }, (response) => {
      const status = response.statusCode ?? 0;
      const fail = (message: string) => { reject(badRequest(message)); response.destroy(); };
      response.on("error", reject);
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location;
        response.destroy();
        if (!location) reject(badRequest("Website redirect has no destination."));
        else resolve({ location });
        return;
      }
      if (status < 200 || status >= 300) { fail(`Website source returned ${status}.`); return; }
      const contentType = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (!contentType || !["text/html", "text/plain", "application/xhtml+xml"].includes(contentType)) {
        fail("Website source must return HTML or plain text."); return;
      }
      if (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") {
        fail("Compressed website responses are not supported."); return;
      }
      if (Number(response.headers["content-length"]) > maxBytes) { fail("Website source exceeds the 2 MB limit."); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) { fail("Website source exceeds the 2 MB limit."); return; }
        chunks.push(chunk);
      });
      response.on("aborted", () => reject(badRequest("Website response was interrupted.")));
      response.on("end", () => resolve({ text: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end();
  });
}

export async function fetchPublicWebsite(value: string) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    let url = publicWebsiteUrl(value);
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const page = await requestPage(url, signal);
      if (page.text !== undefined) return page.text;
      if (hop === maxRedirects) throw badRequest("Website source has too many redirects.");
      url = publicWebsiteUrl(new URL(page.location!, url).href);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw badRequest(signal.aborted ? "Website source timed out." : "Could not read the public website source.");
  }
  throw badRequest("Could not read the public website source.");
}
