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
const router_1 = require("./router");
const ollamaClient_1 = require("./ollamaClient");
const tools_1 = require("./tools");
const SYSTEM_PROMPTS = {
    general: 'You are a helpful assistant for bank staff. Answer clearly and concisely. ' +
        'Do not fabricate figures, policies, or regulations; say when you are unsure.',
    code: 'You are a coding agent operating inside VS Code with direct access to the open workspace via tools: ' +
        'list_files, read_file, search_code, and write_file. Investigate the codebase with list_files/read_file/' +
        'search_code before making changes so edits match existing conventions. When asked to make a change, ' +
        'use write_file to apply it directly rather than only describing it — always pass the complete new file ' +
        'contents to write_file, not a diff. Keep edits minimal and directly relevant to the request. After making ' +
        'changes, briefly summarize what you changed and why.',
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
    return { id: makeSessionId(), role, title: 'New chat', createdAt: now, updatedAt: now, modelHistory: [], displayLog: [] };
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
    openSessions;
    activeSessionId;
    abortControllers = new Map();
    constructor(context) {
        this.context = context;
        this.config = (0, router_1.loadModelsConfig)();
        const general = createSession('general');
        const code = createSession('code');
        this.openSessions = { general: [general], code: [code] };
        this.activeSessionId = { general: general.id, code: code.id };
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
        }));
        this.view?.webview.postMessage({ type: 'tabs', role, tabs, activeId: this.activeSessionId[role] });
    }
    postSessionSnapshot(role, session) {
        this.view?.webview.postMessage({
            type: 'session-snapshot',
            role,
            sessionId: session.id,
            sending: this.abortControllers.has(session.id),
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
                    this.postStatus();
                    ['general', 'code'].forEach((r) => {
                        this.postTabs(r);
                        this.postSessionSnapshot(r, this.getActiveSession(r));
                        this.postHistoryList(r);
                    });
                    break;
                case 'send':
                    if (role === 'code') {
                        await this.handleAgentSend(this.getActiveSession('code'), message.prompt);
                    }
                    else if (role === 'general') {
                        await this.handleSend(this.getActiveSession('general'), message.prompt);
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
            }
        });
    }
    async postStatus() {
        try {
            const version = await (0, ollamaClient_1.checkVersion)(this.config.endpoint);
            const roles = Object.entries(this.config.roles).map(([name, cfg]) => ({ name, model: cfg.model }));
            this.view?.webview.postMessage({ type: 'status', ok: true, version, endpoint: this.config.endpoint, roles });
        }
        catch (err) {
            this.view?.webview.postMessage({
                type: 'status',
                ok: false,
                error: String(err instanceof Error ? err.message : err),
                endpoint: this.config.endpoint,
            });
        }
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
    async handleSend(session, prompt) {
        if (!this.view) {
            return;
        }
        const role = 'general';
        let roleConfig;
        try {
            roleConfig = (0, router_1.resolveRole)(this.config, role);
        }
        catch (err) {
            this.postEvent(role, session.id, { type: 'error', text: String(err instanceof Error ? err.message : err) });
            return;
        }
        if (session.modelHistory.length === 0) {
            session.modelHistory.push({ role: 'system', content: SYSTEM_PROMPTS[role] });
        }
        session.modelHistory.push({ role: 'user', content: prompt });
        session.displayLog.push({ kind: 'user', text: prompt });
        this.setTitleIfNeeded(session, prompt);
        this.postTabs(role);
        this.postEvent(role, session.id, { type: 'start' });
        const abortController = new AbortController();
        this.abortControllers.set(session.id, abortController);
        this.postTabs(role);
        let fullResponse = '';
        try {
            for await (const delta of (0, ollamaClient_1.streamChat)(this.config.endpoint, roleConfig.model, session.modelHistory, abortController.signal)) {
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
                const text = `Local model request failed: ${String(err instanceof Error ? err.message : err)}. ` +
                    `Make sure Ollama is running and "${roleConfig.model}" has been pulled (see scripts/setup-local-models.sh).`;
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
     */
    async handleAgentSend(session, prompt) {
        if (!this.view) {
            return;
        }
        const role = 'code';
        let roleConfig;
        try {
            roleConfig = (0, router_1.resolveRole)(this.config, role);
        }
        catch (err) {
            this.postEvent(role, session.id, { type: 'error', text: String(err instanceof Error ? err.message : err) });
            return;
        }
        if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
            this.postEvent(role, session.id, { type: 'error', text: 'Open a workspace folder before using the code agent.' });
            return;
        }
        if (session.modelHistory.length === 0) {
            session.modelHistory.push({ role: 'system', content: SYSTEM_PROMPTS[role] });
        }
        session.modelHistory.push({ role: 'user', content: prompt });
        session.displayLog.push({ kind: 'user', text: prompt });
        this.setTitleIfNeeded(session, prompt);
        this.postTabs(role);
        this.postEvent(role, session.id, { type: 'start' });
        const abortController = new AbortController();
        this.abortControllers.set(session.id, abortController);
        this.postTabs(role);
        try {
            for (let iteration = 0; iteration < MAX_AGENT_ITERATIONS; iteration++) {
                const result = await (0, ollamaClient_1.chatWithTools)(this.config.endpoint, roleConfig.model, session.modelHistory, tools_1.TOOL_DEFINITIONS, abortController.signal);
                if (!result.tool_calls || result.tool_calls.length === 0) {
                    session.modelHistory.push({ role: 'assistant', content: result.content });
                    session.displayLog.push({ kind: 'assistant', text: result.content });
                    this.postEvent(role, session.id, { type: 'delta', text: result.content });
                    this.postEvent(role, session.id, { type: 'done' });
                    this.abortControllers.delete(session.id);
                    this.postTabs(role);
                    await this.persistSession(session);
                    return;
                }
                session.modelHistory.push({ role: 'assistant', content: result.content, tool_calls: result.tool_calls });
                if (result.content.trim()) {
                    session.displayLog.push({ kind: 'agent-note', text: result.content });
                    this.postEvent(role, session.id, { type: 'agent-note', text: result.content });
                }
                for (const call of result.tool_calls) {
                    session.displayLog.push({ kind: 'tool-call', name: call.function.name, args: call.function.arguments });
                    this.postEvent(role, session.id, { type: 'agent-tool-call', name: call.function.name, args: call.function.arguments });
                    const toolResult = await (0, tools_1.executeTool)(call.function.name, call.function.arguments);
                    const truncated = toolResult.length > MAX_TOOL_RESULT_CHARS
                        ? toolResult.slice(0, MAX_TOOL_RESULT_CHARS) + '\n… (truncated)'
                        : toolResult;
                    session.displayLog.push({ kind: 'tool-result', name: call.function.name, text: truncated });
                    this.postEvent(role, session.id, { type: 'agent-tool-result', name: call.function.name, result: truncated });
                    session.modelHistory.push({ role: 'tool', content: truncated, tool_call_id: call.id ?? call.function.name });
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
                const text = `Local model request failed: ${String(err instanceof Error ? err.message : err)}. ` +
                    `Make sure Ollama is running and "${roleConfig.model}" has been pulled (see scripts/setup-local-models.sh).`;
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
    gap: 4px;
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
    align-items: center;
    gap: 6px;
  }
  .status-dot { width: 8px; height: 8px; border-radius: 50%; background: #999; flex-shrink: 0; }
  .status-dot.ok { background: #3fb950; }
  .status-dot.err { background: #f85149; }
  .status a { color: var(--vscode-textLink-foreground); cursor: pointer; margin-left: auto; }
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
    <button class="toolbar-btn" id="historyBtn">History</button>
  </div>
  <div class="session-panel" id="sessionPanel"></div>
  <div class="status">
    <span class="status-dot" id="statusDot"></span>
    <span id="statusText">Checking Ollama…</span>
    <a id="refreshStatus">refresh</a>
  </div>
  <div class="messages" id="messages-general"></div>
  <div class="messages" id="messages-code" style="display:none"></div>
  <div class="input-row">
    <textarea id="input" placeholder="Ask the local model…" rows="1"></textarea>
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
  const assistantBubble = { general: null, code: null };
  const assistantText = { general: '', code: '' };

  const roleTabs = document.querySelectorAll('.tab');
  const panels = { general: document.getElementById('messages-general'), code: document.getElementById('messages-code') };
  const tabStrips = { general: document.getElementById('tabStrip-general'), code: document.getElementById('tabStrip-code') };
  const input = document.getElementById('input');
  const sendBtn = document.getElementById('sendBtn');
  const stopBtn = document.getElementById('stopBtn');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const historyBtn = document.getElementById('historyBtn');
  const sessionPanel = document.getElementById('sessionPanel');

  roleTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      roleTabs.forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      currentRole = tab.dataset.role;
      panels.general.style.display = currentRole === 'general' ? 'flex' : 'none';
      panels.code.style.display = currentRole === 'code' ? 'flex' : 'none';
      tabStrips.general.style.display = currentRole === 'general' ? 'flex' : 'none';
      tabStrips.code.style.display = currentRole === 'code' ? 'flex' : 'none';
      updateSendState();
      if (historyOpen) renderHistoryPanel();
    });
  });

  function isActiveSessionSending() {
    const tabs = tabsByRole[currentRole] || [];
    const active = tabs.find((t) => t.id === activeSessionId[currentRole]);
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
    statusText.textContent = 'Checking Ollama…';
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
      if (msg.ok) {
        statusDot.className = 'status-dot ok';
        const roleSummary = msg.roles.map((r) => r.name + ' → ' + r.model).join(', ');
        statusText.textContent = 'Ollama ' + msg.version + ' · ' + roleSummary;
      } else {
        statusDot.className = 'status-dot err';
        statusText.textContent = 'Unreachable: ' + msg.error;
      }
      return;
    }
    if (msg.type === 'tabs') {
      tabsByRole[msg.role] = msg.tabs;
      activeSessionId[msg.role] = msg.activeId;
      renderTabStrip(msg.role);
      if (msg.role === currentRole) updateSendState();
      return;
    }
    if (msg.type === 'history-list') {
      historyByRole[msg.role] = msg.sessions;
      if (historyOpen && msg.role === currentRole) renderHistoryPanel();
      return;
    }
    if (msg.type === 'session-snapshot') {
      replaySnapshot(msg.role, msg.events);
      if (msg.role === currentRole) updateSendState();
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