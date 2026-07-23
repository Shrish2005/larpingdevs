"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildAnalysisMessages = buildAnalysisMessages;
exports.buildFixMessages = buildFixMessages;
/**
 * Hardcoded prompt engine for one demo scenario: the BANK-1010 transfer-limit
 * bug in demo/transferConsole.js. `authorizeTransfer` loops over every
 * transaction and re-checks the same already-true condition each time, so it
 * calls flashError() once per transaction over the limit (10 times, not
 * once) — and never actually rejects the transfer, so the policy isn't even
 * enforced. Two prompts, two models: Claude diagnoses and writes fix
 * instructions, Qwen (local) applies them to produce the patched file.
 */
const BUG_REPORT = 'Copilot chat transcript: "why does authorizeTransfer() flash the error 10 times instead of once?" ' +
    'Symptom: clicking Run fires the red ERROR 10 banner repeatedly for a single transfer attempt, ' +
    'and the transfer is not actually blocked.';
function buildAnalysisMessages(mcpContext, buggyCode) {
    return [
        {
            role: 'system',
            content: 'You are a senior banking-software reviewer. You are given MCP workspace tool output (search results ' +
                'and symbol listing) plus a buggy source file. Diagnose the exact root cause and produce fix instructions ' +
                'for another engineer to apply. Respond in this exact format and nothing else:\n\n' +
                '## Root Cause\n<2-4 sentences>\n\n' +
                '## Fix Instructions\n<numbered, imperative steps describing precisely what the corrected logic must do>\n\n' +
                'Do not include any code in your response — instructions only.',
        },
        {
            role: 'user',
            content: `${BUG_REPORT}\n\n` +
                `${mcpContext}\n\n` +
                '--- demo/transferConsole.js ---\n' +
                '```js\n' +
                `${buggyCode}\n` +
                '```',
        },
    ];
}
function buildFixMessages(fixInstructions, buggyCode) {
    return [
        {
            role: 'system',
            content: 'You are a local coding agent. Apply the given fix instructions to the given file exactly. ' +
                'Respond with ONLY the complete corrected file contents in a single ```js fenced code block — no prose, ' +
                'no explanation, nothing outside the code block.',
        },
        {
            role: 'user',
            content: '--- demo/transferConsole.js (before fix) ---\n' +
                '```js\n' +
                `${buggyCode}\n` +
                '```\n\n' +
                `--- Fix instructions ---\n${fixInstructions}\n\n` +
                'Rewrite the full file with the fix applied.',
        },
    ];
}
//# sourceMappingURL=promptEngine.js.map