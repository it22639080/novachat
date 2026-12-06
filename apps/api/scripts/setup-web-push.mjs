import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import webpush from "web-push";

const subject = process.argv[2];
if (!subject || !/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subject)) {
  console.error("Usage: pnpm --filter @novachat/api setup:web-push mailto:YOUR_SUPPORT_EMAIL");
  process.exit(1);
}
const path = fileURLToPath(new URL("../.env", import.meta.url));
let content = existsSync(path) ? readFileSync(path, "utf8") : "";
const keys = ["WEB_PUSH_PUBLIC_KEY", "WEB_PUSH_PRIVATE_KEY", "WEB_PUSH_SUBJECT"];
if (keys.some(key => {
  const value = content.match(new RegExp(`^${key}[ \\t]*=([^\\r\\n]*)`, "m"))?.[1]?.trim();
  return value && value !== '""' && value !== "''" && !value.startsWith("#");
})) {
  console.error("Web Push settings already exist. Existing keys were preserved; review your local backend .env.");
  process.exit(1);
}
const pair = webpush.generateVAPIDKeys();
const values = [pair.publicKey, pair.privateKey, subject];
for (const [index, key] of keys.entries()) {
  const pattern = new RegExp(`^${key}[ \\t]*=.*$`, "gm");
  if (pattern.test(content)) content = content.replace(pattern, `${key}=${values[index]}`);
  else content += `\n${key}=${values[index]}\n`;
}
writeFileSync(path, content, { mode: 0o600 });
console.log("Web Push keys saved privately in apps/api/.env. Restart the API and worker. No keys were printed.");
