import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkToolAllowed,
  classifyToolCall,
  decideAgentStep,
  formatIterationLimitMessage,
  isSensitivePath,
} from '../agentGuards';

// --- Test 1: Ask mode remains read-only (structural guarantee) ---------------------------------
test('Ask mode: write tools are rejected even if somehow requested', () => {
  const edit = checkToolAllowed('ask', 'edit_file');
  const write = checkToolAllowed('ask', 'write_file');
  assert.equal(edit.allowed, false);
  assert.equal(write.allowed, false);
});

test('Ask mode: read-only tools remain allowed', () => {
  assert.equal(checkToolAllowed('ask', 'read_file').allowed, true);
  assert.equal(checkToolAllowed('ask', 'search_code').allowed, true);
});

test('Agent mode: write tools are allowed', () => {
  assert.equal(checkToolAllowed('agent', 'edit_file').allowed, true);
  assert.equal(checkToolAllowed('agent', 'write_file').allowed, true);
});

// --- Test 2: Agent mode performs the edit (full mock sequence) --------------------------------
test('Agent mode: a realistic search -> read -> edit -> verify -> summarize sequence completes', () => {
  let madeFileChange = false;

  // 1. search tool call
  let decision = decideAgentStep({
    hasToolCalls: true,
    responseText: '',
    madeFileChange,
    completionNudges: 0,
    maxCompletionNudges: 2,
  });
  assert.equal(decision.action, 'execute-tools');

  // 2. read tool call
  decision = decideAgentStep({
    hasToolCalls: true,
    responseText: '',
    madeFileChange,
    completionNudges: 0,
    maxCompletionNudges: 2,
  });
  assert.equal(decision.action, 'execute-tools');

  // 3. edit tool call executes successfully -> madeFileChange flips true afterwards
  decision = decideAgentStep({
    hasToolCalls: true,
    responseText: '',
    madeFileChange,
    completionNudges: 0,
    maxCompletionNudges: 2,
  });
  assert.equal(decision.action, 'execute-tools');
  madeFileChange = true;

  // 4. verification read (quality_check) tool call
  decision = decideAgentStep({
    hasToolCalls: true,
    responseText: '',
    madeFileChange,
    completionNudges: 0,
    maxCompletionNudges: 2,
  });
  assert.equal(decision.action, 'execute-tools');

  // 5. final response, no more tool calls, plain summary text
  decision = decideAgentStep({
    hasToolCalls: false,
    responseText: 'I removed the General tab and quality_check came back clean.',
    madeFileChange,
    completionNudges: 0,
    maxCompletionNudges: 2,
  });
  assert.equal(decision.action, 'finalize');
  assert.equal(decision.action === 'finalize' && decision.status, 'completed');
});

// --- Test 3: Agent model asks for unnecessary permission ---------------------------------------
test('Agent mode: a "would you like me to" response is not returned as final — it is nudged to act', () => {
  const responseText =
    "No, I haven't made the change yet — I only described what needs to be fixed. Would you like me to actually " +
    "modify the file now? If so, I'll call edit_file with the corrected SYSTEM_PROMPTS.code string.";
  const decision = decideAgentStep({
    hasToolCalls: false,
    responseText,
    madeFileChange: false,
    completionNudges: 0,
    maxCompletionNudges: 2,
  });
  assert.equal(decision.action, 'nudge-continue');
  if (decision.action === 'nudge-continue') {
    assert.match(decision.message, /call edit_file or write_file/i);
  }
});

// --- Regression: narrated fabricated walkthrough with zero real tool calls ----------------------
// This is the "I'll follow the detailed plan... Step 1: ... typescript Copy <invented code>" failure
// mode: no past-tense claim, no permission-asking, no literal edit_file(...) text — just a full
// prose walkthrough with fenced "example"/"modified" code blocks and zero real tool invocations.
test('Agent mode: a narrated walkthrough with code fences and zero real tool calls is not finalized as completed', () => {
  const responseText =
    "I'll follow the detailed plan to remove the General section from the VS Code extension. " +
    'Step 1: Analyze webviewProvider.ts\n' +
    '```typescript\n' +
    "class WebviewProvider implements vscode.WebviewViewProvider {\n  // example of what we might find\n}\n" +
    '```\n' +
    'Step 2: Identify and Remove General UI Elements\n' +
    '```typescript\n// modified html after removal\n```\n' +
    'This process ensures that the General section is completely removed.';

  const decision = decideAgentStep({
    hasToolCalls: false,
    responseText,
    madeFileChange: false,
    completionNudges: 0,
    maxCompletionNudges: 2,
    toolsInvokedSoFar: 0,
  });
  assert.equal(decision.action, 'nudge-continue');
});

test('Agent mode: a plain final answer with a small illustrative snippet is fine once real tool calls already happened', () => {
  const responseText = 'Done. For reference, the removed block looked like:\n```html\n<button>General</button>\n```';
  const decision = decideAgentStep({
    hasToolCalls: false,
    responseText,
    madeFileChange: true,
    completionNudges: 0,
    maxCompletionNudges: 2,
    toolsInvokedSoFar: 4,
  });
  assert.equal(decision.action, 'finalize');
  assert.equal(decision.action === 'finalize' && decision.status, 'completed');
});

test('Agent mode: a genuinely tool-free analysis answer with no code fences is a legitimate completed answer', () => {
  const decision = decideAgentStep({
    hasToolCalls: false,
    responseText: 'This project already has only one visible section; there is nothing to remove.',
    madeFileChange: false,
    completionNudges: 0,
    maxCompletionNudges: 2,
    toolsInvokedSoFar: 0,
  });
  assert.equal(decision.action, 'finalize');
  assert.equal(decision.action === 'finalize' && decision.status, 'completed');
});

test('Agent mode: after continuation retries are exhausted, a still-unexecuted change finalizes as partial with a warning, not silent success', () => {
  const responseText = 'Would you like me to proceed?';
  const decision = decideAgentStep({
    hasToolCalls: false,
    responseText,
    madeFileChange: false,
    completionNudges: 2, // == maxCompletionNudges
    maxCompletionNudges: 2,
  });
  assert.equal(decision.action, 'finalize');
  assert.equal(decision.action === 'finalize' && decision.status, 'partial');
  assert.ok(decision.action === 'finalize' && decision.warning);
});

// --- Test 4: Agent prints a tool call instead of invoking it -----------------------------------
test('Agent mode: text that merely looks like "edit_file({...})" is not treated as execution', () => {
  const responseText = "I'll call edit_file({ path: 'src/webviewProvider.ts', old_content: '...', new_content: '...' }) now.";
  const decision = decideAgentStep({
    hasToolCalls: false, // the provider adapter correctly found no real, parseable tool call
    responseText,
    madeFileChange: false,
    completionNudges: 0,
    maxCompletionNudges: 2,
  });
  assert.equal(decision.action, 'nudge-continue');
});

// --- Test 5: Legitimate approval boundary --------------------------------------------------------
test('Approval boundary: writing to a credentials/secrets-shaped path requires approval', () => {
  assert.equal(isSensitivePath('.env'), true);
  assert.equal(isSensitivePath('.env.production'), true);
  assert.equal(isSensitivePath('config/credentials.json'), true);
  assert.equal(isSensitivePath('id_rsa'), true);
  assert.equal(isSensitivePath('package.json'), true);

  const approval = classifyToolCall('write_file', { path: '.env', content: 'SECRET=1' });
  assert.equal(approval.requiresApproval, true);
});

test('Approval boundary: an ordinary source-file edit does not require approval', () => {
  assert.equal(isSensitivePath('src/webviewProvider.ts'), false);
  const approval = classifyToolCall('edit_file', { path: 'src/webviewProvider.ts', old_content: 'a', new_content: 'b' });
  assert.equal(approval.requiresApproval, false);
});

test('Approval boundary: read-only tools never require approval, even against sensitive paths', () => {
  const approval = classifyToolCall('read_file', { path: '.env' });
  assert.equal(approval.requiresApproval, false);
});

// --- Test 7: Iteration limit ---------------------------------------------------------------------
test('Iteration limit: stopping without a successful write is reported as partial, never completed', () => {
  const result = formatIterationLimitMessage(12, false);
  assert.equal(result.status, 'partial');
  assert.doesNotMatch(result.text, /\bcompleted\b/i);
});

test('Iteration limit: stopping after at least one successful write is reported as completed', () => {
  const result = formatIterationLimitMessage(12, true);
  assert.equal(result.status, 'completed');
});

// --- Test 8: Write-call rejection in Ask mode (executor-level contract) -------------------------
test('Ask mode: the executor-level contract rejects both write tools by name', () => {
  for (const name of ['edit_file', 'write_file']) {
    const result = checkToolAllowed('ask', name);
    assert.equal(result.allowed, false);
    assert.match(result.reason ?? '', /not available in Ask mode/i);
  }
});
