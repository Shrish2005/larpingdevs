import * as ollama from '../ollamaClient';
import { ToolDefinition } from '../tools';
import { ChatMessage, ChatProvider, ProviderChatResult, TokenUsage, withStatusTimeout } from './types';

/** Adapts the existing Ollama HTTP client to the shared ChatProvider surface. Zero marginal cost. */
export class OllamaProvider implements ChatProvider {
  constructor(private readonly endpoint: string) {}

  streamChat(
    model: string,
    messages: ChatMessage[],
    signal: AbortSignal
  ): AsyncGenerator<string, TokenUsage | undefined, undefined> {
    return ollama.streamChat(this.endpoint, model, messages, signal);
  }

  async chatWithTools(
    model: string,
    messages: ChatMessage[],
    tools: ToolDefinition[],
    signal: AbortSignal
  ): Promise<ProviderChatResult> {
    const result = await ollama.chatWithTools(this.endpoint, model, messages, tools, signal);
    return { content: result.content, tool_calls: result.tool_calls, usage: result.usage };
  }

  async checkStatus(): Promise<{ ok: boolean; detail: string }> {
    return withStatusTimeout(async () => {
      try {
        const version = await ollama.checkVersion(this.endpoint);
        return { ok: true, detail: `Ollama ${version} at ${this.endpoint}` };
      } catch (err) {
        return { ok: false, detail: String(err instanceof Error ? err.message : err) };
      }
    }, `Ollama at ${this.endpoint}`);
  }
}
