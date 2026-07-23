import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countOccurrences } from '../tools';

// --- Test 6: Tool failure and retry ---------------------------------------------------------------
// edit_file's real implementation (in tools.ts) calls vscode.workspace.fs and can't run outside the
// VS Code extension host, but the exact-match/ambiguity contract that makes a failed edit_file call
// retryable — "0 matches -> reject and ask to re-read", "1 match -> apply", ">1 matches -> reject and
// ask for more context" — is pure string logic and is exercised directly here.

test('countOccurrences: no match (stale old_content) — the case that must be rejected so the model re-reads and retries', () => {
  const current = 'function add(a, b) {\n  return a + b;\n}\n';
  const staleSnippet = 'function add(a, b) {\n  return a - b; // wrong, from a stale read\n}\n';
  assert.equal(countOccurrences(current, staleSnippet), 0);
});

test('countOccurrences: exactly one match — the case that must be accepted', () => {
  const current = 'function add(a, b) {\n  return a + b;\n}\n';
  const snippet = 'return a + b;';
  assert.equal(countOccurrences(current, snippet), 1);
});

test('countOccurrences: multiple matches — ambiguous, must be rejected until old_content is more specific', () => {
  const current = 'if (x) { return 1; }\nif (y) { return 1; }\n';
  const snippet = 'return 1;';
  assert.equal(countOccurrences(current, snippet), 2);
});

test('countOccurrences: empty needle never counts as a match', () => {
  assert.equal(countOccurrences('anything', ''), 0);
});
