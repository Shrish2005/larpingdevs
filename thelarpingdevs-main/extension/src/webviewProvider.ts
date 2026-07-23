import * as vscode from 'vscode';
import { AUTO_MODEL_ID, RouteDecision, cheapestCloudModel, chooseModel } from './taskRouter';
import { CostTracker } from './costTracker';
import { ChatMessage, ToolCall } from './ollamaClient';
import { buildProviders } from './providers/registry';
import { ChatProvider } from './providers/types';
import { loadModelsConfig, modelsForRole, ModelSpec, ModelsConfig, Role } from './router';
import { TOOL_DEFINITIONS, executeTool } from './tools';
import {
  AgentRunStats,
  classifyToolCall,
  decideAgentStep,
  formatCompletionSummary,
  formatIterationLimitMessage,
} from './agentGuards';

const TOOL_NAMES = new Set(TOOL_DEFINITIONS.map((t) => t.function.name));

/**
 * Small/local models often don't use Ollama's native tool_calls field and
 * instead just write the call as JSON text in their content (e.g. wrapped in
 * a ```json fence, or bare). This recovers a usable ToolCall from that text
 * so the agent loop still executes it, instead of treating the raw JSON as
 * the model's final answer.
 */
function parseFallbackToolCalls(content: string): { calls: ToolCall[]; remainder: string } | undefined {
  const fenceMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
  const jsonText = fenceMatch ? fenceMatch[1].trim() : undefined;
  const braceStart = content.indexOf('{');
  const braceEnd = content.lastIndexOf('}');
  const bareText = braceStart !== -1 && braceEnd > braceStart ? content.slice(braceStart, braceEnd + 1) : undefined;
  const candidate = jsonText ?? bareText;
  if (!candidate) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return undefined;
  }

  const items = Array.isArray(parsed) ? parsed : [parsed];
  const calls: ToolCall[] = [];
  for (const item of items) {
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const name = typeof obj.name === 'string' ? obj.name : typeof obj.tool === 'string' ? obj.tool : undefined;
      const args = (obj.arguments ?? obj.parameters ?? {}) as Record<string, unknown>;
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

const SYSTEM_PROMPTS: Record<Role, string> = {
  general:
    'You are a helpful assistant for bank staff. Answer clearly and concisely. ' +
    'Do not fabricate figures, policies, or regulations; say when you are unsure. ' +
    'You have no tools in this mode: you cannot read, search, or edit any file, and nothing you say changes the ' +
    'workspace. If the user asks you to change code, add/remove something from a file, or otherwise touch the ' +
    'project, do not describe it as done — tell them plainly that this chat cannot make that change, and to ' +
    'switch this tab to "Agent" mode (or use the Code tab) to actually do it.',
  code:
    'You are operating in Agent mode inside an existing repository, with direct access to the open workspace via ' +
    'tools: list_files, read_file, search_code, search_definition, edit_file, write_file, and quality_check. The ' +
    'user has already authorized normal workspace file changes needed to complete their request by selecting ' +
    'Agent mode — do not ask permission again for an ordinary requested edit; only pause and ask when an action ' +
    'is destructive, security-sensitive (credentials, secrets, dependency manifests), reaches outside the ' +
    'workspace, or goes beyond what was actually requested.\n\n' +
    'Required workflow for any change: (1) search for the implementation — call search_code with keywords from ' +
    'the error message, symptom, or feature name (e.g. "TypeError, handleSubmit, null pointer") to locate the ' +
    'relevant files, then search_definition on any suspicious symbol to jump to where it is actually defined; ' +
    '(2) read_file the relevant file to see its exact current text; (3) determine the smallest safe edit; ' +
    '(4) invoke edit_file with the exact broken snippet as old_content (copied verbatim, matching whitespace) ' +
    'and the fix as new_content — prefer this over write_file for existing files since it touches only what is ' +
    'broken, and use write_file only for a brand-new file or an intentional full rewrite; (5) call quality_check ' +
    'right after — it is a loopback check for merge markers, leftover debug statements, unbalanced braces, and ' +
    'real type errors — and fix anything it reports with another edit_file, checking again until it is clean; ' +
    '(6) search_code again for any other reference to what you just changed that also needs updating; ' +
    '(7) once nothing is left to change, finish with a summary of what you changed and why.\n\n' +
    'Do not stop after describing a change — once you have identified the correct fix, invoke the tool. Do not ' +
    'print a proposed tool call as text (e.g. writing "edit_file({...})" in your reply); actually call it through ' +
    'the tool-calling interface. Do not ask "Would you like me to make the change?", "Should I modify the ' +
    'file?", or "Let me know if you want me to proceed" for a normal requested edit — that permission was already ' +
    'given. Call exactly one tool at a time and wait for its result before deciding the next step. Never say a ' +
    'file was changed, removed, added, or fixed unless you have already called write_file or edit_file in this ' +
    'same conversation and seen its result — describing a change in words is not the same as making it, and ' +
    'claiming success without calling the tool is a serious failure. If you have not yet called a tool, you have ' +
    'not changed anything.',
};

const MAX_AGENT_ITERATIONS = 12;
const MAX_COMPLETION_NUDGES = 2;
const MAX_TOOL_RESULT_CHARS = 4000;
const SESSIONS_KEY = 'bankLocal.sessions';
const MAX_STORED_SESSIONS = 100;

const CODE_BLOCK_RE = /```[a-zA-Z0-9_+-]*\n([\s\S]*?)```/g;

/** Returns the single fenced code block's contents, or undefined if there isn't exactly one. */
function extractSoleCodeBlock(markdown: string): string | undefined {
  const matches = [...markdown.matchAll(CODE_BLOCK_RE)];
  if (matches.length !== 1) {
    return undefined;
  }
  return matches[0][1].replace(/\n$/, '');
}

interface DisplayEvent {
  kind: 'user' | 'assistant' | 'tool-call' | 'tool-result' | 'agent-note' | 'error';
  text?: string;
  name?: string;
  args?: Record<string, unknown>;
}

/** "ask" returns a single response and stops; "agent" loops with tools (writing files, running quality_check) until done. */
export type SessionMode = 'ask' | 'agent';

interface StoredSession {
  id: string;
  role: Role;
  title: string;
  createdAt: number;
  updatedAt: number;
  modelHistory: ChatMessage[];
  displayLog: DisplayEvent[];
  /** "auto" or a specific ModelSpec.id — which model this session's tab is pinned to. */
  selectedModelId: string;
  /** Local tool-call/parse failures seen so far, used by the router to decide when to escalate to cloud. */
  localFailureCount: number;
  /** Whether sending a prompt in this tab returns one answer ("ask") or runs the tool-using agent loop ("agent"). */
  mode: SessionMode;
}

function makeSessionId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function createSession(role: Role): StoredSession {
  const now = Date.now();
  return {
    id: makeSessionId(),
    role,
    title: 'New chat',
    createdAt: now,
    updatedAt: now,
    modelHistory: [],
    displayLog: [],
    selectedModelId: AUTO_MODEL_ID,
    localFailureCount: 0,
    mode: role === 'code' ? 'agent' : 'ask',
  };
}

function modelOptions(models: ModelSpec[], role: Role): Array<{ id: string; label: string; tier: string }> {
  return [
    { id: AUTO_MODEL_ID, label: 'Auto (cheapest that can do the job)', tier: 'auto' },
    ...modelsForRole(models, role).map((m) => ({ id: m.id, label: m.label, tier: m.tier })),
  ];
}

/**
 * Sessions are tabs: each has its own id, message log, and abort controller,
 * so switching the active tab never blocks or cancels a request already in
 * flight on another tab — that request keeps streaming into its own session
 * in the background and the tab shows a spinner until it lands.
 */
export class BankLocalViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'bankLocal.panel';

  private view?: vscode.WebviewView;
  private config: ModelsConfig;
  private providers: Record<string, ChatProvider> = {};
  private readonly providersReady: Promise<void>;
  private readonly costTracker: CostTracker;
  private openSessions: Record<Role, StoredSession[]>;
  private activeSessionId: Record<Role, string>;
  private abortControllers = new Map<string, AbortController>();

  constructor(private readonly context: vscode.ExtensionContext) {
    this.config = loadModelsConfig();
    this.costTracker = new CostTracker(context);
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

  private async reloadProviders(): Promise<void> {
    this.providers = await buildProviders(this.config, this.context);
  }

  private findOpenSession(role: Role, id: string): StoredSession | undefined {
    return this.openSessions[role].find((s) => s.id === id);
  }

  private getActiveSession(role: Role): StoredSession {
    const found = this.findOpenSession(role, this.activeSessionId[role]);
    if (found) {
      return found;
    }
    const fresh = createSession(role);
    this.openSessions[role].push(fresh);
    this.activeSessionId[role] = fresh.id;
    return fresh;
  }

  private getAllStoredSessions(): StoredSession[] {
    return this.context.globalState.get<StoredSession[]>(SESSIONS_KEY, []);
  }

  private async persistSession(session: StoredSession): Promise<void> {
    if (session.displayLog.length === 0) {
      return;
    }
    session.updatedAt = Date.now();
    const all = this.getAllStoredSessions();
    const idx = all.findIndex((s) => s.id === session.id);
    if (idx >= 0) {
      all[idx] = session;
    } else {
      all.unshift(session);
    }
    await this.context.globalState.update(SESSIONS_KEY, all.slice(0, MAX_STORED_SESSIONS));
    this.postHistoryList(session.role);
  }

  private postHistoryList(role: Role): void {
    const sessions = this.getAllStoredSessions()
      .filter((s) => s.role === role)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => ({ id: s.id, title: s.title, updatedAt: s.updatedAt }));
    this.view?.webview.postMessage({ type: 'history-list', role, sessions });
  }

  private postTabs(role: Role): void {
    const tabs = this.openSessions[role].map((s) => ({
      id: s.id,
      title: s.title,
      sending: this.abortControllers.has(s.id),
      selectedModelId: s.selectedModelId,
      mode: s.mode,
    }));
    this.view?.webview.postMessage({ type: 'tabs', role, tabs, activeId: this.activeSessionId[role] });
  }

  private postModelOptions(role: Role): void {
    this.view?.webview.postMessage({ type: 'model-options', role, options: modelOptions(this.config.models, role) });
  }

  private postCost(): void {
    this.view?.webview.postMessage({
      type: 'cost',
      totalUsd: this.costTracker.total,
      savedUsd: this.costTracker.saved,
      localCallCount: this.costTracker.localCallCount,
    });
  }

  private postSessionSnapshot(role: Role, session: StoredSession): void {
    this.view?.webview.postMessage({
      type: 'session-snapshot',
      role,
      sessionId: session.id,
      sending: this.abortControllers.has(session.id),
      selectedModelId: session.selectedModelId,
      mode: session.mode,
      events: session.displayLog,
    });
  }

  private postEvent(role: Role, sessionId: string, payload: Record<string, unknown>): void {
    this.view?.webview.postMessage({ role, sessionId, ...payload });
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = this.renderHtml();

    webviewView.webview.onDidReceiveMessage(async (message) => {
      const role = message.role as Role | undefined;
      switch (message.type) {
        case 'ready':
          // Render immediately from local state; provider status (which may
          // touch network/secret-storage, both bounded but not instant) fills
          // in separately so a slow keyring or unreachable endpoint never
          // blocks the panel from showing tabs and the model picker.
          this.postCost();
          (['general', 'code'] as Role[]).forEach((r) => {
            this.postModelOptions(r);
            this.postTabs(r);
            this.postSessionSnapshot(r, this.getActiveSession(r));
            this.postHistoryList(r);
          });
          void this.postStatus();
          break;
        case 'send':
          if (role) {
            const session = this.getActiveSession(role);
            if (session.mode === 'agent') {
              await this.handleAgentSend(session, message.prompt);
            } else {
              await this.handleSend(session, message.prompt);
            }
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
        case 'setMode':
          if (role && message.id && (message.mode === 'ask' || message.mode === 'agent')) {
            const target = this.findOpenSession(role, message.id);
            if (target) {
              target.mode = message.mode;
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
                target.selectedModelId ??= AUTO_MODEL_ID;
                target.localFailureCount ??= 0;
                target.mode ??= role === 'code' ? 'agent' : 'ask';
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

  private async postStatus(): Promise<void> {
    await this.providersReady;
    const results = await Promise.all(
      Object.entries(this.providers).map(async ([name, provider]) => ({ name, ...(await provider.checkStatus()) }))
    );
    const configuredCloudProviders = Object.entries(this.config.providers).filter(([, p]) => p.type === 'anthropic');
    const missingCloud = configuredCloudProviders.filter(([name]) => !this.providers[name]);
    this.view?.webview.postMessage({
      type: 'status',
      providers: results,
      missingCloudProviders: missingCloud.map(([name]) => name),
    });
  }

  private async applyCodeBlock(code: string): Promise<void> {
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

  private setTitleIfNeeded(session: StoredSession, prompt: string): void {
    if (session.title === 'New chat') {
      session.title = prompt.length > 60 ? prompt.slice(0, 5) + '…' : prompt;
    }
  }

  /** Resolves which model handles this send, and the provider that serves it — or an explanatory error. */
  private resolveRoute(session: StoredSession, prompt: string): RouteDecision | undefined {
    let decision: RouteDecision;
    try {
      decision = chooseModel(this.config.models, this.config.routing, {
        role: session.role,
        requestedModelId: session.selectedModelId,
        prompt,
        recentLocalFailures: session.localFailureCount,
      });
    } catch (err) {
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

  /**
   * Records this call's usage against the right ledger: actual $ spent for a
   * cloud model, or $ avoided (vs. the cloud tier auto-routing would
   * otherwise have escalated to for this role) for a local model.
   */
  private recordUsage(role: Role, model: ModelSpec, usage?: { inputTokens: number; outputTokens: number }): void {
    if (!usage) {
      return;
    }
    if (model.tier === 'cloud') {
      this.costTracker.record(model, usage.inputTokens, usage.outputTokens);
    } else {
      const reference = cheapestCloudModel(this.config.models, role);
      if (reference) {
        this.costTracker.recordLocal(reference, usage.inputTokens, usage.outputTokens);
      }
    }
    this.postCost();
  }

  private async handleSend(session: StoredSession, prompt: string): Promise<void> {
    if (!this.view) {
      return;
    }
    await this.providersReady;
    const role = session.role;
    session.localFailureCount = Math.max(0, session.localFailureCount - 1);
    const route = this.resolveRoute(session, prompt);
    if (!route) {
      return;
    }
    const { model } = route;
    const provider = this.providers[model.provider];

    if (session.modelHistory.length === 0) {
      session.modelHistory.push({ role: 'system', content: SYSTEM_PROMPTS[role] });
    }
    session.modelHistory.push({ role: 'user', content: prompt });
    session.displayLog.push({ kind: 'user', text: prompt });
    this.setTitleIfNeeded(session, prompt);
    this.postTabs(role);
    this.postEvent(role, session.id, { type: 'start', routeReason: route.reason, modelLabel: model.label });

    const abortController = new AbortController();
    this.abortControllers.set(session.id, abortController);
    this.postTabs(role);

    let fullResponse = '';
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    try {
      const stream = provider.streamChat(model.model, session.modelHistory, abortController.signal);
      let next = await stream.next();
      while (!next.done) {
        fullResponse += next.value;
        this.postEvent(role, session.id, { type: 'delta', text: next.value });
        next = await stream.next();
      }
      usage = next.value;
    } catch (err) {
      this.abortControllers.delete(session.id);
      if (abortController.signal.aborted) {
        if (fullResponse.trim()) {
          session.modelHistory.push({ role: 'assistant', content: fullResponse });
          session.displayLog.push({ kind: 'assistant', text: fullResponse });
        }
        session.displayLog.push({ kind: 'agent-note', text: 'Stopped.' });
        this.postEvent(role, session.id, { type: 'agent-note', text: 'Stopped.' });
        this.postEvent(role, session.id, { type: 'done' });
      } else {
        if (model.tier === 'local') {
          session.localFailureCount += 1;
        }
        const text =
          `${model.label} request failed: ${String(err instanceof Error ? err.message : err)}. ` +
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
    this.recordUsage(role, model, usage);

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
  private async handleAgentSend(session: StoredSession, prompt: string): Promise<void> {
    if (!this.view) {
      return;
    }
    await this.providersReady;
    const role = session.role;
    if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
      this.postEvent(role, session.id, { type: 'error', text: 'Open a workspace folder before using agent mode.' });
      return;
    }
    // Local tool-call failures decay by one each new message instead of accumulating forever — a
    // couple of hiccups on one confusing prompt shouldn't permanently pin this chat to cloud-only
    // routing. A genuinely broken local setup keeps failing every message and stays escalated;
    // a one-off gets forgiven within a couple of messages.
    session.localFailureCount = Math.max(0, session.localFailureCount - 1);
    const route = this.resolveRoute(session, prompt);
    if (!route) {
      return;
    }
    let { model } = route;
    let provider = this.providers[model.provider];

    if (session.modelHistory.length === 0) {
      session.modelHistory.push({ role: 'system', content: SYSTEM_PROMPTS[role] });
    }
    session.modelHistory.push({ role: 'user', content: prompt });
    session.displayLog.push({ kind: 'user', text: prompt });
    this.setTitleIfNeeded(session, prompt);
    this.postTabs(role);
    this.postEvent(role, session.id, { type: 'start', routeReason: route.reason, modelLabel: model.label });

    const abortController = new AbortController();
    this.abortControllers.set(session.id, abortController);
    this.postTabs(role);

    let completionNudges = 0;
    const stats: AgentRunStats = {
      toolsInvoked: 0,
      toolsSucceeded: 0,
      filesRead: [],
      filesChanged: [],
      validationRun: false,
      iterations: 0,
      approvalState: 'none',
      finalStatus: 'completed',
    };

    const finalizeWithSummary = async (status: 'completed' | 'partial' | 'failed' | 'awaiting_approval') => {
      stats.finalStatus = status;
      const summary = formatCompletionSummary(stats);
      session.displayLog.push({ kind: 'agent-note', text: summary });
      this.postEvent(role, session.id, { type: 'agent-note', text: summary });
      this.postEvent(role, session.id, { type: 'done' });
      this.abortControllers.delete(session.id);
      this.postTabs(role);
      await this.persistSession(session);
    };

    try {
      for (let iteration = 0; iteration < MAX_AGENT_ITERATIONS; iteration++) {
        stats.iterations = iteration + 1;
        const result = await provider.chatWithTools(
          model.model,
          session.modelHistory,
          TOOL_DEFINITIONS,
          abortController.signal
        );
        this.recordUsage(role, model, result.usage);

        let toolCalls = result.tool_calls;
        let displayText = result.content;
        if (!toolCalls || toolCalls.length === 0) {
          const fallback = parseFallbackToolCalls(result.content);
          if (fallback) {
            toolCalls = fallback.calls;
            displayText = fallback.remainder;
          } else if (model.tier === 'local' && !result.content.trim()) {
            // Empty response with no recoverable tool call — a common local-model failure mode.
            session.localFailureCount += 1;
          }
        }

        const madeFileChange = stats.filesChanged.length > 0;
        const decision = decideAgentStep({
          hasToolCalls: !!toolCalls && toolCalls.length > 0,
          responseText: result.content,
          madeFileChange,
          completionNudges,
          maxCompletionNudges: MAX_COMPLETION_NUDGES,
          toolsInvokedSoFar: stats.toolsInvoked,
        });

        if (decision.action === 'nudge-continue') {
          completionNudges += 1;
          session.modelHistory.push({ role: 'assistant', content: result.content });
          session.modelHistory.push({ role: 'user', content: decision.message });
          const note = '⚠️ Model described/proposed a change without calling a tool — asking it to actually execute it.';
          session.displayLog.push({ kind: 'agent-note', text: note });
          this.postEvent(role, session.id, { type: 'agent-note', text: note });
          continue;
        }

        if (decision.action === 'finalize') {
          if (decision.warning) {
            session.displayLog.push({ kind: 'agent-note', text: decision.warning });
            this.postEvent(role, session.id, { type: 'agent-note', text: decision.warning });
          }
          session.modelHistory.push({ role: 'assistant', content: result.content });
          session.displayLog.push({ kind: 'assistant', text: result.content });
          this.postEvent(role, session.id, { type: 'delta', text: result.content });
          await finalizeWithSummary(decision.status);
          return;
        }

        // decision.action === 'execute-tools'
        session.modelHistory.push({ role: 'assistant', content: result.content, tool_calls: toolCalls });
        if (displayText.trim()) {
          session.displayLog.push({ kind: 'agent-note', text: displayText });
          this.postEvent(role, session.id, { type: 'agent-note', text: displayText });
        }

        let sawToolError = false;
        let pausedForApproval: string | undefined;
        for (const call of toolCalls!) {
          const approval = classifyToolCall(call.function.name, call.function.arguments);
          if (approval.requiresApproval) {
            stats.approvalState = 'pending';
            pausedForApproval = approval.reason;
            const note = `⏸ ${approval.reason} Reply to approve this specific change, or ask for something else.`;
            session.displayLog.push({ kind: 'agent-note', text: note });
            this.postEvent(role, session.id, { type: 'agent-note', text: note });
            session.modelHistory.push({
              role: 'tool',
              content: `Not executed — requires explicit user approval: ${approval.reason}`,
              tool_call_id: call.id ?? call.function.name,
            });
            break;
          }

          stats.toolsInvoked += 1;
          session.displayLog.push({ kind: 'tool-call', name: call.function.name, args: call.function.arguments });
          this.postEvent(role, session.id, { type: 'agent-tool-call', name: call.function.name, args: call.function.arguments });
          const toolResult = await executeTool(call.function.name, call.function.arguments, 'agent');
          const toolFailed = toolResult.startsWith('Error running') || toolResult.startsWith('Unknown tool');
          if (toolFailed) {
            sawToolError = true;
          } else {
            stats.toolsSucceeded += 1;
            const path = typeof call.function.arguments.path === 'string' ? call.function.arguments.path : undefined;
            if (path && call.function.name === 'read_file' && !stats.filesRead.includes(path)) {
              stats.filesRead.push(path);
            } else if (path && (call.function.name === 'write_file' || call.function.name === 'edit_file') && !stats.filesChanged.includes(path)) {
              stats.filesChanged.push(path);
            } else if (call.function.name === 'quality_check') {
              stats.validationRun = true;
              stats.validationPassed = !/error|possibly unbalanced|unresolved merge|leftover "debugger|invalid json/i.test(
                toolResult
              );
            }
          }
          const truncated =
            toolResult.length > MAX_TOOL_RESULT_CHARS
              ? toolResult.slice(0, MAX_TOOL_RESULT_CHARS) + '\n… (truncated)'
              : toolResult;
          session.displayLog.push({ kind: 'tool-result', name: call.function.name, text: truncated });
          this.postEvent(role, session.id, { type: 'agent-tool-result', name: call.function.name, result: truncated });
          session.modelHistory.push({ role: 'tool', content: truncated, tool_call_id: call.id ?? call.function.name });
        }

        if (pausedForApproval) {
          await finalizeWithSummary('awaiting_approval');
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

      const limit = formatIterationLimitMessage(MAX_AGENT_ITERATIONS, stats.filesChanged.length > 0);
      session.displayLog.push({ kind: 'agent-note', text: limit.text });
      this.postEvent(role, session.id, { type: 'agent-note', text: limit.text });
      await finalizeWithSummary(limit.status);
      return;
    } catch (err) {
      if (abortController.signal.aborted) {
        session.displayLog.push({ kind: 'agent-note', text: 'Stopped.' });
        this.postEvent(role, session.id, { type: 'agent-note', text: 'Stopped.' });
        this.postEvent(role, session.id, { type: 'done' });
      } else {
        if (model.tier === 'local') {
          session.localFailureCount += 1;
        }
        const text =
          `${model.label} request failed: ${String(err instanceof Error ? err.message : err)}. ` +
          (model.tier === 'local'
            ? 'Make sure Ollama is running and the model has been pulled (see scripts/setup-local-models.sh).'
            : 'Check your Claude API key and network connection.');
        session.displayLog.push({ kind: 'error', text });
        this.postEvent(role, session.id, { type: 'error', text });
      }
    } finally {
      this.abortControllers.delete(session.id);
      this.postTabs(role);
      await this.persistSession(session);
    }
  }

  private renderHtml(): string {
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
  .savings-badge { color: var(--vscode-charts-green, #3fb950); opacity: 0.9; margin-left: auto; }
  .mode-toggle {
    display: flex;
    flex-shrink: 0;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 3px;
    overflow: hidden;
  }
  .mode-btn {
    background: transparent;
    color: var(--vscode-foreground);
    opacity: 0.7;
    border: none;
    padding: 2px 8px;
    font-size: 11px;
    cursor: pointer;
  }
  .mode-btn:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.15)); }
  .mode-btn.active {
    opacity: 1;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }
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
  .msg.assistant, .msg.agent-note { white-space: normal; }
  .msg.error { background: rgba(248, 81, 73, 0.15); border: 1px solid #f85149; color: var(--vscode-errorForeground, #f85149); }
  .msg code { font-family: var(--vscode-editor-font-family); }
  .inline-code {
    font-family: var(--vscode-editor-font-family);
    background: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.15));
    padding: 1px 4px;
    border-radius: 3px;
    font-size: 12px;
  }
  .code-block {
    margin: 6px 0;
    border-radius: 6px;
    overflow: hidden;
    border: 1px solid var(--vscode-panel-border);
    background: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.1));
  }
  .code-block-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 3px 8px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .code-block-lang {
    font-size: 10px;
    opacity: 0.65;
    font-family: var(--vscode-editor-font-family);
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }
  .code-copy-btn {
    background: transparent;
    color: var(--vscode-foreground);
    opacity: 0.7;
    border: none;
    font-size: 10px;
    cursor: pointer;
    padding: 1px 6px;
  }
  .code-copy-btn:hover { opacity: 1; background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.15)); }
  .code-block pre {
    margin: 0;
    padding: 8px 10px;
    overflow-x: auto;
    font-family: var(--vscode-editor-font-family);
    font-size: 12px;
    line-height: 1.45;
    white-space: pre;
  }
  .code-block pre code { font-family: inherit; }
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
    <div class="mode-toggle" id="modeToggle" title="Ask: one response, no file changes. Agent: uses tools to read/write files and loops until done.">
      <button class="mode-btn" id="modeAskBtn" data-mode="ask">Ask</button>
      <button class="mode-btn" id="modeAgentBtn" data-mode="agent">Agent</button>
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
      <span class="cost-badge" id="costBadge">Cloud spend: $0.0000</span>
      <span class="cost-badge savings-badge" id="savingsBadge" title="Estimated $ avoided by handling requests locally instead of on the cloud model auto-routing would have escalated to">Est. saved: $0.0000</span>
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
  const savingsBadge = document.getElementById('savingsBadge');
  const modeAskBtn = document.getElementById('modeAskBtn');
  const modeAgentBtn = document.getElementById('modeAgentBtn');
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

  function renderModeToggle() {
    const active = activeTab();
    const mode = active ? active.mode : 'ask';
    modeAskBtn.classList.toggle('active', mode === 'ask');
    modeAgentBtn.classList.toggle('active', mode === 'agent');
  }

  function setMode(mode) {
    const active = activeTab();
    if (!active || active.mode === mode) return;
    active.mode = mode;
    renderModeToggle();
    vscode.postMessage({ type: 'setMode', role: currentRole, id: active.id, mode });
  }

  modeAskBtn.addEventListener('click', () => setMode('ask'));
  modeAgentBtn.addEventListener('click', () => setMode('agent'));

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
      renderModeToggle();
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

  let codeBlockCounter = 0;
  const codeBlockSource = {};

  function escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function unescapeHtml(str) {
    return str.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function renderInline(escapedText) {
    return escapedText
      .replace(/\`([^\`\\n]+)\`/g, '<code class="inline-code">$1</code>')
      .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
      .replace(/\\n/g, '<br>');
  }

  // Renders model output (already-escaped for safety) as markdown: fenced code
  // blocks become labeled, copyable <pre><code> panels; everything else gets
  // light inline formatting (bold, inline code) instead of showing up as raw
  // backticks and asterisks.
  function renderMarkdown(raw) {
    const escaped = escapeHtml(raw || '');
    const codeBlockRe = /\`\`\`([a-zA-Z0-9_+-]*)\\n?([\\s\\S]*?)\`\`\`/g;
    let lastIndex = 0;
    let html = '';
    let match;
    while ((match = codeBlockRe.exec(escaped)) !== null) {
      html += renderInline(escaped.slice(lastIndex, match.index));
      const lang = match[1] || 'text';
      const codeEscaped = match[2].replace(/\\n$/, '');
      const id = 'cb' + (codeBlockCounter++);
      codeBlockSource[id] = unescapeHtml(codeEscaped);
      html +=
        '<div class="code-block"><div class="code-block-head"><span class="code-block-lang">' +
        lang +
        '</span><button class="code-copy-btn" data-code-id="' +
        id +
        '">Copy</button></div><pre><code>' +
        codeEscaped +
        '</code></pre></div>';
      lastIndex = codeBlockRe.lastIndex;
    }
    html += renderInline(escaped.slice(lastIndex));
    return html;
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest ? e.target.closest('.code-copy-btn') : null;
    if (!btn) return;
    const code = codeBlockSource[btn.dataset.codeId];
    if (code == null) return;
    navigator.clipboard.writeText(code).then(
      () => {
        const original = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = original; }, 1200);
      },
      () => {}
    );
  });

  function addMessage(role, kind, text, opts) {
    const el = document.createElement('div');
    el.className = 'msg ' + kind;
    if (opts && opts.markdown) {
      el.innerHTML = renderMarkdown(text);
    } else {
      el.textContent = text;
    }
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
      else if (ev.kind === 'assistant') addMessage(role, 'assistant', ev.text || '', { markdown: true });
      else if (ev.kind === 'agent-note') addMessage(role, 'agent-note', ev.text || '', { markdown: true });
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
      costBadge.textContent = 'Cloud spend: $' + msg.totalUsd.toFixed(4);
      const savedText = 'Est. saved: $' + msg.savedUsd.toFixed(4) + ' (' + msg.localCallCount + ' local call' + (msg.localCallCount === 1 ? '' : 's') + ')';
      savingsBadge.textContent = savedText;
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
        renderModeToggle();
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
        renderModeToggle();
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
        assistantBubble[msg.role] = addMessage(msg.role, 'assistant', '', { markdown: true });
        assistantText[msg.role] = '';
      }
      assistantText[msg.role] += msg.text;
      assistantBubble[msg.role].innerHTML = renderMarkdown(assistantText[msg.role]);
      panels[msg.role].scrollTop = panels[msg.role].scrollHeight;
    } else if (msg.type === 'agent-note') {
      assistantBubble[msg.role] = null;
      addMessage(msg.role, 'agent-note', msg.text, { markdown: true });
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
