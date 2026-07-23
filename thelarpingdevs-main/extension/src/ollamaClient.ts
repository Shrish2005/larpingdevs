export interface ToolCall {
  id?: string;
  function: { name: string; arguments: Record<string, unknown> };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

interface OllamaChatChunk {
  message?: { role: string; content: string; tool_calls?: ToolCall[] };
  done: boolean;
  /** Only present on the final chunk (done: true). Ollama's actual token counts for this call. */
  prompt_eval_count?: number;
  eval_count?: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/**
 * Streams a chat completion from a local Ollama server, yielding content
 * deltas as they arrive. Ollama's /api/chat responds with newline-delimited
 * JSON (one object per line) when stream: true. The generator's final return
 * value carries Ollama's own token counts for the call, when it reported them.
 */
export async function* streamChat(
  endpoint: string,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal
): AsyncGenerator<string, TokenUsage | undefined, undefined> {
  const response = await fetch(`${endpoint}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, stream: true }),
    signal,
  });

  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '');
    throw new Error(`Ollama request failed (${response.status}): ${text || response.statusText}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!line) {
          continue;
        }
        const chunk = JSON.parse(line) as OllamaChatChunk;
        if (chunk.message?.content) {
          yield chunk.message.content;
        }
        if (chunk.done) {
          return chunk.prompt_eval_count !== undefined && chunk.eval_count !== undefined
            ? { inputTokens: chunk.prompt_eval_count, outputTokens: chunk.eval_count }
            : undefined;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Non-streaming chat call that supports tool calling. Ollama only returns
 * tool_calls on a fully-materialized (non-streamed) response.
 */
export async function chatWithTools(
  endpoint: string,
  model: string,
  messages: ChatMessage[],
  tools: unknown[],
  signal: AbortSignal
): Promise<{ content: string; tool_calls?: ToolCall[]; usage?: TokenUsage }> {
  const response = await fetch(`${endpoint}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, tools, stream: false }),
    signal,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Ollama request failed (${response.status}): ${text || response.statusText}`);
  }

  const data = (await response.json()) as OllamaChatChunk;
  const usage =
    data.prompt_eval_count !== undefined && data.eval_count !== undefined
      ? { inputTokens: data.prompt_eval_count, outputTokens: data.eval_count }
      : undefined;
  return { content: data.message?.content ?? '', tool_calls: data.message?.tool_calls, usage };
}

export async function checkVersion(endpoint: string): Promise<string> {
  const response = await fetch(`${endpoint}/api/version`);
  if (!response.ok) {
    throw new Error(`Ollama not reachable at ${endpoint} (${response.status})`);
  }
  const data = (await response.json()) as { version: string };
  return data.version;
}
