/* global console, process, URL */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const stampName = ".novachat-prisma-client.json";
const stampVersion = 1;
const digest = (value) => createHash("sha256").update(value).digest("hex");

function artifactHashes(directory, platform) {
  const required = ["package.json", "schema.prisma", "index.js", "index.d.ts", "default.js", "default.d.ts"];
  const files = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith(".novachat-") && !/\.tmp\d*$/.test(entry.name))
    .map((entry) => entry.name).sort();
  const hasEngine = platform === "win32"
    ? files.includes("query_engine-windows.dll.node")
    : files.some((name) => /^libquery_engine-.*\.(so|dylib)\.node$/.test(name));
  if (!hasEngine || required.some((name) => !files.includes(name))) {
    throw new Error("Generated Prisma client files or native query engine are missing.");
  }
  return Object.fromEntries(files.map((name) => {
    const contents = readFileSync(join(directory, name));
    if (!contents.length) throw new Error(`Generated Prisma file is empty: ${name}`);
    return [name, digest(contents)];
  }));
}

export function generationFingerprint({ schema, config, clientVersion, cliVersion, platform, architecture, generationEnv }) {
  return digest(JSON.stringify({
    schema: schema.replace(/\r\n/g, "\n"), config: config.replace(/\r\n/g, "\n"),
    clientVersion, cliVersion, platform, architecture, generationEnv
  }));
}

export function ensurePrismaClient({ fingerprint, getClientDirectory, generate, platform = process.platform, force = false, log = console.log }) {
  if (!force) {
    try {
      const directory = getClientDirectory();
      const stamp = JSON.parse(readFileSync(join(directory, stampName), "utf8"));
      if (stamp.version === stampVersion && stamp.fingerprint === fingerprint &&
          JSON.stringify(stamp.artifacts) === JSON.stringify(artifactHashes(directory, platform))) {
        log("Prisma client is current; reusing it without replacing the query engine.");
        return { generated: false };
      }
    } catch {
      // Missing/corrupt cache or client requires a successful generation before reuse.
    }
  }

  log("Preparing Prisma client (schema, configuration, version, or generated files changed).");
  generate();
  const directory = getClientDirectory();
  const artifacts = artifactHashes(directory, platform);
  const temporaryStamp = join(directory, `${stampName}.tmp${process.pid}`);
  writeFileSync(temporaryStamp, JSON.stringify({ version: stampVersion, fingerprint, artifacts }, null, 2));
  renameSync(temporaryStamp, join(directory, stampName));
  return { generated: true };
}

function main() {
  const packageRoot = fileURLToPath(new URL("..", import.meta.url));
  const require = createRequire(join(packageRoot, "package.json"));
  const clientPackagePath = require.resolve("@prisma/client/package.json");
  const cliPackagePath = require.resolve("prisma/package.json");
  const clientPackage = JSON.parse(readFileSync(clientPackagePath, "utf8"));
  const cliPackage = JSON.parse(readFileSync(cliPackagePath, "utf8"));
  const schema = readFileSync(join(packageRoot, "prisma/schema.prisma"), "utf8");
  const configPath = join(packageRoot, "prisma.config.ts");
  const fingerprint = generationFingerprint({
    schema, config: existsSync(configPath) ? readFileSync(configPath, "utf8") : "",
    clientVersion: clientPackage.version, cliVersion: cliPackage.version,
    platform: process.platform, architecture: process.arch,
    // Hash generation overrides; never write their values into the cache/logs.
    generationEnv: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("PRISMA_")).sort())
  });
  ensurePrismaClient({
    fingerprint, force: process.argv.includes("--force"),
    getClientDirectory: () => dirname(require.resolve(".prisma/client/package.json", { paths: [dirname(clientPackagePath)] })),
    generate: () => {
      const bin = typeof cliPackage.bin === "string" ? cliPackage.bin : cliPackage.bin.prisma;
      const result = spawnSync(process.execPath, [resolve(dirname(cliPackagePath), bin), "generate"], {
        cwd: packageRoot, stdio: "inherit", windowsHide: true
      });
      if (result.error) throw result.error;
      if (result.status !== 0) {
        throw new Error("Prisma generation failed. If Windows reports EPERM on query_engine-windows.dll.node, stop this project's API, worker, and Prisma Studio, then run corepack pnpm db:generate. Do not reset your database.");
      }
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (error) {
    console.error(error instanceof Error ? error.message : "Could not prepare Prisma client.");
    process.exitCode = 1;
  }
}
