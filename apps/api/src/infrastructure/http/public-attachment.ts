import { request } from "node:https";
import { AppError, badRequest } from "../../shared/errors/app-error.js";
import { publicWebsiteUrl, resolveDestination } from "./public-website.js";

export function attachmentUrl(value: string) {
  const url = publicWebsiteUrl(value);
  if (url.protocol !== "https:") throw badRequest("Attachments must use a public HTTPS URL.");
  return url;
}

export function attachmentMime(data: Buffer, type: "image" | "document") {
  if (type === "document" && data.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  if (type === "image" && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (type === "image" && data[0] === 255 && data[1] === 216 && data[2] === 255) return "image/jpeg";
  throw badRequest(type === "image" ? "Use a JPEG or PNG image." : "Use a PDF document.");
}

export async function fetchPublicAttachment(value: string, type: "image" | "document") {
  const signal = AbortSignal.timeout(15_000);
  const maxBytes = (type === "image" ? 5 : 10) * 1024 * 1024;
  try {
    let url = attachmentUrl(value);
    for (let hop = 0; hop <= 3; hop++) {
      const destination = await resolveDestination(url, signal);
      const result = await new Promise<{ data?: Buffer; location?: string }>((resolve, reject) => {
        const req = request(url, { agent: false, signal,
          lookup: (_host, options, callback) => options.all ? callback(null, [destination]) : callback(null, destination.address, destination.family),
          headers: { "accept-encoding": "identity", "user-agent": "NovaChatAI-Attachments/1.0" }
        }, response => {
          const fail = (message: string) => { reject(badRequest(message)); response.destroy(); };
          response.on("error", reject);
          if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
            const location = response.headers.location;
            response.destroy();
            if (location) resolve({ location }); else reject(badRequest("Attachment redirect has no destination."));
            return;
          }
          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) { fail("Attachment URL could not be downloaded."); return; }
          if (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") { fail("Compressed attachments are not supported."); return; }
          if (Number(response.headers["content-length"]) > maxBytes) { fail("Attachment exceeds the size limit."); return; }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) { fail("Attachment exceeds the size limit."); return; }
            chunks.push(chunk);
          });
          response.on("aborted", () => reject(badRequest("Attachment download was interrupted.")));
          response.on("end", () => resolve({ data: Buffer.concat(chunks) }));
        });
        req.on("error", reject);
        req.end();
      });
      if (result.data) return { data: result.data, mimeType: attachmentMime(result.data, type), url: url.href };
      if (hop === 3) throw badRequest("Attachment has too many redirects.");
      url = attachmentUrl(new URL(result.location!, url).href);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw badRequest(signal.aborted ? "Attachment download timed out." : "Could not download this public attachment.");
  }
  throw badRequest("Could not download this attachment.");
}
