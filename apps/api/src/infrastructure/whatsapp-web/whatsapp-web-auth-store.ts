import { Prisma, prisma } from "@novachat/database";
import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap
} from "@whiskeysockets/baileys";
import { decryptSessionState, encryptSessionState } from "../crypto/session-crypto.js";

type StoredSignalKeys = {
  [T in keyof SignalDataTypeMap]?: Record<string, SignalDataTypeMap[T]>;
};

type StoredAuthState = {
  creds: AuthenticationCreds;
  keys: StoredSignalKeys;
};

function encodeState(state: StoredAuthState) {
  return JSON.parse(JSON.stringify(state, BufferJSON.replacer)) as Prisma.InputJsonValue;
}

function decodeState(value: unknown): StoredAuthState {
  return JSON.parse(JSON.stringify(value), BufferJSON.reviver) as StoredAuthState;
}

export class WhatsAppWebAuthStore {
  private state: StoredAuthState;
  private pendingSave: Promise<void> = Promise.resolve();
  private revision = 0;
  private persistedRevision = 0;
  private deleted = false;

  private constructor(
    private readonly tenantId: string,
    private readonly connectionId: string,
    initialState: StoredAuthState,
    private readonly ownerInstanceId?: string
  ) {
    this.state = initialState;
  }

  static async create(tenantId: string, connectionId: string, ownerInstanceId?: string) {
    const session = await prisma.whatsAppWebSession.findFirstOrThrow({
      where: { id: connectionId, tenantId, deletedAt: null }
    });

    const state = session.encryptedSessionState
      ? decodeState(decryptSessionState<unknown>(session.encryptedSessionState))
      : {
          creds: initAuthCreds(),
          keys: {}
        };

    return new WhatsAppWebAuthStore(tenantId, connectionId, state, ownerInstanceId);
  }

  get authenticationState(): AuthenticationState {
    return {
      creds: this.state.creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const bucket = (this.state.keys[type] ?? {}) as Record<string, SignalDataTypeMap[T]>;
          const result: { [id: string]: SignalDataTypeMap[T] } = {};

          for (const id of ids) {
            const value = bucket[id];
            if (value) {
              result[id] = (type === "app-state-sync-key"
                ? proto.Message.AppStateSyncKeyData.fromObject(value)
                : value) as SignalDataTypeMap[T];
            }
          }

          return result;
        },
        set: async (data: SignalDataSet) => {
          if (this.deleted) return;
          for (const [type, values] of Object.entries(data) as Array<
            [keyof SignalDataTypeMap, Record<string, SignalDataTypeMap[keyof SignalDataTypeMap] | null>]
          >) {
            const bucket = (this.state.keys[type] ??= {});
            for (const [id, value] of Object.entries(values)) {
              if (value === null) {
                delete bucket[id];
              } else {
                bucket[id] = value as never;
              }
            }
          }

          await this.save();
        },
        clear: async () => {
          if (this.deleted) return;
          this.state.keys = {};
          await this.save();
        }
      }
    };
  }

  async updateCredentials(update: Partial<AuthenticationCreds>) {
    if (this.deleted) return;
    // Baileys retains this object. Replacing it leaves the live socket with stale credentials.
    Object.assign(this.state.creds, update);
    await this.save();
  }

  async flush() {
    await this.pendingSave.catch(() => undefined);
    if (!this.deleted && this.persistedRevision < this.revision) await this.save();
  }

  async delete() {
    this.deleted = true;
    await this.pendingSave.catch(() => undefined);
    this.state = {
      creds: initAuthCreds(),
      keys: {}
    };
    await prisma.whatsAppWebSession.updateMany({
      where: { id: this.connectionId, tenantId: this.tenantId, deletedAt: null,
        ...(this.ownerInstanceId ? { connectedInstanceId: this.ownerInstanceId } : {}) },
      data: {
        encryptedSessionState: null,
        sessionKeyVersion: 1
      }
    });
  }

  private async save() {
    const revision = ++this.revision;
    const encryptedSessionState = encryptSessionState(encodeState(this.state));
    // Credential and Signal-key events can overlap. Persist snapshots in order so
    // an older, slower write cannot overwrite the latest linked-device state.
    const save = this.pendingSave.catch(() => undefined).then(async () => {
      const saved = await prisma.whatsAppWebSession.updateMany({
        where: { id: this.connectionId, tenantId: this.tenantId, deletedAt: null, explicitDisconnect: false,
          ...(this.ownerInstanceId ? { connectedInstanceId: this.ownerInstanceId } : {}) },
        data: { encryptedSessionState, sessionKeyVersion: 1 }
      });
      if (!saved.count) throw new Error("WhatsApp Web session is no longer eligible for credential updates");
      this.persistedRevision = revision;
    });
    this.pendingSave = save;
    await save;
  }
}
