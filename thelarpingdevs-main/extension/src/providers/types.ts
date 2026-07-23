import { ChatMessage, ToolCall, TokenUsage } from '../ollamaClient';
import { ToolDefinition } from '../tools';

export { ChatMessage, ToolCall, TokenUsage };

export interface ProviderChatResult {
  content: string;
  tool_calls?: ToolCall[];
  /** Token usage for this call, when the provider reports it (used for cost tracking). */
  usage?: { inputTokens: number; outputTokens: number };
}

/**
 * Common surface every model backend implements, so the router and UI can
 * talk to Ollama, Claude, or any future endpoint identically. Onboarding a
 * new backend means writing one class against this interface and adding a
 * "type" entry to models.config.json — nothing else in the extension changes.
 */
export interface ChatProvider {
  /** The generator's final return value carries token usage for the call, when the provider reports it. */
  streamChat(
    model: string,
    messages: ChatMessage[],
    signal: AbortSignal
  ): AsyncGenerator<string, TokenUsage | undefined, undefined>;
  chatWithTools(
    model: string,
    messages: ChatMessage[],
    tools: ToolDefinition[],
    signal: AbortSignal
  ): Promise<ProviderChatResult>;
  checkStatus(): Promise<{ ok: boolean; detail: string }>;
}

const STATUS_CHECK_TIMEOUT_MS = 4000;

/**
 * Bounds a status probe so an unreachable or silently-dropping endpoint
 * (wrong host, firewall black-holing the connection, etc.) reports
 * "unreachable" within a few seconds instead of hanging the whole panel.
 */
export async function withStatusTimeout(
  probe: () => Promise<{ ok: boolean; detail: string }>,
  label: string
): Promise<{ ok: boolean; detail: string }> {
  return Promise.race([
    probe(),
    new Promise<{ ok: boolean; detail: string }>((resolve) =>
      setTimeout(() => resolve({ ok: false, detail: `${label} timed out after ${STATUS_CHECK_TIMEOUT_MS}ms` }), STATUS_CHECK_TIMEOUT_MS)
    ),
  ]);
}
