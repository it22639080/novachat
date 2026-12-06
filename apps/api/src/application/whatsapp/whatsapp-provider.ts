export type WhatsAppProviderType = "META_CLOUD" | "WHATSAPP_WEB_EXPERIMENTAL";

export type ProviderConnectionStatus =
  | "DISCONNECTED"
  | "INITIALIZING"
  | "QR_REQUIRED"
  | "CONNECTING"
  | "CONNECTED"
  | "RECONNECTING"
  | "SESSION_EXPIRED"
  | "AUTH_FAILURE"
  | "ERROR";

export type ProviderSendResult = {
  providerMessageId: string | null;
  rawResponse?: unknown;
};
export type OutboundTemplate = { name: string; languageCode: string; bodyParameters: string[] };
export type OutboundMedia = { type: "image" | "document"; url: string };
export type MediaSendInput = { tenantId: string; connectionId: string; recipient: string; text: string; internalMessageId: string; media: OutboundMedia };

export interface WhatsAppProvider {
  providerType: WhatsAppProviderType;
  sendMedia?(input: MediaSendInput): Promise<ProviderSendResult>;
  sendTemplate?(input: { tenantId: string; connectionId: string; recipient: string; template: OutboundTemplate }): Promise<ProviderSendResult>;

  connect(input: { tenantId: string; connectionId: string; userId?: string }): Promise<void>;

  disconnect(input: {
    tenantId: string;
    connectionId: string;
    deleteSession?: boolean;
  }): Promise<void>;

  reconnect(input: { tenantId: string; connectionId: string; userId?: string }): Promise<void>;

  getStatus(input: { tenantId: string; connectionId: string }): Promise<ProviderConnectionStatus>;

  sendText(input: {
    tenantId: string;
    connectionId: string;
    recipient: string;
    text: string;
    internalMessageId: string;
  }): Promise<ProviderSendResult>;
}
