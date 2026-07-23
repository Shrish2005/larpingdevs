/**
 * Pure decision logic for the Agent-mode tool loop, kept free of any `vscode` import so it can be
 * unit-tested directly (the rest of the extension is tightly coupled to the VS Code extension host
 * and can't run outside it). webviewProvider.ts is the only caller and does all the actual I/O.
 */

export type AgentMode = 'ask' | 'agent';

export const WRITE_TOOL_NAMES = new Set(['write_file', 'edit_file']);

export function isWriteTool(name: string): boolean {
  return WRITE_TOOL_NAMES.has(name);
}

/**
 * Defense-in-depth: Ask mode never has write tools in its TOOL_DEFINITIONS to begin with, but this
 * is checked again at the dispatch point so a workspace-mutating call can never execute while Ask
 * mode is active, regardless of how it got there.
 */
export function checkToolAllowed(mode: AgentMode, toolName: string): { allowed: boolean; reason?: string } {
  if (mode === 'ask' && isWriteTool(toolName)) {
    return { allowed: false, reason: `"${toolName}" mutates the workspace and is not available in Ask mode.` };
  }
  return { allowed: true };
}

// Files whose contents are credentials, secrets, VCS internals, or dependency manifests — touching
// these via write_file/edit_file pauses for explicit approval rather than executing automatically,
// since they map to the "modifying credentials or secrets" / "installing unexpected dependencies"
// approval boundaries called out for Agent mode.
const SENSITIVE_PATH_RE =
  /(^|[\\/])(\.env(\..*)?|\.git[\\/]|.*\.pem$|.*\.key$|id_rsa(\.pub)?$|.*credentials.*|.*secrets?\.(json|ya?ml|env)$|package(-lock)?\.json$|yarn\.lock$|pnpm-lock\.yaml$)$/i;

export function isSensitivePath(relPath: string): boolean {
  return SENSITIVE_PATH_RE.test(relPath.replace(/\\/g, '/'));
}

export function classifyToolCall(
  name: string,
  args: Record<string, unknown>
): { requiresApproval: boolean; reason?: string } {
  if (isWriteTool(name)) {
    const path = typeof args.path === 'string' ? args.path : '';
    if (path && isSensitivePath(path)) {
      return {
        requiresApproval: true,
        reason: `"${path}" looks like a credentials, secrets, VCS-internal, or dependency-manifest file — pausing for explicit approval before writing to it.`,
      };
    }
  }
  return { requiresApproval: false };
}

/** Past-tense claims that a file was already changed, without ever calling a tool. */
export const CLAIMS_FILE_CHANGE_RE =
  /\b(i(?:'ve| have)\s+(?:removed|deleted|updated|edited|changed|fixed|added|modified)|(?:removed|deleted|updated|edited|modified)\s+the\b|has\s+been\s+(?:removed|deleted|updated|edited|changed|modified)|no longer (?:has|contains|shows|includes))\b/i;

/** Asking the user for permission to do something Agent mode already authorizes. */
export const ASKS_PERMISSION_RE =
  /\b(would you like me to|should i (?:make|modify|proceed|go ahead|apply|call)|do you want me to|let me know if you('d| would) like|shall i proceed|can i (?:go ahead|proceed)|i (?:have not|haven't|has not) (?:made|applied|yet made) (?:the|this|any) change|if (?:so|you (?:want|would like)),? i('ll| will) call)\b/i;

/** Describing/printing a tool call as prose instead of actually invoking it. */
export const PRINTED_TOOL_CALL_RE = /\b(?:i(?:'ll| will)\s+call\s+)?(edit_file|write_file)\s*\(\s*\{/i;

/**
 * A fenced code block in a reply that hasn't invoked any tool yet is a strong tell for a model
 * narrating fabricated "before/after" file content in prose (e.g. "Example of what we might find
 * in X" ... "Modified after removal" ... complete with invented class/element names) instead of
 * actually reading and editing the real file — a real tool-calling turn has no reason to print
 * full file contents itself, since read_file/edit_file/write_file already do that.
 */
const CONTAINS_CODE_FENCE_RE = /```/;

export function describesUnexecutedChange(text: string, toolsInvokedSoFar = 0): boolean {
  if (CLAIMS_FILE_CHANGE_RE.test(text) || ASKS_PERMISSION_RE.test(text) || PRINTED_TOOL_CALL_RE.test(text)) {
    return true;
  }
  return toolsInvokedSoFar === 0 && CONTAINS_CODE_FENCE_RE.test(text);
}

export interface AgentStepInput {
  hasToolCalls: boolean;
  responseText: string;
  madeFileChange: boolean;
  completionNudges: number;
  maxCompletionNudges: number;
  /** Tools actually invoked so far this turn, across all iterations — not just this response. */
  toolsInvokedSoFar?: number;
}

export type AgentStepDecision =
  | { action: 'execute-tools' }
  | { action: 'nudge-continue'; message: string }
  | { action: 'finalize'; status: 'completed' | 'partial'; warning?: string };

/** The standard instruction sent back to the model when it needs to actually act instead of narrating or asking. */
export const CONTINUATION_INSTRUCTION =
  'You are in Agent mode and already have authorization for normal workspace edits. You have not called any ' +
  'tool yet, so nothing has actually changed. Do not narrate a hypothetical walkthrough or print example ' +
  '"before/after" file content in your reply — you do not know the real file content until you call read_file, ' +
  'and inventing plausible-looking code is not the same as reading or changing the real file. Call list_files, ' +
  'search_code, or read_file now to see the real file, then call edit_file or write_file to make the real ' +
  'change. Do not ask whether to proceed — actually invoke the tool through the tool-calling interface, then ' +
  'continue until the task is complete.';

/**
 * Mirrors the "no tool calls returned this turn" branch of the agent loop: decides whether the
 * response is a legitimate final answer, or whether it describes/proposes a change without ever
 * calling a tool and should be pushed to actually execute instead of being handed to the user as-is.
 */
export function decideAgentStep(input: AgentStepInput): AgentStepDecision {
  if (input.hasToolCalls) {
    return { action: 'execute-tools' };
  }

  const suspicious =
    !input.madeFileChange && describesUnexecutedChange(input.responseText, input.toolsInvokedSoFar ?? 0);

  if (suspicious && input.completionNudges < input.maxCompletionNudges) {
    return { action: 'nudge-continue', message: CONTINUATION_INSTRUCTION };
  }

  if (suspicious) {
    return {
      action: 'finalize',
      status: 'partial',
      warning:
        '⚠️ Heads up: the response above describes or proposes a change, but no file was actually modified in ' +
        'this conversation. Ask again, or make the edit yourself.',
    };
  }

  return { action: 'finalize', status: 'completed' };
}

export interface AgentRunStats {
  toolsInvoked: number;
  toolsSucceeded: number;
  filesRead: string[];
  filesChanged: string[];
  validationRun: boolean;
  validationPassed?: boolean;
  iterations: number;
  approvalState: 'none' | 'pending' | 'granted';
  finalStatus: 'completed' | 'partial' | 'failed' | 'awaiting_approval';
}

export function formatCompletionSummary(stats: AgentRunStats): string {
  if (stats.finalStatus === 'awaiting_approval') {
    return '⏸ Awaiting approval — paused before a workspace-mutating call that needs explicit confirmation.';
  }
  const parts: string[] = [];
  parts.push(stats.finalStatus === 'completed' ? '✅ Completed' : stats.finalStatus === 'failed' ? '❌ Failed' : '⚠️ Partial');
  if (stats.filesChanged.length > 0) {
    parts.push(`${stats.filesChanged.length} file(s) changed (${stats.filesChanged.join(', ')})`);
  } else {
    parts.push('no files changed');
  }
  if (stats.validationRun) {
    parts.push(`validation ${stats.validationPassed === false ? 'found issues' : 'passed'}`);
  }
  parts.push(`${stats.iterations} iteration(s)`);
  return parts.join(' — ');
}

/** The message shown when the iteration cap is hit — must never claim success it didn't earn. */
export function formatIterationLimitMessage(
  maxIterations: number,
  madeFileChange: boolean
): { text: string; status: 'completed' | 'partial' } {
  if (madeFileChange) {
    return {
      text: `Stopped after ${maxIterations} tool-call rounds with at least one successful edit applied. Ask a follow-up to continue or verify further.`,
      status: 'completed',
    };
  }
  return {
    text: `Stopped after ${maxIterations} tool-call rounds without making any file change. Ask a follow-up to continue.`,
    status: 'partial',
  };
}
