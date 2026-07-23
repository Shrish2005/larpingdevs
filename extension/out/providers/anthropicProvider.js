"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AnthropicProvider = void 0;
const sdk_1 = __importDefault(require("@anthropic-ai/sdk"));
const types_1 = require("./types");
const MAX_TOKENS = 4096;
function toAnthropicRequest(messages) {
    let system;
    const out = [];
    for (const m of messages) {
        if (m.role === 'system') {
            system = system ? `${system}\n${m.content}` : m.content;
            continue;
        }
        if (m.role === 'tool') {
            out.push({
                role: 'user',
                content: [{ type: 'tool_result', tool_use_id: m.tool_call_id ?? '', content: m.content }],
            });
            continue;
        }
        if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
            const blocks = [];
            if (m.content) {
                blocks.push({ type: 'text', text: m.content });
            }
            for (const call of m.tool_calls) {
                blocks.push({
                    type: 'tool_use',
                    id: call.id ?? call.function.name,
                    name: call.function.name,
                    input: call.function.arguments,
                });
            }
            out.push({ role: 'assistant', content: blocks });
            continue;
        }
        out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content });
    }
    return { system, messages: out };
}
function toAnthropicTools(tools) {
    return tools.map((t) => ({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters,
    }));
}
/**
 * Cloud escalation tier: routed to only when the local model can't handle a
 * task (see taskRouter.ts), so cost is incurred deliberately, not by default.
 */
class AnthropicProvider {
    client;
    constructor(apiKey) {
        this.client = new sdk_1.default({ apiKey });
    }
    async *streamChat(model, messages, signal) {
        const { system, messages: anthMessages } = toAnthropicRequest(messages);
        const stream = this.client.messages.stream({ model, max_tokens: MAX_TOKENS, system, messages: anthMessages }, { signal });
        for await (const event of stream) {
            if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
                yield event.delta.text;
            }
        }
    }
    async chatWithTools(model, messages, tools, signal) {
        const { system, messages: anthMessages } = toAnthropicRequest(messages);
        const response = await this.client.messages.create({
            model,
            max_tokens: MAX_TOKENS,
            system,
            messages: anthMessages,
            tools: tools.length > 0 ? toAnthropicTools(tools) : undefined,
        }, { signal });
        let content = '';
        const tool_calls = [];
        for (const block of response.content) {
            if (block.type === 'text') {
                content += block.text;
            }
            else if (block.type === 'tool_use') {
                tool_calls.push({ id: block.id, function: { name: block.name, arguments: block.input } });
            }
        }
        return {
            content,
            tool_calls: tool_calls.length > 0 ? tool_calls : undefined,
            usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens },
        };
    }
    async checkStatus() {
        return (0, types_1.withStatusTimeout)(async () => {
            try {
                const model = await this.client.models.list({ limit: 1 });
                return { ok: true, detail: `Claude API reachable (${model.data.length > 0 ? model.data[0].id : 'no models listed'})` };
            }
            catch (err) {
                return { ok: false, detail: String(err instanceof Error ? err.message : err) };
            }
        }, 'Claude API');
    }
}
exports.AnthropicProvider = AnthropicProvider;
//# sourceMappingURL=anthropicProvider.js.map