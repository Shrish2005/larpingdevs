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
/** The panel only ever operates in the "code" role now — General was removed. */
const ROLE = 'code';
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
    ask: 'You are a helpful assistant for bank staff. Answer clearly and concisely. ' +
        'Do not fabricate figures, policies, or regulations; say when you are unsure.',
    agent: 'You are a coding agent operating inside VS Code with direct access to the open workspace via 10 tools: ' +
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
function createSession() {
    const now = Date.now();
    return {
        id: makeSessionId(),
        role: ROLE,
        title: 'New chat',
        createdAt: now,
        updatedAt: now,
        modelHistory: [],
        displayLog: [],
        selectedModelId: taskRouter_1.AUTO_MODEL_ID,
        localFailureCount: 0,
        mode: 'ask',
    };
}
function modelOptions(models) {
    return [
        { id: taskRouter_1.AUTO_MODEL_ID, label: 'Auto (cheapest that can do the job)', tier: 'auto' },
        ...(0, router_1.modelsForRole)(models, ROLE).map((m) => ({ id: m.id, label: m.label, tier: m.tier })),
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
        const initial = createSession();
        this.openSessions = [initial];
        this.activeSessionId = initial.id;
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
    findOpenSession(id) {
        return this.openSessions.find((s) => s.id === id);
    }
    getActiveSession() {
        const found = this.findOpenSession(this.activeSessionId);
        if (found) {
            return found;
        }
        const fresh = createSession();
        this.openSessions.push(fresh);
        this.activeSessionId = fresh.id;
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
        this.postHistoryList();
    }
    postHistoryList() {
        const sessions = this.getAllStoredSessions()
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((s) => ({ id: s.id, title: s.title, updatedAt: s.updatedAt }));
        this.view?.webview.postMessage({ type: 'history-list', sessions });
    }
    postTabs() {
        const tabs = this.openSessions.map((s) => ({
            id: s.id,
            title: s.title,
            sending: this.abortControllers.has(s.id),
            selectedModelId: s.selectedModelId,
            mode: s.mode,
        }));
        this.view?.webview.postMessage({ type: 'tabs', tabs, activeId: this.activeSessionId });
    }
    postModelOptions() {
        this.view?.webview.postMessage({ type: 'model-options', options: modelOptions(this.config.models) });
    }
    postCost() {
        this.view?.webview.postMessage({ type: 'cost', totalUsd: this.costTracker.total });
    }
    postSessionSnapshot(session) {
        this.view?.webview.postMessage({
            type: 'session-snapshot',
            sessionId: session.id,
            sending: this.abortControllers.has(session.id),
            selectedModelId: session.selectedModelId,
            mode: session.mode,
            events: session.displayLog,
        });
    }
    postEvent(sessionId, payload) {
        this.view?.webview.postMessage({ sessionId, ...payload });
    }
    resolveWebviewView(webviewView) {
        this.view = webviewView;
        webviewView.webview.options = { enableScripts: true };
        webviewView.webview.html = this.renderHtml();
        webviewView.webview.onDidReceiveMessage(async (message) => {
            switch (message.type) {
                case 'ready':
                    // Render immediately from local state; provider status (which may
                    // touch network/secret-storage, both bounded but not instant) fills
                    // in separately so a slow keyring or unreachable endpoint never
                    // blocks the panel from showing tabs and the model picker.
                    this.postCost();
                    this.postModelOptions();
                    this.postTabs();
                    this.postSessionSnapshot(this.getActiveSession());
                    this.postHistoryList();
                    void this.postStatus();
                    break;
                case 'send': {
                    const session = this.getActiveSession();
                    if (session.mode === 'agent') {
                        await this.handleAgentSend(session, message.prompt);
                    }
                    else {
                        await this.handleSend(session, message.prompt);
                    }
                    break;
                }
                case 'selectModel':
                    if (message.id && message.modelId) {
                        const target = this.findOpenSession(message.id);
                        if (target) {
                            target.selectedModelId = message.modelId;
                            this.postTabs();
                        }
                    }
                    break;
                case 'selectMode':
                    if (message.id && (message.mode === 'ask' || message.mode === 'agent')) {
                        const target = this.findOpenSession(message.id);
                        if (target) {
                            target.mode = message.mode;
                            this.postTabs();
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
                case 'newTab': {
                    const fresh = createSession();
                    this.openSessions.push(fresh);
                    this.activeSessionId = fresh.id;
                    this.postTabs();
                    this.postSessionSnapshot(fresh);
                    break;
                }
                case 'switchTab':
                    if (message.id) {
                        const target = this.findOpenSession(message.id);
                        if (target) {
                            this.activeSessionId = target.id;
                            this.postTabs();
                            this.postSessionSnapshot(target);
                        }
                    }
                    break;
                case 'closeTab':
                    if (message.id) {
                        this.abortControllers.get(message.id)?.abort();
                        const closing = this.findOpenSession(message.id);
                        if (closing) {
                            await this.persistSession(closing);
                        }
                        this.openSessions = this.openSessions.filter((s) => s.id !== message.id);
                        if (this.openSessions.length === 0) {
                            this.openSessions.push(createSession());
                        }
                        if (this.activeSessionId === message.id) {
                            this.activeSessionId = this.openSessions[this.openSessions.length - 1].id;
                        }
                        this.postTabs();
                        this.postSessionSnapshot(this.getActiveSession());
                    }
                    break;
                case 'openHistorySession':
                    if (message.id) {
                        let target = this.findOpenSession(message.id);
                        if (!target) {
                            const stored = this.getAllStoredSessions().find((s) => s.id === message.id);
                            if (stored) {
                                target = stored;
                                target.selectedModelId ??= taskRouter_1.AUTO_MODEL_ID;
                                target.localFailureCount ??= 0;
                                target.mode ??= 'ask';
                                this.openSessions.push(target);
                            }
                        }
                        if (target) {
                            this.activeSessionId = target.id;
                            this.postTabs();
                            this.postSessionSnapshot(target);
                        }
                    }
                    break;
                case 'deleteHistorySession': {
                    const all = this.getAllStoredSessions().filter((s) => s.id !== message.id);
                    await this.context.globalState.update(SESSIONS_KEY, all);
                    this.postHistoryList();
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
            this.postEvent(session.id, {
                type: 'error',
                text: String(err instanceof Error ? err.message : err),
            });
            return undefined;
        }
        if (!this.providers[decision.model.provider]) {
            const isCloud = decision.model.tier === 'cloud';
            this.postEvent(session.id, {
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
        const route = this.resolveRoute(session, prompt);
        if (!route) {
            return;
        }
        const { model } = route;
        const provider = this.providers[model.provider];
        if (session.modelHistory.length === 0) {
            session.modelHistory.push({ role: 'system', content: SYSTEM_PROMPTS[session.mode] });
        }
        const payload = (0, context_1.buildPayload)(prompt, (0, context_1.getMaxContextLines)());
        session.modelHistory.push({ role: 'user', content: (0, context_1.applyContext)(payload) });
        session.displayLog.push({ kind: 'user', text: prompt });
        this.setTitleIfNeeded(session, prompt);
        this.postTabs();
        this.postEvent(session.id, { type: 'start', routeReason: route.reason, modelLabel: model.label });
        const abortController = new AbortController();
        this.abortControllers.set(session.id, abortController);
        this.postTabs();
        let fullResponse = '';
        try {
            for await (const delta of provider.streamChat(model.model, session.modelHistory, abortController.signal)) {
                fullResponse += delta;
                this.postEvent(session.id, { type: 'delta', text: delta });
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
                this.postEvent(session.id, { type: 'agent-note', text: 'Stopped.' });
                this.postEvent(session.id, { type: 'done' });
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
                this.postEvent(session.id, { type: 'error', text });
            }
            this.postTabs();
            await this.persistSession(session);
            return;
        }
        this.abortControllers.delete(session.id);
        session.modelHistory.push({ role: 'assistant', content: fullResponse });
        session.displayLog.push({ kind: 'assistant', text: fullResponse });
        const code = extractSoleCodeBlock(fullResponse);
        this.postEvent(session.id, { type: 'done', code });
        this.postTabs();
        await this.persistSession(session);
    }
    /**
     * Agentic loop: repeatedly calls the model with tools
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
        if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
            this.postEvent(session.id, { type: 'error', text: 'Open a workspace folder before using the code agent.' });
            return;
        }
        const route = this.resolveRoute(session, prompt);
        if (!route) {
            return;
        }
        let { model } = route;
        let provider = this.providers[model.provider];
        if (session.modelHistory.length === 0) {
            session.modelHistory.push({ role: 'system', content: SYSTEM_PROMPTS[session.mode] });
        }
        const payload = (0, context_1.buildPayload)(prompt, (0, context_1.getMaxContextLines)());
        session.modelHistory.push({ role: 'user', content: (0, context_1.applyContext)(payload) });
        session.displayLog.push({ kind: 'user', text: prompt });
        this.setTitleIfNeeded(session, prompt);
        this.postTabs();
        this.postEvent(session.id, { type: 'start', routeReason: route.reason, modelLabel: model.label });
        const abortController = new AbortController();
        this.abortControllers.set(session.id, abortController);
        this.postTabs();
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
                    this.postEvent(session.id, { type: 'delta', text: result.content });
                    this.postEvent(session.id, { type: 'done' });
                    this.abortControllers.delete(session.id);
                    this.postTabs();
                    await this.persistSession(session);
                    return;
                }
                session.modelHistory.push({ role: 'assistant', content: result.content, tool_calls: toolCalls });
                if (displayText.trim()) {
                    session.displayLog.push({ kind: 'agent-note', text: displayText });
                    this.postEvent(session.id, { type: 'agent-note', text: displayText });
                }
                let sawToolError = false;
                let taskDoneSummary;
                for (const call of toolCalls) {
                    session.displayLog.push({ kind: 'tool-call', name: call.function.name, args: call.function.arguments });
                    this.postEvent(session.id, { type: 'agent-tool-call', name: call.function.name, args: call.function.arguments });
                    let toolResult;
                    if (call.function.name === 'ask_planner') {
                        const reason = String(call.function.arguments.reason ?? '');
                        const cloudCandidates = (0, router_1.modelsForRole)(this.config.models, ROLE)
                            .filter((m) => m.tier === 'cloud' && this.providers[m.provider])
                            .sort((a, b) => a.costPerMInput - b.costPerMInput);
                        const target = cloudCandidates[0];
                        if (target && target.id !== model.id) {
                            model = target;
                            provider = this.providers[target.provider];
                            const note = `Escalating to ${target.label}: ${reason}`;
                            session.displayLog.push({ kind: 'agent-note', text: note });
                            this.postEvent(session.id, { type: 'agent-note', text: note });
                            toolResult = `Escalated to ${target.label}. Continue the task using this model.`;
                        }
                        else if (target) {
                            toolResult = `Already running on ${model.label}, the strongest available model. Continue with your best effort.`;
                        }
                        else {
                            const note = 'ask_planner: no cloud model is available to escalate to (not configured, or no Claude API key set) — continuing locally.';
                            session.displayLog.push({ kind: 'agent-note', text: note });
                            this.postEvent(session.id, { type: 'agent-note', text: note });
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
                    this.postEvent(session.id, { type: 'agent-tool-result', name: call.function.name, result: truncated });
                    session.modelHistory.push({ role: 'tool', content: truncated, tool_call_id: call.id ?? call.function.name });
                }
                if (taskDoneSummary !== undefined) {
                    session.displayLog.push({ kind: 'assistant', text: taskDoneSummary });
                    this.postEvent(session.id, { type: 'delta', text: taskDoneSummary });
                    this.postEvent(session.id, { type: 'done' });
                    this.abortControllers.delete(session.id);
                    this.postTabs();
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
                        this.postEvent(session.id, { type: 'agent-note', text: `Escalating to ${model.label}: ${nextRoute.reason}` });
                    }
                }
            }
            const stoppedText = `Stopped after ${MAX_AGENT_ITERATIONS} tool-call rounds. Ask a follow-up to continue.`;
            session.displayLog.push({ kind: 'agent-note', text: stoppedText });
            this.postEvent(session.id, { type: 'agent-note', text: stoppedText });
            this.postEvent(session.id, { type: 'done' });
        }
        catch (err) {
            if (abortController.signal.aborted) {
                session.displayLog.push({ kind: 'agent-note', text: 'Stopped.' });
                this.postEvent(session.id, { type: 'agent-note', text: 'Stopped.' });
                this.postEvent(session.id, { type: 'done' });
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
                this.postEvent(session.id, { type: 'error', text });
            }
        }
        finally {
            this.abortControllers.delete(session.id);
            this.postTabs();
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
  .mode-toggle {
    display: flex;
    flex-shrink: 0;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 3px;
    overflow: hidden;
  }
  .mode-toggle button {
    background: transparent;
    color: var(--vscode-foreground);
    border: none;
    padding: 2px 8px;
    font-size: 11px;
    cursor: pointer;
    opacity: 0.7;
  }
  .mode-toggle button + button { border-left: 1px solid var(--vscode-panel-border); }
  .mode-toggle button.active {
    opacity: 1;
    font-weight: 600;
    background: var(--vscode-list-activeSelectionBackground, rgba(128,128,128,0.15));
  }
  .mode-toggle button:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.15)); }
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
  <div class="tab-strip" id="tabStrip"></div>
  <div class="toolbar">
    <div class="mode-toggle" id="modeToggle">
      <button data-mode="ask" id="askModeBtn" title="Ask: plain Q&amp;A, no file edits">Ask</button>
      <button data-mode="agent" id="agentModeBtn" title="Agent: uses tools to read/search/edit the workspace">Agent</button>
    </div>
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
  <div class="route-note" id="routeNote" style="display:none"></div>
  <div class="messages" id="messages"></div>
  <div class="input-row">
    <textarea id="input" placeholder="Ask the model…" rows="1"></textarea>
    <button class="send" id="sendBtn">Send</button>
    <button class="send" id="stopBtn" style="display:none">Stop</button>
  </div>

<script>
  const vscode = acquireVsCodeApi();
  let historyOpen = false;
  let activeSessionId = null;
  let tabs = [];
  let history = [];
  let modelOptionsList = [];
  let assistantBubble = null;
  let assistantText = '';

  const panel = document.getElementById('messages');
  const routeNote = document.getElementById('routeNote');
  const tabStrip = document.getElementById('tabStrip');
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
  const askModeBtn = document.getElementById('askModeBtn');
  const agentModeBtn = document.getElementById('agentModeBtn');

  function activeTab() {
    return tabs.find((t) => t.id === activeSessionId);
  }

  function renderModeToggle() {
    const active = activeTab();
    const mode = active ? active.mode : 'ask';
    askModeBtn.classList.toggle('active', mode === 'ask');
    agentModeBtn.classList.toggle('active', mode === 'agent');
  }

  function setMode(mode) {
    const active = activeTab();
    if (!active || active.mode === mode) return;
    active.mode = mode;
    renderModeToggle();
    vscode.postMessage({ type: 'selectMode', id: active.id, mode });
  }

  askModeBtn.addEventListener('click', () => setMode('ask'));
  agentModeBtn.addEventListener('click', () => setMode('agent'));

  function renderModelSelect() {
    const active = activeTab();
    const selected = active ? active.selectedModelId : 'auto';
    modelSelect.innerHTML = '';
    modelOptionsList.forEach((opt) => {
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
    vscode.postMessage({ type: 'selectModel', id: active.id, modelId: modelSelect.value });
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

  function renderTabStrip() {
    tabStrip.innerHTML = '';
    tabs.forEach((tab) => {
      const chip = document.createElement('div');
      chip.className = 'session-tab' + (tab.id === activeSessionId ? ' active' : '');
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
        vscode.postMessage({ type: 'closeTab', id: tab.id });
      });
      chip.appendChild(close);
      chip.addEventListener('click', () => {
        if (tab.id === activeSessionId) return;
        vscode.postMessage({ type: 'switchTab', id: tab.id });
      });
      tabStrip.appendChild(chip);
    });
    const addBtn = document.createElement('button');
    addBtn.className = 'add-tab-btn';
    addBtn.textContent = '+';
    addBtn.title = 'New chat';
    addBtn.addEventListener('click', () => vscode.postMessage({ type: 'newTab' }));
    tabStrip.appendChild(addBtn);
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
    if (history.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'session-empty';
      empty.textContent = 'No saved sessions yet.';
      sessionPanel.appendChild(empty);
      return;
    }
    history.forEach((s) => {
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
        vscode.postMessage({ type: 'deleteHistorySession', id: s.id });
      });
      row.appendChild(title);
      row.appendChild(time);
      row.appendChild(del);
      row.addEventListener('click', () => {
        vscode.postMessage({ type: 'openHistorySession', id: s.id });
        historyOpen = false;
        historyBtn.classList.remove('active');
        sessionPanel.classList.remove('open');
      });
      sessionPanel.appendChild(row);
    });
  }

  function addMessage(kind, text) {
    const el = document.createElement('div');
    el.className = 'msg ' + kind;
    el.textContent = text;
    panel.appendChild(el);
    panel.scrollTop = panel.scrollHeight;
    return el;
  }

  function renderToolCall(name, args) {
    const el = addMessage('tool-call', '');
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
    addMessage('user', text);
    input.value = '';
    autoResize();
    vscode.postMessage({ type: 'send', prompt: text });
  }

  sendBtn.addEventListener('click', send);
  stopBtn.addEventListener('click', () =>
    vscode.postMessage({ type: 'stop', sessionId: activeSessionId })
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

  function replaySnapshot(events) {
    panel.innerHTML = '';
    assistantBubble = null;
    assistantText = '';
    (events || []).forEach((ev) => {
      if (ev.kind === 'user') addMessage('user', ev.text || '');
      else if (ev.kind === 'assistant') addMessage('assistant', ev.text || '');
      else if (ev.kind === 'agent-note') addMessage('agent-note', ev.text || '');
      else if (ev.kind === 'tool-call') renderToolCall(ev.name, ev.args);
      else if (ev.kind === 'tool-result') addMessage('tool-result', ev.text || '');
      else if (ev.kind === 'error') addMessage('error', ev.text || '');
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
      modelOptionsList = msg.options;
      renderModelSelect();
      return;
    }
    if (msg.type === 'tabs') {
      tabs = msg.tabs;
      activeSessionId = msg.activeId;
      renderTabStrip();
      renderModelSelect();
      renderModeToggle();
      updateSendState();
      return;
    }
    if (msg.type === 'history-list') {
      history = msg.sessions;
      if (historyOpen) renderHistoryPanel();
      return;
    }
    if (msg.type === 'session-snapshot') {
      replaySnapshot(msg.events);
      renderModelSelect();
      renderModeToggle();
      updateSendState();
      return;
    }
    // Per-session streaming events: only render if this event belongs to the
    // currently active tab — otherwise it's processing in the background and
    // only the tab spinner reflects it.
    if (msg.sessionId && msg.sessionId !== activeSessionId) {
      return;
    }
    if (msg.type === 'start') {
      assistantBubble = null;
      assistantText = '';
      if (msg.routeReason) {
        routeNote.textContent = (msg.modelLabel || '') + ' — ' + msg.routeReason;
        routeNote.style.display = 'block';
      }
    } else if (msg.type === 'delta') {
      if (!assistantBubble) {
        assistantBubble = addMessage('assistant', '');
        assistantText = '';
      }
      assistantText += msg.text;
      assistantBubble.textContent = assistantText;
      panel.scrollTop = panel.scrollHeight;
    } else if (msg.type === 'agent-note') {
      assistantBubble = null;
      addMessage('agent-note', msg.text);
    } else if (msg.type === 'agent-tool-call') {
      assistantBubble = null;
      renderToolCall(msg.name, msg.args);
    } else if (msg.type === 'agent-tool-result') {
      addMessage('tool-result', msg.result);
    } else if (msg.type === 'done') {
      if (msg.code) {
        const btn = document.createElement('button');
        btn.className = 'apply-btn';
        btn.textContent = 'Apply to active editor';
        btn.addEventListener('click', () => vscode.postMessage({ type: 'apply', code: msg.code }));
        panel.lastElementChild.appendChild(document.createElement('br'));
        panel.lastElementChild.appendChild(btn);
      }
    } else if (msg.type === 'error') {
      addMessage('error', msg.text);
      if (/Claude API key/.test(msg.text || '')) {
        const btn = document.createElement('button');
        btn.className = 'apply-btn';
        btn.textContent = 'Set Claude API key…';
        btn.addEventListener('click', () => vscode.postMessage({ type: 'openApiKeyCommand' }));
        panel.lastElementChild.appendChild(document.createElement('br'));
        panel.lastElementChild.appendChild(btn);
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