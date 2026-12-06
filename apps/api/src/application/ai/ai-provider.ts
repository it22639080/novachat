export type AiChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_call_id?: string;
  tool_calls?: AiToolCall[];
};

export type AiToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type AiToolDefinition = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };

export type AiGenerateInput = {
  model: string;
  temperature: number;
  messages: AiChatMessage[];
  tools?: AiToolDefinition[];
};

export type AiGenerateResult = {
  text: string;
  promptTokens: number;
  outputTokens: number;
  confidence: number;
  toolCalls?: AiToolCall[];
};

export interface AiProviderClient {
  generateReply(input: AiGenerateInput): Promise<AiGenerateResult>;
}
