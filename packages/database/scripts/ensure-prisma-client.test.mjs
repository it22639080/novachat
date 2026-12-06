import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensurePrismaClient, generationFingerprint } from "./ensure-prisma-client.mjs";

let directory;
let options;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "novachat-prisma-test-"));
  options = {
    fingerprint: "schema-and-version-a", platform: "win32", getClientDirectory: () => directory, log: vi.fn(),
    generate: vi.fn(() => {
      for (const name of ["package.json", "schema.prisma", "index.js", "index.d.ts", "default.js", "default.d.ts", "query_engine-windows.dll.node"]) {
        writeFileSync(join(directory, name), `test artifact ${name}`);
      }
    })
  };
});
afterEach(() => {
  const target = resolve(directory);
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("novachat-prisma-test-")) {
    throw new Error("Refusing to remove a directory outside the Prisma test fixtures.");
  }
  rmSync(target, { recursive: true, force: true });
});

describe("Prisma startup preparation", () => {
  it("reuses the current client without invoking generation or replacing the DLL", () => {
    expect(ensurePrismaClient(options)).toEqual({ generated: true });
    const stamp = readFileSync(join(directory, ".novachat-prisma-client.json"), "utf8");
    options.generate.mockImplementation(() => { throw new Error("EPERM: DLL is loaded by the worker"); });
    expect(ensurePrismaClient(options)).toEqual({ generated: false });
    expect(options.generate).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(directory, ".novachat-prisma-client.json"), "utf8")).toBe(stamp);
  });

  it("regenerates after the schema/version fingerprint changes", () => {
    ensurePrismaClient(options);
    expect(ensurePrismaClient({ ...options, fingerprint: "schema-and-version-b" })).toEqual({ generated: true });
    expect(options.generate).toHaveBeenCalledTimes(2);
  });

  it.each(["deleted engine", "changed client", "empty types", "invalid stamp"])("does not reuse a damaged client: %s", (problem) => {
    ensurePrismaClient(options);
    if (problem === "deleted engine") rmSync(join(directory, "query_engine-windows.dll.node"));
    if (problem === "changed client") writeFileSync(join(directory, "index.js"), "partial replacement");
    if (problem === "empty types") writeFileSync(join(directory, "index.d.ts"), "");
    if (problem === "invalid stamp") writeFileSync(join(directory, ".novachat-prisma-client.json"), "invalid");
    expect(ensurePrismaClient(options)).toEqual({ generated: true });
    expect(options.generate).toHaveBeenCalledTimes(2);
  });

  it("ignores temporary DLL files from earlier failed Prisma runs", () => {
    ensurePrismaClient(options);
    writeFileSync(join(directory, "query_engine-windows.dll.node.tmp123"), "old failed generation");
    expect(ensurePrismaClient(options)).toEqual({ generated: false });
  });

  it("does not mark a failed generation as current", () => {
    ensurePrismaClient(options);
    const changed = { ...options, fingerprint: "new-schema" };
    options.generate.mockImplementation(() => { throw new Error("EPERM"); });
    expect(() => ensurePrismaClient(changed)).toThrow("EPERM");
    expect(() => ensurePrismaClient(changed)).toThrow("EPERM");
    expect(JSON.parse(readFileSync(join(directory, ".novachat-prisma-client.json"), "utf8")).fingerprint).toBe(options.fingerprint);
  });

  it("honors explicit forced generation", () => {
    ensurePrismaClient(options);
    expect(ensurePrismaClient({ ...options, force: true })).toEqual({ generated: true });
    expect(options.generate).toHaveBeenCalledTimes(2);
  });

  it("includes schema, config, versions, platform and generation overrides in the fingerprint", () => {
    const input = { schema: "model Test {\n}", config: "schema config", clientVersion: "6.19.3", cliVersion: "6.19.3", platform: "win32", architecture: "x64", generationEnv: {} };
    const original = generationFingerprint(input);
    expect(generationFingerprint({ ...input, schema: input.schema.replace(/\n/g, "\r\n") })).toBe(original);
    for (const key of ["schema", "config", "clientVersion", "cliVersion", "platform", "architecture"]) {
      expect(generationFingerprint({ ...input, [key]: `${input[key]}-changed` })).not.toBe(original);
    }
    expect(generationFingerprint({ ...input, generationEnv: { PRISMA_CLIENT_ENGINE_TYPE: "binary" } })).not.toBe(original);
  });
});
