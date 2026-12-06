// Creates a throwaway PostgreSQL cluster. Never connects to DATABASE_URL from the app's .env.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = resolve(api, "../..");
const bin = process.env.POSTGRES_BIN ?? (process.platform === "win32" ? "C:/Program Files/PostgreSQL/18/bin" : "");
const executable = name => bin ? join(bin, name + (process.platform === "win32" ? ".exe" : "")) : name;
const root = mkdtempSync(join(tmpdir(), "novachat-appointments-test-"));
const data = join(root, "data");
const probe = createServer();
await new Promise((resolve, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", resolve); });
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const url = `postgresql://novachat_test@127.0.0.1:${port}/novachat_test_appointments`;
const environment = { ...process.env, DATABASE_URL: url, NOVACHAT_TEST_DATABASE_URL: url, NODE_ENV: "test", REDIS_URL: "redis://127.0.0.1:1", JWT_SECRET: "isolated-appointments-test-secret-at-least-32-characters" };
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, env: environment, encoding: "utf8", windowsHide: true, timeout: 60_000, maxBuffer: 12 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}
let started = false;
try {
  run(executable("initdb"), ["-D", data, "-U", "novachat_test", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
  // No inherited pipes: Windows postgres would otherwise keep spawnSync's pipe open.
  run(executable("pg_ctl"), ["-D", data, "-l", join(root, "postgres.log"), "-o", `-h 127.0.0.1 -p ${port} -F`, "-w", "start"], { stdio: "ignore" });
  started = true;
  run(executable("createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "novachat_test", "novachat_test_appointments"]);
  // Appointment/notification tables are unchanged. Only the unused RAG embedding type is replaced
  // so this suite can run on stock PostgreSQL without installing pgvector.
  const schema = readFileSync(join(workspace, "packages/database/prisma/schema.prisma"), "utf8")
    .replace(/extensions\s*=\s*\[vector\]/, "").replace('Unsupported("vector(1536)")', "String");
  const schemaFile = join(root, "schema.prisma"); writeFileSync(schemaFile, schema);
  const sql = run(process.execPath, [join(workspace, "packages/database/node_modules/prisma/build/index.js"), "migrate", "diff", "--from-empty", "--to-schema-datamodel", schemaFile, "--script"]);
  const sqlFile = join(root, "schema.sql"); writeFileSync(sqlFile, sql);
  run(executable("psql"), ["-h", "127.0.0.1", "-p", String(port), "-U", "novachat_test", "-d", "novachat_test_appointments", "-v", "ON_ERROR_STOP=1", "-f", sqlFile]);
  const result = spawnSync(process.execPath, [join(api, "node_modules/vitest/vitest.mjs"), "run", "src/integration/appointments.postgres.test.ts"], { cwd: api, env: environment, stdio: "inherit", windowsHide: true });
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error); process.exitCode = 1;
} finally {
  if (started) run(executable("pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { stdio: "ignore" });
  console.log(`Isolated test cluster stopped. Diagnostic files: ${root}`);
}
