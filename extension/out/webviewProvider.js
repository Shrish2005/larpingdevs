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
const CODE_BLOCK_RE = /```[a-zA-Z0-9_+-]*\n([\s\S]*?)```/g;
/** Returns the single fenced code block's contents, or undefined if there isn't exactly one. */
function extractSoleCodeBlock(markdown) {
    const matches = [...markdown.matchAll(CODE_BLOCK_RE)];
    if (matches.length !== 1) {
        return undefined;
    }
    return matches[0][1].replace(/\n$/, '');
}
class BankLocalViewProvider {
    extensionUri;
    static viewType = 'bankLocal.panel';
    view;
    config;
    history = { general: [], code: [] };
    activeAbort = {};
    constructor(extensionUri) {
        this.extensionUri = extensionUri;
        this.config = (0, router_1.loadModelsConfig)();
    }
    resolveWebviewView(webviewView) {
        this.view = webviewView;
        webviewView.webview.options = { enableScripts: true };
        webviewView.webview.html = this.renderHtml();
        webviewView.webview.onDidReceiveMessage(async (message) => {
            switch (message.type) {
                case 'ready':
                    this.postStatus();
                    break;
                case 'send':
                    if (message.role === 'code') {
                        await this.handleAgentSend(message.prompt);
                    }
                    else {
                        await this.handleSend(message.role, message.prompt);
                    }
                    break;
                case 'checkStatus':
                    this.postStatus();
                    break;
                case 'apply':
                    await this.applyCodeBlock(message.code);
                    break;
                case 'stop':
                    this.activeAbort[message.role]?.abort();
                    break;
                case 'clear':
                    this.history[message.role] = [];
                    break;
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
    async handleSend(role, prompt) {
        if (!this.view) {
            return;
        }
        let roleConfig;
        try {
            roleConfig = (0, router_1.resolveRole)(this.config, role);
        }
        catch (err) {
            this.view.webview.postMessage({ type: 'error', role, text: String(err instanceof Error ? err.message : err) });
            return;
        }
        const roleHistory = this.history[role];
        if (roleHistory.length === 0) {
            roleHistory.push({ role: 'system', content: SYSTEM_PROMPTS[role] });
        }
        roleHistory.push({ role: 'user', content: prompt });
        this.view.webview.postMessage({ type: 'start', role });
        const abortController = new AbortController();
        this.activeAbort.general = abortController;
        let fullResponse = '';
        try {
            for await (const delta of (0, ollamaClient_1.streamChat)(this.config.endpoint, roleConfig.model, roleHistory, abortController.signal)) {
                fullResponse += delta;
                this.view.webview.postMessage({ type: 'delta', role, text: delta });
            }
        }
        catch (err) {
            if (!abortController.signal.aborted) {
                this.view.webview.postMessage({
                    type: 'error',
                    role,
                    text: `Local model request failed: ${String(err instanceof Error ? err.message : err)}. ` +
                        `Make sure Ollama is running and "${roleConfig.model}" has been pulled (see scripts/setup-local-models.sh).`,
                });
            }
            delete this.activeAbort.general;
            return;
        }
        delete this.activeAbort.general;
        roleHistory.push({ role: 'assistant', content: fullResponse });
        const code = extractSoleCodeBlock(fullResponse);
        this.view.webview.postMessage({ type: 'done', role, code });
    }
    /**
     * Agentic loop for the Code role: repeatedly calls the model with tools
     * (list_files/read_file/search_code/write_file), executing each requested
     * tool call and feeding the result back, until the model responds with
     * plain text and no further tool calls (or the iteration cap is hit).
     */
    async handleAgentSend(prompt) {
        if (!this.view) {
            return;
        }
        const role = 'code';
        let roleConfig;
        try {
            roleConfig = (0, router_1.resolveRole)(this.config, role);
        }
        catch (err) {
            this.view.webview.postMessage({ type: 'error', role, text: String(err instanceof Error ? err.message : err) });
            return;
        }
        if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
            this.view.webview.postMessage({ type: 'error', role, text: 'Open a workspace folder before using the code agent.' });
            return;
        }
        const roleHistory = this.history[role];
        if (roleHistory.length === 0) {
            roleHistory.push({ role: 'system', content: SYSTEM_PROMPTS[role] });
        }
        roleHistory.push({ role: 'user', content: prompt });
        this.view.webview.postMessage({ type: 'start', role });
        const abortController = new AbortController();
        this.activeAbort.code = abortController;
        try {
            for (let iteration = 0; iteration < MAX_AGENT_ITERATIONS; iteration++) {
                const result = await (0, ollamaClient_1.chatWithTools)(this.config.endpoint, roleConfig.model, roleHistory, tools_1.TOOL_DEFINITIONS, abortController.signal);
                if (!result.tool_calls || result.tool_calls.length === 0) {
                    roleHistory.push({ role: 'assistant', content: result.content });
                    this.view.webview.postMessage({ type: 'delta', role, text: result.content });
                    this.view.webview.postMessage({ type: 'done', role });
                    delete this.activeAbort.code;
                    return;
                }
                roleHistory.push({ role: 'assistant', content: result.content, tool_calls: result.tool_calls });
                if (result.content.trim()) {
                    this.view.webview.postMessage({ type: 'agent-note', role, text: result.content });
                }
                for (const call of result.tool_calls) {
                    this.view.webview.postMessage({
                        type: 'agent-tool-call',
                        role,
                        name: call.function.name,
                        args: call.function.arguments,
                    });
                    const toolResult = await (0, tools_1.executeTool)(call.function.name, call.function.arguments);
                    const truncated = toolResult.length > MAX_TOOL_RESULT_CHARS
                        ? toolResult.slice(0, MAX_TOOL_RESULT_CHARS) + '\n… (truncated)'
                        : toolResult;
                    this.view.webview.postMessage({ type: 'agent-tool-result', role, name: call.function.name, result: truncated });
                    roleHistory.push({ role: 'tool', content: truncated, tool_call_id: call.id ?? call.function.name });
                }
            }
            this.view.webview.postMessage({
                type: 'agent-note',
                role,
                text: `Stopped after ${MAX_AGENT_ITERATIONS} tool-call rounds. Ask a follow-up to continue.`,
            });
            this.view.webview.postMessage({ type: 'done', role });
        }
        catch (err) {
            if (!abortController.signal.aborted) {
                this.view.webview.postMessage({
                    type: 'error',
                    role,
                    text: `Local model request failed: ${String(err instanceof Error ? err.message : err)}. ` +
                        `Make sure Ollama is running and "${roleConfig.model}" has been pulled (see scripts/setup-local-models.sh).`,
                });
            }
            else {
                this.view.webview.postMessage({ type: 'agent-note', role, text: 'Stopped.' });
                this.view.webview.postMessage({ type: 'done', role });
            }
        }
        finally {
            delete this.activeAbort.code;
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
  const sending = { general: false, code: false };
  const assistantBubble = { general: null, code: null };
  const assistantText = { general: '', code: '' };

  const tabs = document.querySelectorAll('.tab');
  const panels = { general: document.getElementById('messages-general'), code: document.getElementById('messages-code') };
  const input = document.getElementById('input');
  const sendBtn = document.getElementById('sendBtn');
  const stopBtn = document.getElementById('stopBtn');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      currentRole = tab.dataset.role;
      panels.general.style.display = currentRole === 'general' ? 'flex' : 'none';
      panels.code.style.display = currentRole === 'code' ? 'flex' : 'none';
      updateSendState();
    });
  });

  function addMessage(role, kind, text) {
    const el = document.createElement('div');
    el.className = 'msg ' + kind;
    el.textContent = text;
    panels[role].appendChild(el);
    panels[role].scrollTop = panels[role].scrollHeight;
    return el;
  }

  function updateSendState() {
    const busy = sending[currentRole];
    sendBtn.disabled = busy;
    sendBtn.style.display = busy ? 'none' : 'inline-block';
    stopBtn.style.display = busy ? 'inline-block' : 'none';
  }

  function send() {
    const text = input.value.trim();
    if (!text || sending[currentRole]) return;
    addMessage(currentRole, 'user', text);
    input.value = '';
    autoResize();
    sending[currentRole] = true;
    updateSendState();
    vscode.postMessage({ type: 'send', role: currentRole, prompt: text });
  }

  sendBtn.addEventListener('click', send);
  stopBtn.addEventListener('click', () => vscode.postMessage({ type: 'stop', role: currentRole }));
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
    } else if (msg.type === 'start') {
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
      const el = addMessage(msg.role, 'tool-call', '');
      const label = document.createElement('span');
      label.className = 'tool-label';
      label.textContent = '▶ ' + msg.name;
      el.appendChild(label);
      const argsStr = (() => { try { return JSON.stringify(msg.args || {}); } catch { return ''; } })();
      if (argsStr && argsStr !== '{}') {
        el.appendChild(document.createTextNode(' ' + argsStr));
      }
    } else if (msg.type === 'agent-tool-result') {
      addMessage(msg.role, 'tool-result', msg.result);
    } else if (msg.type === 'done') {
      sending[msg.role] = false;
      updateSendState();
      if (msg.code) {
        const btn = document.createElement('button');
        btn.className = 'apply-btn';
        btn.textContent = 'Apply to active editor';
        btn.addEventListener('click', () => vscode.postMessage({ type: 'apply', code: msg.code }));
        panels[msg.role].lastElementChild.appendChild(document.createElement('br'));
        panels[msg.role].lastElementChild.appendChild(btn);
      }
    } else if (msg.type === 'error') {
      sending[msg.role] = false;
      updateSendState();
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