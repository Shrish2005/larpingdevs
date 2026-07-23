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
exports.BankLocalViewProvider = void 0;
const vscode = __importStar(require("vscode"));
const taskRouter_1 = require("./taskRouter");
const costTracker_1 = require("./costTracker");
const registry_1 = require("./providers/registry");
const router_1 = require("./router");
const tools_1 = require("./tools");
const context_1 = require("./context");
const TOOL_NAMES = new Set(tools_1.TOOL_DEFINITIONS.map((t) => t.function.name));
/**
 * Small/local models often don't use Ollama's native tool_calls field and
 * instead just write the call as JSON text in their content (e.g. wrapped in
 * a ```json fence, or bare). This recovers a usable ToolCall from that text
 * so the agent loop still executes it, instead of treating the raw JSON as
 * the model's final answer.
 */
function parseFallbackToolCalls(content) {
    const fenceMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    const jsonText = fenceMatch ? fenceMatch[1].trim() : undefined;
    const braceStart = content.indexOf('{');
    const braceEnd = content.lastIndexOf('}');
    const bareText = braceStart !== -1 && braceEnd > braceStart ? content.slice(braceStart, braceEnd + 1) : undefined;
    const candidate = jsonText ?? bareText;
    if (!candidate) {
        return undefined;
    }
    let parsed;
    try {
        parsed = JSON.parse(candidate);
    }
    catch {
        return undefined;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const calls = [];
    for (const item of items) {
        if (item && typeof item === 'object') {
            const obj = item;
            const name = typeof obj.name === 'string' ? obj.name : typeof obj.tool === 'string' ? obj.tool : undefined;
            const args = (obj.arguments ?? obj.parameters ?? {});
            if (name && TOOL_NAMES.has(name)) {
                calls.push({ function: { name, arguments: args } });
            }
        }
    }
    if (calls.length === 0) {
        return undefined;
    }
    const remainder = (fenceMatch ? content.replace(fenceMatch[0], '') : content.replace(candidate, '')).trim();
    return { calls, remainder };
}
const SYSTEM_PROMPTS = {
    general: 'You are a helpful assistant for bank staff. Answer clearly and concisely. ' +
        'Do not fabricate figures, policies, or regulations; say when you are unsure.',
    code: 'You are a coding agent operating inside VS Code with direct access to the open workspace via 10 tools: ' +
        'list_files, read_file, search_code, edit_file, write_file, delete_file, run_command, run_tests, ask_planner, ' +
        'and mark_task_done. When asked to fix a bug, do not guess — first call search_code with keywords from the ' +
        'error message, stack trace, or symptom (e.g. "TypeError, handleSubmit, null pointer") to locate the relevant ' +
        'files, then read_file to see the exact current text around the bug before editing. To fix the bug, call ' +
        'edit_file with the exact broken snippet as old_content (copied verbatim from read_file, matching whitespace) ' +
        'and the fix as new_content — this is strongly preferred over write_file for existing files, since it changes ' +
        'only what is broken. Only use write_file when creating a brand-new file or intentionally replacing an entire ' +
        'file; use delete_file for cleanup. Use run_tests to verify a fix before declaring it done, and run_command ' +
        'only for things no other tool covers (it prompts the user for approval, so expect it to be rejected if ' +
        'unnecessary). Call ask_planner only when the task genuinely needs more reasoning or context than you can ' +
        'provide — not as a first resort. Call exactly one tool at a time and wait for its result before deciding the ' +
        'next step. Keep edits minimal and directly relevant to the request. Once the requested change is complete ' +
        '(verified with run_tests if applicable), call mark_task_done with a brief summary instead of trailing off.',
};
const MAX_AGENT_ITERATIONS = 12;
const MAX_TOOL_RESULT_CHARS = 4000;
const SESSIONS_KEY = 'bankLocal.sessions';
const MAX_STORED_SESSIONS = 100;
const CODE_BLOCK_RE = /```[a-zA-Z0-9_+-]*\n([\s\S]*?)```/g;
/** Returns the single fenced code block's contents, or undefined if there isn't exactly one. */
function extractSoleCodeBlock(markdown) {
    const matches = [...markdown.matchAll(CODE_BLOCK_RE)];
    if (matches.length !== 1) {
        return undefined;
    }
    return matches[0][1].replace(/\n$/, '');
}
function makeSessionId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
function createSession(role) {
    const now = Date.now();
    return {
        id: makeSessionId(),
        role,
        title: 'New chat',
        createdAt: now,
        updatedAt: now,
        modelHistory: [],
        displayLog: [],
        selectedModelId: taskRouter_1.AUTO_MODEL_ID,
        localFailureCount: 0,
    };
}
function modelOptions(models, role) {
    return [
        { id: taskRouter_1.AUTO_MODEL_ID, label: 'Auto (cheapest that can do the job)', tier: 'auto' },
        ...(0, router_1.modelsForRole)(models, role).map((m) => ({ id: m.id, label: m.label, tier: m.tier })),
    ];
}
/**
 * Sessions are tabs: each has its own id, message log, and abort controller,
 * so switching the active tab never blocks or cancels a request already in
 * flight on another tab — that request keeps streaming into its own session
 * in the background and the tab shows a spinner until it lands.
 */
class BankLocalViewProvider {
    context;
    static viewType = 'bankLocal.panel';
    view;
    config;
    providers = {};
    providersReady;
    costTracker;
    openSessions;
    activeSessionId;
    abortControllers = new Map();
    constructor(context) {
        this.context = context;
        this.config = (0, router_1.loadModelsConfig)();
        this.costTracker = new costTracker_1.CostTracker(context);
        const general = createSession('general');
        const code = createSession('code');
        this.openSessions = { general: [general], code: [code] };
        this.activeSessionId = { general: general.id, code: code.id };
        this.providersReady = this.reloadProviders();
        context.secrets.onDidChange((e) => {
            if (e.key.startsWith('bankLocal.')) {
                void this.reloadProviders().then(() => this.postStatus());
            }
        });
    }
    async reloadProviders() {
        this.providers = await (0, registry_1.buildProviders)(this.config, this.context);
    }
    findOpenSession(role, id) {
        return this.openSessions[role].find((s) => s.id === id);
    }
    getActiveSession(role) {
        const found = this.findOpenSession(role, this.activeSessionId[role]);
        if (found) {
            return found;
        }
        const fresh = createSession(role);
        this.openSessions[role].push(fresh);
        this.activeSessionId[role] = fresh.id;
        return fresh;
    }
    getAllStoredSessions() {
        return this.context.globalState.get(SESSIONS_KEY, []);
    }
    async persistSession(session) {
        if (session.displayLog.length === 0) {
            return;
        }
        session.updatedAt = Date.now();
        const all = this.getAllStoredSessions();
        const idx = all.findIndex((s) => s.id === session.id);
        if (idx >= 0) {
            all[idx] = session;
        }
        else {
            all.unshift(session);
        }
        await this.context.globalState.update(SESSIONS_KEY, all.slice(0, MAX_STORED_SESSIONS));
        this.postHistoryList(session.role);
    }
    postHistoryList(role) {
        const sessions = this.getAllStoredSessions()
            .filter((s) => s.role === role)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((s) => ({ id: s.id, title: s.title, updatedAt: s.updatedAt }));
        this.view?.webview.postMessage({ type: 'history-list', role, sessions });
    }
    postTabs(role) {
        const tabs = this.openSessions[role].map((s) => ({
            id: s.id,
            title: s.title,
            sending: this.abortControllers.has(s.id),
            selectedModelId: s.selectedModelId,
        }));
        this.view?.webview.postMessage({ type: 'tabs', role, tabs, activeId: this.activeSessionId[role] });
    }
    postModelOptions(role) {
        this.view?.webview.postMessage({ type: 'model-options', role, options: modelOptions(this.config.models, role) });
    }
    postCost() {
        this.view?.webview.postMessage({ type: 'cost', totalUsd: this.costTracker.total });
    }
    postSessionSnapshot(role, session) {
        this.view?.webview.postMessage({
            type: 'session-snapshot',
            role,
            sessionId: session.id,
            sending: this.abortControllers.has(session.id),
            selectedModelId: session.selectedModelId,
            events: session.displayLog,
        });
    }
    postEvent(role, sessionId, payload) {
        this.view?.webview.postMessage({ role, sessionId, ...payload });
    }
    resolveWebviewView(webviewView) {
        this.view = webviewView;
        webviewView.webview.options = { enableScripts: true };
        webviewView.webview.html = this.renderHtml();
        webviewView.webview.onDidReceiveMessage(async (message) => {
            const role = message.role;
            switch (message.type) {
                case 'ready':
                    // Render immediately from local state; provider status (which may
                    // touch network/secret-storage, both bounded but not instant) fills
                    // in separately so a slow keyring or unreachable endpoint never
                    // blocks the panel from showing tabs and the model picker.
                    this.postCost();
                    ['general', 'code'].forEach((r) => {
                        this.postModelOptions(r);
                        this.postTabs(r);
                        this.postSessionSnapshot(r, this.getActiveSession(r));
                        this.postHistoryList(r);
                    });
                    void this.postStatus();
                    break;
                case 'send':
                    if (role === 'code') {
                        await this.handleAgentSend(this.getActiveSession('code'), message.prompt);
                    }
                    else if (role === 'general') {
                        await this.handleSend(this.getActiveSession('general'), message.prompt);
                    }
                    break;
                case 'selectModel':
                    if (role && message.id && message.modelId) {
                        const target = this.findOpenSession(role, message.id);
                        if (target) {
                            target.selectedModelId = message.modelId;
                            this.postTabs(role);
                        }
                    }
                    break;
                case 'checkStatus':
                    this.postStatus();
                    break;
                case 'apply':
                    await this.applyCodeBlock(message.code);
                    break;
                case 'stop':
                    if (message.sessionId) {
                        this.abortControllers.get(message.sessionId)?.abort();
                    }
                    break;
                case 'newTab':
                    if (role) {
                        const fresh = createSession(role);
                        this.openSessions[role].push(fresh);
                        this.activeSessionId[role] = fresh.id;
                        this.postTabs(role);
                        this.postSessionSnapshot(role, fresh);
                    }
                    break;
                case 'switchTab':
                    if (role && message.id) {
                        const target = this.findOpenSession(role, message.id);
                        if (target) {
                            this.activeSessionId[role] = target.id;
                            this.postTabs(role);
                            this.postSessionSnapshot(role, target);
                        }
                    }
                    break;
                case 'closeTab':
                    if (role && message.id) {
                        this.abortControllers.get(message.id)?.abort();
                        const closing = this.findOpenSession(role, message.id);
                        if (closing) {
                            await this.persistSession(closing);
                        }
                        this.openSessions[role] = this.openSessions[role].filter((s) => s.id !== message.id);
                        if (this.openSessions[role].length === 0) {
                            this.openSessions[role].push(createSession(role));
                        }
                        if (this.activeSessionId[role] === message.id) {
                            this.activeSessionId[role] = this.openSessions[role][this.openSessions[role].length - 1].id;
                        }
                        this.postTabs(role);
                        this.postSessionSnapshot(role, this.getActiveSession(role));
                    }
                    break;
                case 'openHistorySession':
                    if (role && message.id) {
                        let target = this.findOpenSession(role, message.id);
                        if (!target) {
                            const stored = this.getAllStoredSessions().find((s) => s.id === message.id);
                            if (stored) {
                                target = stored;
                                target.selectedModelId ??= taskRouter_1.AUTO_MODEL_ID;
                                target.localFailureCount ??= 0;
                                this.openSessions[role].push(target);
                            }
                        }
                        if (target) {
                            this.activeSessionId[role] = target.id;
                            this.postTabs(role);
                            this.postSessionSnapshot(role, target);
                        }
                    }
                    break;
                case 'deleteHistorySession': {
                    const all = this.getAllStoredSessions().filter((s) => s.id !== message.id);
                    await this.context.globalState.update(SESSIONS_KEY, all);
                    if (role) {
                        this.postHistoryList(role);
                    }
                    break;
                }
                case 'openApiKeyCommand':
                    await vscode.commands.executeCommand('bankLocal.setAnthropicApiKey');
                    // Don't rely solely on secrets.onDidChange firing (unreliable on
                    // hosts without a working OS keyring) — refresh immediately so a
                    // freshly-set key is usable on the very next send.
                    await this.reloadProviders();
                    await this.postStatus();
                    break;
                case 'clearApiKeyCommand':
                    await vscode.commands.executeCommand('bankLocal.clearAnthropicApiKey');
                    await this.reloadProviders();
                    await this.postStatus();
                    break;
            }
        });
    }
    async postStatus() {
        await this.providersReady;
        const results = await Promise.all(Object.entries(this.providers).map(async ([name, provider]) => ({ name, ...(await provider.checkStatus()) })));
        const configuredCloudProviders = Object.entries(this.config.providers).filter(([, p]) => p.type === 'anthropic');
        const missingCloud = configuredCloudProviders.filter(([name]) => !this.providers[name]);
        this.view?.webview.postMessage({
            type: 'status',
            providers: results,
            missingCloudProviders: missingCloud.map(([name]) => name),
        });
    }
    async applyCodeBlock(code) {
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
    }
    setTitleIfNeeded(session, prompt) {
        if (session.title === 'New chat') {
            session.title = prompt.length > 60 ? prompt.slice(0, 57) + '…' : prompt;
        }
    }
    /** Resolves which model handles this send, and the provider that serves it — or an explanatory error. */
    resolveRoute(session, prompt) {
        let decision;
        try {
            decision = (0, taskRouter_1.chooseModel)(this.config.models, this.config.routing, {
                role: session.role,
                requestedModelId: session.selectedModelId,
                prompt,
                recentLocalFailures: session.localFailureCount,
            });
        }
        catch (err) {
            this.postEvent(session.role, session.id, {
                type: 'error',
                text: String(err instanceof Error ? err.message : err),
            });
            return undefined;
        }
        if (!this.providers[decision.model.provider]) {
            const isCloud = decision.model.tier === 'cloud';
            this.postEvent(session.role, session.id, {
                type: 'error',
                text: isCloud
                    ? `"${decision.model.label}" needs a Claude API key. Run "Bank Local Models: Set Claude API Key" from the command palette, then try again.`
                    : `Provider "${decision.model.provider}" for "${decision.model.label}" is not configured.`,
            });
            return undefined;
        }
        return decision;
    }
    recordUsage(model, usage) {
        if (!usage) {
            return;
        }
        this.costTracker.record(model, usage.inputTokens, usage.outputTokens);
        this.postCost();
    }
    async handleSend(session, prompt) {
        if (!this.view) {
            return;
        }
        await this.providersReady;
        const role = session.role;
        const route = this.resolveRoute(session, prompt);
        if (!route) {
            return;
        }
        const { model } = route;
        const provider = this.providers[model.provider];
        if (session.modelHistory.length === 0) {
            session.modelHistory.push({ role: 'system', content: SYSTEM_PROMPTS[role] });
        }
        const payload = (0, context_1.buildPayload)(prompt, (0, context_1.getMaxContextLines)());
        session.modelHistory.push({ role: 'user', content: (0, context_1.applyContext)(payload) });
        session.displayLog.push({ kind: 'user', text: prompt });
        this.setTitleIfNeeded(session, prompt);
        this.postTabs(role);
        this.postEvent(role, session.id, { type: 'start', routeReason: route.reason, modelLabel: model.label });
        const abortController = new AbortController();
        this.abortControllers.set(session.id, abortController);
        this.postTabs(role);
        let fullResponse = '';
        try {
            for await (const delta of provider.streamChat(model.model, session.modelHistory, abortController.signal)) {
                fullResponse += delta;
                this.postEvent(role, session.id, { type: 'delta', text: delta });
            }
        }
        catch (err) {
            this.abortControllers.delete(session.id);
            if (abortController.signal.aborted) {
                if (fullResponse.trim()) {
                    session.modelHistory.push({ role: 'assistant', content: fullResponse });
                    session.displayLog.push({ kind: 'assistant', text: fullResponse });
                }
                session.displayLog.push({ kind: 'agent-note', text: 'Stopped.' });
                this.postEvent(role, session.id, { type: 'agent-note', text: 'Stopped.' });
                this.postEvent(role, session.id, { type: 'done' });
            }
            else {
                if (model.tier === 'local') {
                    session.localFailureCount += 1;
                }
                const text = `${model.label} request failed: ${String(err instanceof Error ? err.message : err)}. ` +
                    (model.tier === 'local'
                        ? 'Make sure Ollama is running and the model has been pulled (see scripts/setup-local-models.sh).'
                        : 'Check your Claude API key and network connection.');
                session.displayLog.push({ kind: 'error', text });
                this.postEvent(role, session.id, { type: 'error', text });
            }
            this.postTabs(role);
            await this.persistSession(session);
            return;
        }
        this.abortControllers.delete(session.id);
        session.modelHistory.push({ role: 'assistant', content: fullResponse });
        session.displayLog.push({ kind: 'assistant', text: fullResponse });
        const code = extractSoleCodeBlock(fullResponse);
        this.postEvent(role, session.id, { type: 'done', code });
        this.postTabs(role);
        await this.persistSession(session);
    }
    /**
     * Agentic loop for the Code role: repeatedly calls the model with tools
     * (list_files/read_file/search_code/write_file), executing each requested
     * tool call and feeding the result back, until the model responds with
     * plain text and no further tool calls (or the iteration cap is hit).
     * Routes per-turn: a run that starts local can escalate mid-conversation
     * if local tool-calling keeps failing (see taskRouter.ts).
     */
    async handleAgentSend(session, prompt) {
        if (!this.view) {
            return;
        }
        await this.providersReady;
        const role = session.role;
        if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
            this.postEvent(role, session.id, { type: 'error', text: 'Open a workspace folder before using the code agent.' });
            return;
        }
        const route = this.resolveRoute(session, prompt);
        if (!route) {
            return;
        }
        let { model } = route;
        let provider = this.providers[model.provider];
        if (session.modelHistory.length === 0) {
            session.modelHistory.push({ role: 'system', content: SYSTEM_PROMPTS[role] });
        }
        const payload = (0, context_1.buildPayload)(prompt, (0, context_1.getMaxContextLines)());
        session.modelHistory.push({ role: 'user', content: (0, context_1.applyContext)(payload) });
        session.displayLog.push({ kind: 'user', text: prompt });
        this.setTitleIfNeeded(session, prompt);
        this.postTabs(role);
        this.postEvent(role, session.id, { type: 'start', routeReason: route.reason, modelLabel: model.label });
        const abortController = new AbortController();
        this.abortControllers.set(session.id, abortController);
        this.postTabs(role);
        try {
            for (let iteration = 0; iteration < MAX_AGENT_ITERATIONS; iteration++) {
                const result = await provider.chatWithTools(model.model, session.modelHistory, tools_1.TOOL_DEFINITIONS, abortController.signal);
                this.recordUsage(model, result.usage);
                let toolCalls = result.tool_calls;
                let displayText = result.content;
                if (!toolCalls || toolCalls.length === 0) {
                    const fallback = parseFallbackToolCalls(result.content);
                    if (fallback) {
                        toolCalls = fallback.calls;
                        displayText = fallback.remainder;
                    }
                    else if (model.tier === 'local' && !result.content.trim()) {
                        // Empty response with no recoverable tool call — a common local-model failure mode.
                        session.localFailureCount += 1;
                    }
                }
                if (!toolCalls || toolCalls.length === 0) {
                    session.modelHistory.push({ role: 'assistant', content: result.content });
                    session.displayLog.push({ kind: 'assistant', text: result.content });
                    this.postEvent(role, session.id, { type: 'delta', text: result.content });
                    this.postEvent(role, session.id, { type: 'done' });
                    this.abortControllers.delete(session.id);
                    this.postTabs(role);
                    await this.persistSession(session);
                    return;
                }
                session.modelHistory.push({ role: 'assistant', content: result.content, tool_calls: toolCalls });
                if (displayText.trim()) {
                    session.displayLog.push({ kind: 'agent-note', text: displayText });
                    this.postEvent(role, session.id, { type: 'agent-note', text: displayText });
                }
                let sawToolError = false;
                let taskDoneSummary;
                for (const call of toolCalls) {
                    session.displayLog.push({ kind: 'tool-call', name: call.function.name, args: call.function.arguments });
                    this.postEvent(role, session.id, { type: 'agent-tool-call', name: call.function.name, args: call.function.arguments });
                    let toolResult;
                    if (call.function.name === 'ask_planner') {
                        const reason = String(call.function.arguments.reason ?? '');
                        const cloudCandidates = (0, router_1.modelsForRole)(this.config.models, role)
                            .filter((m) => m.tier === 'cloud' && this.providers[m.provider])
                            .sort((a, b) => a.costPerMInput - b.costPerMInput);
                        const target = cloudCandidates[0];
                        if (target && target.id !== model.id) {
                            model = target;
                            provider = this.providers[target.provider];
                            const note = `Escalating to ${target.label}: ${reason}`;
                            session.displayLog.push({ kind: 'agent-note', text: note });
                            this.postEvent(role, session.id, { type: 'agent-note', text: note });
                            toolResult = `Escalated to ${target.label}. Continue the task using this model.`;
                        }
                        else if (target) {
                            toolResult = `Already running on ${model.label}, the strongest available model. Continue with your best effort.`;
                        }
                        else {
                            const note = 'ask_planner: no cloud model is available to escalate to (not configured, or no Claude API key set) — continuing locally.';
                            session.displayLog.push({ kind: 'agent-note', text: note });
                            this.postEvent(role, session.id, { type: 'agent-note', text: note });
                            toolResult = 'Escalation unavailable. Continue with your best effort on the current model.';
                        }
                    }
                    else {
                        toolResult = await (0, tools_1.executeTool)(call.function.name, call.function.arguments);
                        if (toolResult.startsWith('Error running') || toolResult.startsWith('Unknown tool')) {
                            sawToolError = true;
                        }
                    }
                    if (call.function.name === 'mark_task_done') {
                        taskDoneSummary = String(call.function.arguments.summary ?? '');
                    }
                    const truncated = toolResult.length > MAX_TOOL_RESULT_CHARS
                        ? toolResult.slice(0, MAX_TOOL_RESULT_CHARS) + '\n… (truncated)'
                        : toolResult;
                    session.displayLog.push({ kind: 'tool-result', name: call.function.name, text: truncated });
                    this.postEvent(role, session.id, { type: 'agent-tool-result', name: call.function.name, result: truncated });
                    session.modelHistory.push({ role: 'tool', content: truncated, tool_call_id: call.id ?? call.function.name });
                }
                if (taskDoneSummary !== undefined) {
                    session.displayLog.push({ kind: 'assistant', text: taskDoneSummary });
                    this.postEvent(role, session.id, { type: 'delta', text: taskDoneSummary });
                    this.postEvent(role, session.id, { type: 'done' });
                    this.abortControllers.delete(session.id);
                    this.postTabs(role);
                    await this.persistSession(session);
                    return;
                }
                if (sawToolError && model.tier === 'local') {
                    session.localFailureCount += 1;
                    // Re-evaluate the route for the next iteration — enough failures escalate mid-conversation to a cloud model.
                    const nextRoute = this.resolveRoute(session, prompt);
                    if (nextRoute && nextRoute.model.id !== model.id) {
                        model = nextRoute.model;
                        provider = this.providers[model.provider];
                        session.displayLog.push({ kind: 'agent-note', text: `Escalating to ${model.label}: ${nextRoute.reason}` });
                        this.postEvent(role, session.id, { type: 'agent-note', text: `Escalating to ${model.label}: ${nextRoute.reason}` });
                    }
                }
            }
            const stoppedText = `Stopped after ${MAX_AGENT_ITERATIONS} tool-call rounds. Ask a follow-up to continue.`;
            session.displayLog.push({ kind: 'agent-note', text: stoppedText });
            this.postEvent(role, session.id, { type: 'agent-note', text: stoppedText });
            this.postEvent(role, session.id, { type: 'done' });
        }
        catch (err) {
            if (abortController.signal.aborted) {
                session.displayLog.push({ kind: 'agent-note', text: 'Stopped.' });
                this.postEvent(role, session.id, { type: 'agent-note', text: 'Stopped.' });
                this.postEvent(role, session.id, { type: 'done' });
            }
            else {
                if (model.tier === 'local') {
                    session.localFailureCount += 1;
                }
                const text = `${model.label} request failed: ${String(err instanceof Error ? err.message : err)}. ` +
                    (model.tier === 'local'
                        ? 'Make sure Ollama is running and the model has been pulled (see scripts/setup-local-models.sh).'
                        : 'Check your Claude API key and network connection.');
                session.displayLog.push({ kind: 'error', text });
                this.postEvent(role, session.id, { type: 'error', text });
            }
        }
        finally {
            this.abortControllers.delete(session.id);
            this.postTabs(role);
            await this.persistSession(session);
        }
    }
    renderHtml() {
        return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<style>
  :root { color-scheme: light dark; }
  body {
    font-family: var(--vscode-font-family);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    height: 100vh;
    box-sizing: border-box;
  }
  .tabs { display: flex; border-bottom: 1px solid var(--vscode-panel-border); }
  .tab {
    flex: 1;
    padding: 8px;
    text-align: center;
    cursor: pointer;
    font-size: 12px;
    opacity: 0.7;
    border-bottom: 2px solid transparent;
  }
  .tab.active { opacity: 1; border-bottom: 2px solid var(--vscode-focusBorder); font-weight: 600; }
  .tab-strip {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 5px 6px;
    border-bottom: 1px solid var(--vscode-panel-border);
    overflow-x: auto;
  }
  .session-tab {
    display: flex;
    align-items: center;
    gap: 5px;
    max-width: 140px;
    padding: 3px 6px 3px 8px;
    border-radius: 4px;
    border: 1px solid var(--vscode-panel-border);
    font-size: 11px;
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .session-tab.active { border-color: var(--vscode-focusBorder); background: var(--vscode-list-activeSelectionBackground, rgba(128,128,128,0.15)); }
  .session-tab .tab-title { overflow: hidden; text-overflow: ellipsis; max-width: 90px; }
  .session-tab .tab-spinner {
    width: 6px; height: 6px; border-radius: 50%; background: var(--vscode-charts-blue, #3794ff);
    flex-shrink: 0; animation: pulse 1s ease-in-out infinite;
  }
  @keyframes pulse { 0%, 100% { opacity: 0.3; } 50% { opacity: 1; } }
  .session-tab .tab-close { opacity: 0.5; flex-shrink: 0; background: none; border: none; color: inherit; cursor: pointer; font-size: 11px; padding: 0; }
  .session-tab .tab-close:hover { opacity: 1; }
  .add-tab-btn {
    flex-shrink: 0;
    background: transparent;
    color: var(--vscode-foreground);
    border: 1px dashed var(--vscode-panel-border);
    border-radius: 4px;
    padding: 3px 8px;
    font-size: 12px;
    cursor: pointer;
  }
  .add-tab-btn:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.15)); }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .toolbar-btn {
    background: transparent;
    color: var(--vscode-foreground);
    border: 1px solid var(--vscode-panel-border);
    border-radius: 3px;
    padding: 2px 8px;
    font-size: 11px;
    cursor: pointer;
  }
  .toolbar-btn:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.15)); }
  .toolbar-btn.active { border-color: var(--vscode-focusBorder); }
  #modelSelect {
    flex: 1;
    min-width: 0;
    background: var(--vscode-dropdown-background, var(--vscode-input-background));
    color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
    border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border));
    border-radius: 3px;
    font-size: 11px;
    padding: 2px 4px;
  }
  .cost-badge { font-size: 11px; opacity: 0.75; flex-shrink: 0; white-space: nowrap; }
  .session-panel {
    display: none;
    flex-direction: column;
    border-bottom: 1px solid var(--vscode-panel-border);
    max-height: 160px;
    overflow-y: auto;
  }
  .session-panel.open { display: flex; }
  .session-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    font-size: 12px;
    cursor: pointer;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .session-row:hover { background: var(--vscode-list-hoverBackground); }
  .session-row .session-title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .session-row .session-time { opacity: 0.6; font-size: 10px; flex-shrink: 0; }
  .session-row .session-delete {
    opacity: 0.6;
    flex-shrink: 0;
    border: none;
    background: transparent;
    color: var(--vscode-errorForeground, #f85149);
    cursor: pointer;
    font-size: 12px;
  }
  .session-row .session-delete:hover { opacity: 1; }
  .session-empty { padding: 10px; font-size: 12px; opacity: 0.6; text-align: center; }
  .status {
    padding: 6px 10px;
    font-size: 11px;
    opacity: 0.8;
    border-bottom: 1px solid var(--vscode-panel-border);
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .status-row { display: flex; align-items: center; gap: 6px; }
  .status-dot { width: 8px; height: 8px; border-radius: 50%; background: #999; flex-shrink: 0; }
  .status-dot.ok { background: #3fb950; }
  .status-dot.err { background: #f85149; }
  .status a { color: var(--vscode-textLink-foreground); cursor: pointer; margin-left: auto; }
  .route-note { padding: 2px 10px 4px; font-size: 10px; opacity: 0.65; font-style: italic; }
  .messages { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 10px; }
  .msg { padding: 8px 10px; border-radius: 6px; font-size: 13px; line-height: 1.4; white-space: pre-wrap; word-break: break-word; }
  .msg.user { background: var(--vscode-input-background); align-self: flex-end; max-width: 90%; }
  .msg.assistant { background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-panel-border); }
  .msg.error { background: rgba(248, 81, 73, 0.15); border: 1px solid #f85149; color: var(--vscode-errorForeground, #f85149); }
  .msg code { font-family: var(--vscode-editor-font-family); }
  .apply-btn {
    margin-top: 6px;
    font-size: 11px;
    padding: 3px 8px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none;
    border-radius: 3px;
    cursor: pointer;
  }
  .apply-btn:hover { background: var(--vscode-button-hoverBackground); }
  .msg.tool-call, .msg.tool-result {
    background: transparent;
    border: 1px dashed var(--vscode-panel-border);
    font-size: 12px;
    font-family: var(--vscode-editor-font-family);
    opacity: 0.9;
  }
  .msg.tool-call .tool-label { color: var(--vscode-textLink-foreground); font-weight: 600; }
  .msg.tool-result { opacity: 0.75; }
  .msg.agent-note { background: transparent; border: none; opacity: 0.8; font-style: italic; padding: 2px 10px; }
  .input-row { display: flex; gap: 6px; padding: 8px; border-top: 1px solid var(--vscode-panel-border); }
  textarea {
    flex: 1;
    resize: none;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 4px;
    padding: 6px 8px;
    font-family: var(--vscode-font-family);
    font-size: 13px;
    min-height: 32px;
    max-height: 120px;
  }
  button.send {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none;
    border-radius: 4px;
    padding: 0 12px;
    cursor: pointer;
    font-size: 13px;
  }
  button.send:hover { background: var(--vscode-button-hoverBackground); }
  button.send:disabled { opacity: 0.5; cursor: default; }
  .empty { opacity: 0.6; font-size: 12px; padding: 20px 10px; text-align: center; }
</style>
</head>
<body>
  <div class="tabs">
    <div class="tab active" data-role="general">General</div>
    <div class="tab" data-role="code">Code</div>
  </div>
  <div class="tab-strip" id="tabStrip-general"></div>
  <div class="tab-strip" id="tabStrip-code" style="display:none"></div>
  <div class="toolbar">
    <select id="modelSelect"></select>
    <button class="toolbar-btn" id="apiKeyBtn" title="Claude API key is stored in VS Code's encrypted secret storage — never in a file">Claude Key: …</button>
    <button class="toolbar-btn" id="apiKeyClearBtn" title="Clear stored Claude API key" style="display:none">✕</button>
    <button class="toolbar-btn" id="historyBtn">History</button>
  </div>
  <div class="session-panel" id="sessionPanel"></div>
  <div class="status">
    <div class="status-row">
      <span class="status-dot" id="statusDot"></span>
      <span id="statusText">Checking providers…</span>
      <a id="refreshStatus">refresh</a>
    </div>
    <div class="status-row">
      <span class="cost-badge" id="costBadge">Cloud spend this install: $0.0000</span>
    </div>
  </div>
  <div class="route-note" id="routeNote-general" style="display:none"></div>
  <div class="route-note" id="routeNote-code" style="display:none"></div>
  <div class="messages" id="messages-general"></div>
  <div class="messages" id="messages-code" style="display:none"></div>
  <div class="input-row">
    <textarea id="input" placeholder="Ask the model…" rows="1"></textarea>
    <button class="send" id="sendBtn">Send</button>
    <button class="send" id="stopBtn" style="display:none">Stop</button>
  </div>

<script>
  const vscode = acquireVsCodeApi();
  let currentRole = 'general';
  let historyOpen = false;
  const activeSessionId = { general: null, code: null };
  const tabsByRole = { general: [], code: [] };
  const historyByRole = { general: [], code: [] };
  const modelOptionsByRole = { general: [], code: [] };
  const assistantBubble = { general: null, code: null };
  const assistantText = { general: '', code: '' };

  const roleTabs = document.querySelectorAll('.tab');
  const panels = { general: document.getElementById('messages-general'), code: document.getElementById('messages-code') };
  const routeNotes = { general: document.getElementById('routeNote-general'), code: document.getElementById('routeNote-code') };
  const tabStrips = { general: document.getElementById('tabStrip-general'), code: document.getElementById('tabStrip-code') };
  const input = document.getElementById('input');
  const sendBtn = document.getElementById('sendBtn');
  const stopBtn = document.getElementById('stopBtn');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const costBadge = document.getElementById('costBadge');
  const modelSelect = document.getElementById('modelSelect');
  const apiKeyBtn = document.getElementById('apiKeyBtn');
  const apiKeyClearBtn = document.getElementById('apiKeyClearBtn');
  const historyBtn = document.getElementById('historyBtn');
  const sessionPanel = document.getElementById('sessionPanel');

  function activeTab() {
    const tabs = tabsByRole[currentRole] || [];
    return tabs.find((t) => t.id === activeSessionId[currentRole]);
  }

  function renderModelSelect() {
    const options = modelOptionsByRole[currentRole] || [];
    const active = activeTab();
    const selected = active ? active.selectedModelId : 'auto';
    modelSelect.innerHTML = '';
    options.forEach((opt) => {
      const el = document.createElement('option');
      el.value = opt.id;
      el.textContent = opt.tier === 'cloud' ? opt.label + ' $' : opt.label;
      if (opt.id === selected) el.selected = true;
      modelSelect.appendChild(el);
    });
  }

  modelSelect.addEventListener('change', () => {
    const active = activeTab();
    if (!active) return;
    active.selectedModelId = modelSelect.value;
    vscode.postMessage({ type: 'selectModel', role: currentRole, id: active.id, modelId: modelSelect.value });
  });

  roleTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      roleTabs.forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      currentRole = tab.dataset.role;
      panels.general.style.display = currentRole === 'general' ? 'flex' : 'none';
      panels.code.style.display = currentRole === 'code' ? 'flex' : 'none';
      tabStrips.general.style.display = currentRole === 'general' ? 'flex' : 'none';
      tabStrips.code.style.display = currentRole === 'code' ? 'flex' : 'none';
      routeNotes.general.style.display = 'none';
      routeNotes.code.style.display = 'none';
      renderModelSelect();
      updateSendState();
      if (historyOpen) renderHistoryPanel();
    });
  });

  function isActiveSessionSending() {
    const active = activeTab();
    return !!(active && active.sending);
  }

  function updateSendState() {
    const busy = isActiveSessionSending();
    sendBtn.disabled = busy;
    sendBtn.style.display = busy ? 'none' : 'inline-block';
    stopBtn.style.display = busy ? 'inline-block' : 'none';
  }

  function renderTabStrip(role) {
    const strip = tabStrips[role];
    strip.innerHTML = '';
    (tabsByRole[role] || []).forEach((tab) => {
      const chip = document.createElement('div');
      chip.className = 'session-tab' + (tab.id === activeSessionId[role] ? ' active' : '');
      if (tab.sending) {
        const spinner = document.createElement('span');
        spinner.className = 'tab-spinner';
        chip.appendChild(spinner);
      }
      const title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = tab.title;
      chip.appendChild(title);
      const close = document.createElement('button');
      close.className = 'tab-close';
      close.textContent = '✕';
      close.title = 'Close tab';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        vscode.postMessage({ type: 'closeTab', role, id: tab.id });
      });
      chip.appendChild(close);
      chip.addEventListener('click', () => {
        if (tab.id === activeSessionId[role]) return;
        vscode.postMessage({ type: 'switchTab', role, id: tab.id });
      });
      strip.appendChild(chip);
    });
    const addBtn = document.createElement('button');
    addBtn.className = 'add-tab-btn';
    addBtn.textContent = '+';
    addBtn.title = 'New chat';
    addBtn.addEventListener('click', () => vscode.postMessage({ type: 'newTab', role }));
    strip.appendChild(addBtn);
  }

  apiKeyBtn.addEventListener('click', () => vscode.postMessage({ type: 'openApiKeyCommand' }));
  apiKeyClearBtn.addEventListener('click', () => vscode.postMessage({ type: 'clearApiKeyCommand' }));

  historyBtn.addEventListener('click', () => {
    historyOpen = !historyOpen;
    historyBtn.classList.toggle('active', historyOpen);
    sessionPanel.classList.toggle('open', historyOpen);
    if (historyOpen) renderHistoryPanel();
  });

  function formatTime(ts) {
    const d = new Date(ts);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay
      ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function renderHistoryPanel() {
    sessionPanel.innerHTML = '';
    const sessions = historyByRole[currentRole] || [];
    if (sessions.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'session-empty';
      empty.textContent = 'No saved sessions yet.';
      sessionPanel.appendChild(empty);
      return;
    }
    sessions.forEach((s) => {
      const row = document.createElement('div');
      row.className = 'session-row';
      const title = document.createElement('span');
      title.className = 'session-title';
      title.textContent = s.title;
      const time = document.createElement('span');
      time.className = 'session-time';
      time.textContent = formatTime(s.updatedAt);
      const del = document.createElement('button');
      del.className = 'session-delete';
      del.textContent = '✕';
      del.title = 'Delete session';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        vscode.postMessage({ type: 'deleteHistorySession', role: currentRole, id: s.id });
      });
      row.appendChild(title);
      row.appendChild(time);
      row.appendChild(del);
      row.addEventListener('click', () => {
        vscode.postMessage({ type: 'openHistorySession', role: currentRole, id: s.id });
        historyOpen = false;
        historyBtn.classList.remove('active');
        sessionPanel.classList.remove('open');
      });
      sessionPanel.appendChild(row);
    });
  }

  function addMessage(role, kind, text) {
    const el = document.createElement('div');
    el.className = 'msg ' + kind;
    el.textContent = text;
    panels[role].appendChild(el);
    panels[role].scrollTop = panels[role].scrollHeight;
    return el;
  }

  function renderToolCall(role, name, args) {
    const el = addMessage(role, 'tool-call', '');
    const label = document.createElement('span');
    label.className = 'tool-label';
    label.textContent = '▶ ' + name;
    el.appendChild(label);
    const argsStr = (() => { try { return JSON.stringify(args || {}); } catch { return ''; } })();
    if (argsStr && argsStr !== '{}') {
      el.appendChild(document.createTextNode(' ' + argsStr));
    }
    return el;
  }

  function send() {
    const text = input.value.trim();
    if (!text || isActiveSessionSending()) return;
    addMessage(currentRole, 'user', text);
    input.value = '';
    autoResize();
    vscode.postMessage({ type: 'send', role: currentRole, prompt: text });
  }

  sendBtn.addEventListener('click', send);
  stopBtn.addEventListener('click', () =>
    vscode.postMessage({ type: 'stop', role: currentRole, sessionId: activeSessionId[currentRole] })
  );
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });
  input.addEventListener('input', autoResize);
  function autoResize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
  }

  document.getElementById('refreshStatus').addEventListener('click', () => {
    statusText.textContent = 'Checking providers…';
    statusDot.className = 'status-dot';
    vscode.postMessage({ type: 'checkStatus' });
  });

  function replaySnapshot(role, events) {
    panels[role].innerHTML = '';
    assistantBubble[role] = null;
    assistantText[role] = '';
    (events || []).forEach((ev) => {
      if (ev.kind === 'user') addMessage(role, 'user', ev.text || '');
      else if (ev.kind === 'assistant') addMessage(role, 'assistant', ev.text || '');
      else if (ev.kind === 'agent-note') addMessage(role, 'agent-note', ev.text || '');
      else if (ev.kind === 'tool-call') renderToolCall(role, ev.name, ev.args);
      else if (ev.kind === 'tool-result') addMessage(role, 'tool-result', ev.text || '');
      else if (ev.kind === 'error') addMessage(role, 'error', ev.text || '');
    });
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === 'status') {
      const allOk = msg.providers.length > 0 && msg.providers.every((p) => p.ok);
      const anyOk = msg.providers.some((p) => p.ok);
      statusDot.className = 'status-dot ' + (allOk ? 'ok' : anyOk ? '' : 'err');
      const parts = msg.providers.map((p) => p.name + ': ' + (p.ok ? 'ok' : 'unreachable'));
      let text = parts.join(' · ') || 'No providers configured';
      const keyMissing = !!(msg.missingCloudProviders && msg.missingCloudProviders.length > 0);
      if (keyMissing) {
        text += ' · claude: no API key set';
      }
      statusText.textContent = text;
      apiKeyBtn.textContent = keyMissing ? 'Set Claude API Key…' : 'Claude Key: set ✓';
      apiKeyClearBtn.style.display = keyMissing ? 'none' : 'inline-block';
      return;
    }
    if (msg.type === 'cost') {
      costBadge.textContent = 'Cloud spend this install: $' + msg.totalUsd.toFixed(4);
      return;
    }
    if (msg.type === 'model-options') {
      modelOptionsByRole[msg.role] = msg.options;
      if (msg.role === currentRole) renderModelSelect();
      return;
    }
    if (msg.type === 'tabs') {
      tabsByRole[msg.role] = msg.tabs;
      activeSessionId[msg.role] = msg.activeId;
      renderTabStrip(msg.role);
      if (msg.role === currentRole) {
        renderModelSelect();
        updateSendState();
      }
      return;
    }
    if (msg.type === 'history-list') {
      historyByRole[msg.role] = msg.sessions;
      if (historyOpen && msg.role === currentRole) renderHistoryPanel();
      return;
    }
    if (msg.type === 'session-snapshot') {
      replaySnapshot(msg.role, msg.events);
      if (msg.role === currentRole) {
        renderModelSelect();
        updateSendState();
      }
      return;
    }
    // Per-session streaming events: only render into the panel if this event
    // belongs to the tab currently shown for its role — otherwise it's
    // processing in the background and only the tab spinner reflects it.
    if (msg.sessionId && msg.sessionId !== activeSessionId[msg.role]) {
      return;
    }
    if (msg.type === 'start') {
      assistantBubble[msg.role] = null;
      assistantText[msg.role] = '';
      if (msg.routeReason) {
        routeNotes[msg.role].textContent = (msg.modelLabel || '') + ' — ' + msg.routeReason;
        routeNotes[msg.role].style.display = 'block';
      }
    } else if (msg.type === 'delta') {
      if (!assistantBubble[msg.role]) {
        assistantBubble[msg.role] = addMessage(msg.role, 'assistant', '');
        assistantText[msg.role] = '';
      }
      assistantText[msg.role] += msg.text;
      assistantBubble[msg.role].textContent = assistantText[msg.role];
      panels[msg.role].scrollTop = panels[msg.role].scrollHeight;
    } else if (msg.type === 'agent-note') {
      assistantBubble[msg.role] = null;
      addMessage(msg.role, 'agent-note', msg.text);
    } else if (msg.type === 'agent-tool-call') {
      assistantBubble[msg.role] = null;
      renderToolCall(msg.role, msg.name, msg.args);
    } else if (msg.type === 'agent-tool-result') {
      addMessage(msg.role, 'tool-result', msg.result);
    } else if (msg.type === 'done') {
      if (msg.code) {
        const btn = document.createElement('button');
        btn.className = 'apply-btn';
        btn.textContent = 'Apply to active editor';
        btn.addEventListener('click', () => vscode.postMessage({ type: 'apply', code: msg.code }));
        panels[msg.role].lastElementChild.appendChild(document.createElement('br'));
        panels[msg.role].lastElementChild.appendChild(btn);
      }
    } else if (msg.type === 'error') {
      addMessage(msg.role, 'error', msg.text);
      if (/Claude API key/.test(msg.text || '')) {
        const btn = document.createElement('button');
        btn.className = 'apply-btn';
        btn.textContent = 'Set Claude API key…';
        btn.addEventListener('click', () => vscode.postMessage({ type: 'openApiKeyCommand' }));
        panels[msg.role].lastElementChild.appendChild(document.createElement('br'));
        panels[msg.role].lastElementChild.appendChild(btn);
      }
    }
  });

  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
    }
}
exports.BankLocalViewProvider = BankLocalViewProvider;
//# sourceMappingURL=webviewProvider.js.map