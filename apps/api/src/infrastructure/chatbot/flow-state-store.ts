import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chatbotRuntimeStateSchema, type ChatbotRuntimeState } from "@novachat/shared-types";
import { redisConnection } from "../redis/redis.js";
import { conflict } from "../../shared/errors/app-error.js";

// Redis is shared by API instances; a conversation survives process restarts for seven idle days.
const idleSeconds = 7 * 24 * 60 * 60;

export class FlowStateStore {
  private key(tenantId: string, conversationId: string) {
    return `chatbot:flow:${tenantId}:${conversationId}`;
  }

  async load(tenantId: string, conversationId: string): Promise<ChatbotRuntimeState | null> {
    const value = await redisConnection.get(this.key(tenantId, conversationId));
    if (!value) return null;
    try {
      return chatbotRuntimeStateSchema.parse(JSON.parse(value));
    } catch {
      return null;
    }
  }

  async save(tenantId: string, conversationId: string, state: ChatbotRuntimeState | null) {
    const key = this.key(tenantId, conversationId);
    if (state) await redisConnection.set(key, JSON.stringify(state), "EX", idleSeconds);
    else await redisConnection.del(key);
  }

  async withLock<T>(tenantId: string, conversationId: string, run: () => Promise<T>, leaseSeconds = 30): Promise<T> {
    const key = `${this.key(tenantId, conversationId)}:lock`;
    const token = randomUUID();
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await redisConnection.set(key, token, "EX", leaseSeconds, "NX")) {
        try {
          return await run();
        } finally {
          await redisConnection.eval(
            'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
            1, key, token
          );
        }
      }
      await delay(100);
    }
    throw conflict("A chatbot reply is already being processed. Please retry.");
  }
}
