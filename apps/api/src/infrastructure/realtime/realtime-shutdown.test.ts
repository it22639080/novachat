import { get, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config/env.js", () => ({ env: { CORS_ORIGIN: "http://localhost:3000" } }));
vi.mock("../auth/token-service.js", () => ({ TokenService: class {} }));
vi.mock("../logger/logger.js", () => ({ logger: { info: vi.fn() } }));
import { closeRealtimeServer, createRealtimeServer } from "./realtime.js";

let server: Server | undefined;
let socket: WebSocket | undefined;
afterEach(async () => {
  socket?.close();
  if (server) await closeRealtimeServer(server, 20);
  server = undefined;
  socket = undefined;
});

async function listen(active: Server) {
  await new Promise<void>(resolve => active.listen(0, "127.0.0.1", resolve));
  return (active.address() as AddressInfo).port;
}

describe("API shutdown with active dashboard connections", () => {
  it("closes an upgraded Engine.IO connection so HTTP shutdown can finish", async () => {
    server = createRealtimeServer((_req, res) => res.end("ok"));
    const port = await listen(server);
    socket = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
    await new Promise<void>((resolve, reject) => {
      socket!.addEventListener("message", () => resolve(), { once: true });
      socket!.addEventListener("error", () => reject(new Error("Test websocket failed")), { once: true });
    });
    const closed = new Promise<void>(resolve => socket!.addEventListener("close", () => resolve(), { once: true }));
    await Promise.all([closeRealtimeServer(server, 50), closed]);
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    expect(server.listening).toBe(false);
  });

  it("bounds HTTP draining when a request never finishes", async () => {
    server = createRealtimeServer((_req, res) => { res.writeHead(200); res.write("pending"); });
    const port = await listen(server);
    const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
      get(`http://127.0.0.1:${port}/slow`, resolve).on("error", reject);
    });
    response.on("error", () => undefined);
    const closed = new Promise<void>(resolve => response.once("close", resolve));
    await Promise.all([closeRealtimeServer(server, 50), closed]);
    expect(server.listening).toBe(false);
    expect(response.destroyed).toBe(true);
  });
});
