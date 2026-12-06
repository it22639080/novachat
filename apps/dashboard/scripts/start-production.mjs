import { access, cp } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const buildDirectory = path.join(appDirectory, ".next");
const standaloneDirectory = path.join(buildDirectory, "standalone", "apps", "dashboard");
const server = path.join(standaloneDirectory, "server.js");

try {
  await access(server);
} catch {
  console.error("Dashboard production build not found. Run corepack pnpm build:dashboard first.");
  process.exit(1);
}

// Next's standalone output excludes these assets; include them for local serving.
await Promise.all([
  cp(path.join(appDirectory, "public"), path.join(standaloneDirectory, "public"), { recursive: true }),
  cp(path.join(buildDirectory, "static"), path.join(standaloneDirectory, ".next", "static"), { recursive: true })
]);

process.env.PORT ??= "3000";
process.env.HOSTNAME ??= "0.0.0.0";
await import(pathToFileURL(server).href);
