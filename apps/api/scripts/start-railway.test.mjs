import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));

let children;
let signals;
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  children = [];
  signals = new Map();
  mocks.spawn.mockReset();
  mocks.spawn.mockImplementation(() => {
    const child = new EventEmitter();
    child.killed = false;
    child.kill = vi.fn(() => { child.killed = true; return true; });
    children.push(child);
    return child;
  });
  const originalOn = process.on.bind(process);
  vi.spyOn(process, "on").mockImplementation((event, handler) => {
    if (event === "SIGINT" || event === "SIGTERM") { signals.set(event, handler); return process; }
    return originalOn(event, handler);
  });
  vi.spyOn(process, "exit").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await import("./start-railway.mjs");
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("hosted API and worker supervisor", () => {
  it("exits unsuccessfully when a child unexpectedly exits successfully, so the host can restart it", async () => {
    children[0].emit("exit", 0, null);
    expect(children[1].kill).toHaveBeenCalledWith("SIGTERM");
    children[1].emit("exit", 0, null);
    await vi.advanceTimersByTimeAsync(100);
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it("force stops a child that received SIGTERM but did not actually exit", async () => {
    signals.get("SIGTERM")();
    expect(children[0].killed).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    for (const child of children) expect(child.kill).toHaveBeenLastCalledWith("SIGKILL");
  });

  it("does not wait forever for a process that failed to spawn", async () => {
    children[0].emit("error", new Error("Could not spawn"));
    children[1].emit("exit", 0, null);
    await vi.advanceTimersByTimeAsync(100);
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it("keeps deliberate hosting shutdown successful and lets children drain first", async () => {
    signals.get("SIGTERM")();
    expect(process.exit).not.toHaveBeenCalled();
    children[0].emit("exit", 0, null);
    children[1].emit("exit", 0, null);
    await vi.advanceTimersByTimeAsync(100);
    expect(process.exit).toHaveBeenCalledWith(0);
  });
});
