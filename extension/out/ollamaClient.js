"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.streamChat = streamChat;
exports.chatWithTools = chatWithTools;
exports.checkVersion = checkVersion;
/**
 * Streams a chat completion from a local Ollama server, yielding content
 * deltas as they arrive. Ollama's /api/chat responds with newline-delimited
 * JSON (one object per line) when stream: true.
 */
async function* streamChat(endpoint, model, messages, signal) {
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
            let newlineIndex;
            while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
                const line = buffer.slice(0, newlineIndex).trim();
                buffer = buffer.slice(newlineIndex + 1);
                if (!line) {
                    continue;
                }
                const chunk = JSON.parse(line);
                if (chunk.message?.content) {
                    yield chunk.message.content;
                }
                if (chunk.done) {
                    return;
                }
            }
        }
    }
    finally {
        reader.releaseLock();
    }
}
/**
 * Non-streaming chat call that supports tool calling. Ollama only returns
 * tool_calls on a fully-materialized (non-streamed) response.
 */
async function chatWithTools(endpoint, model, messages, tools, signal) {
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
    const data = (await response.json());
    return { content: data.message?.content ?? '', tool_calls: data.message?.tool_calls };
}
async function checkVersion(endpoint) {
    const response = await fetch(`${endpoint}/api/version`);
    if (!response.ok) {
        throw new Error(`Ollama not reachable at ${endpoint} (${response.status})`);
    }
    const data = (await response.json());
    return data.version;
}
//# sourceMappingURL=ollamaClient.js.map