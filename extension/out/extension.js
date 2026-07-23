"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = __importStar(require("vscode"));
const router_1 = require("./router");
const ollamaClient_1 = require("./ollamaClient");
const registry_1 = require("./providers/registry");
const webviewProvider_1 = require("./webviewProvider");
/** The chat-participant surface (@bank-general / @bank-code) always uses the free local model for its role — full auto-routing to cloud lives in the side panel. */
function localModelForRole(config, role) {
    const local = (0, router_1.modelsForRole)(config.models, role).find((m) => m.tier === 'local');
    if (!local) {
        throw new Error(`No local model configured for role "${role}". Run scripts/setup-local-models.sh.`);
    }
    return local;
}
const SYSTEM_PROMPTS = {
    general: 'You are a helpful assistant for bank staff. Answer clearly and concisely. ' +
        'Do not fabricate figures, policies, or regulations; say when you are unsure.',
    code: 'You are a coding agent operating inside VS Code. Produce correct, minimal, ' +
        'directly-applicable code changes. Prefer concrete diffs/snippets over prose.',
};
function historyToMessages(context, role) {
    const messages = [{ role: 'system', content: SYSTEM_PROMPTS[role] }];
    for (const turn of context.history) {
        if (turn instanceof vscode.ChatRequestTurn) {
            messages.push({ role: 'user', content: turn.prompt });
        }
        else if (turn instanceof vscode.ChatResponseTurn) {
            const text = turn.response
                .map((part) => (part instanceof vscode.ChatResponseMarkdownPart ? part.value.value : ''))
                .join('');
            if (text) {
                messages.push({ role: 'assistant', content: text });
            }
        }
    }
    return messages;
}
const CODE_BLOCK_RE = /```[a-zA-Z0-9_+-]*\n([\s\S]*?)```/g;
/** Returns the single fenced code block's contents, or undefined if there isn't exactly one. */
function extractSoleCodeBlock(markdown) {
    const matches = [...markdown.matchAll(CODE_BLOCK_RE)];
    if (matches.length !== 1) {
        return undefined;
    }
    return matches[0][1].replace(/\n$/, '');
}
function makeHandler(config, role) {
    return async (request, context, stream, token) => {
        let localModel;
        try {
            localModel = localModelForRole(config, role);
        }
        catch (err) {
            stream.markdown(`⚠️ ${String(err instanceof Error ? err.message : err)}`);
            return;
        }
        const endpoint = config.providers.ollama?.endpoint ?? 'http://127.0.0.1:11434';
        const messages = historyToMessages(context, role);
        messages.push({ role: 'user', content: request.prompt });
        const abortController = new AbortController();
        token.onCancellationRequested(() => abortController.abort());
        let fullResponse = '';
        try {
            for await (const delta of (0, ollamaClient_1.streamChat)(endpoint, localModel.model, messages, abortController.signal)) {
                fullResponse += delta;
                stream.markdown(delta);
            }
        }
        catch (err) {
            if (abortController.signal.aborted) {
                return;
            }
            stream.markdown(`⚠️ Local model request failed: ${String(err instanceof Error ? err.message : err)}\n\n` +
                `Make sure Ollama is running and \`${localModel.model}\` has been pulled ` +
                '(see scripts/setup-local-models.sh). For cost-aware routing across local and Claude models, use the Bank Local Models panel instead.');
            return;
        }
        const code = extractSoleCodeBlock(fullResponse);
        if (code) {
            stream.button({
                command: 'bankLocal.applyCodeBlock',
                title: 'Apply to active editor',
                arguments: [code],
            });
        }
    };
}
function activate(context) {
    const config = (0, router_1.loadModelsConfig)();
    const viewProvider = new webviewProvider_1.BankLocalViewProvider(context);
    const view = vscode.window.registerWebviewViewProvider(webviewProvider_1.BankLocalViewProvider.viewType, viewProvider);
    const general = vscode.chat.createChatParticipant('bankLocal.general', makeHandler(config, 'general'));
    const code = vscode.chat.createChatParticipant('bankLocal.code', makeHandler(config, 'code'));
    const checkCommand = vscode.commands.registerCommand('bankLocal.checkModels', async () => {
        const endpoint = config.providers.ollama?.endpoint ?? 'http://127.0.0.1:11434';
        try {
            const version = await (0, ollamaClient_1.checkVersion)(endpoint);
            const roleSummary = config.models.map((m) => `${m.id} (${m.roles.join('/')}) -> ${m.model}`).join(', ');
            vscode.window.showInformationMessage(`Ollama ${version} reachable at ${endpoint}. Configured models: ${roleSummary}`);
        }
        catch (err) {
            vscode.window.showErrorMessage(`Cannot reach Ollama at ${endpoint}: ${String(err instanceof Error ? err.message : err)}. ` +
                'Run scripts/setup-local-models.sh.');
        }
    });
    const setApiKeyCommand = vscode.commands.registerCommand('bankLocal.setAnthropicApiKey', async () => {
        const key = await vscode.window.showInputBox({
            title: 'Claude API Key',
            prompt: 'Paste your Anthropic API key (from console.anthropic.com). Stored in VS Code secret storage, never in a file.',
            password: true,
            ignoreFocusOut: true,
        });
        if (!key) {
            return;
        }
        await context.secrets.store(registry_1.ANTHROPIC_API_KEY_SECRET, key.trim());
        vscode.window.showInformationMessage('Claude API key saved. Cloud models are now available in the Bank Local Models panel.');
    });
    const clearApiKeyCommand = vscode.commands.registerCommand('bankLocal.clearAnthropicApiKey', async () => {
        await context.secrets.delete(registry_1.ANTHROPIC_API_KEY_SECRET);
        vscode.window.showInformationMessage('Claude API key cleared. Cloud models are now unavailable until you set a new key.');
    });
    const applyCommand = vscode.commands.registerCommand('bankLocal.applyCodeBlock', async (code) => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            vscode.window.showWarningMessage('No active editor to apply the code to.');
            return;
        }
        const document = editor.document;
        const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, fullRange, code);
        await vscode.workspace.applyEdit(edit);
    });
    context.subscriptions.push(view, general, code, checkCommand, applyCommand, setApiKeyCommand, clearApiKeyCommand);
}
function deactivate() { }
//# sourceMappingURL=extension.js.map