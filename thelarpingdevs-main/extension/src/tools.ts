import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { AgentMode, checkToolAllowed } from './agentGuards';

export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, { type: string; description: string }>;
      required: string[];
    };
  };
}

const EXCLUDE_GLOB = '**/{node_modules,.git,out,dist,build}/**';
const MAX_LIST_RESULTS = 200;
const MAX_SEARCH_MATCHES = 40;
const MAX_FILE_BYTES = 200_000;

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description:
        'List files in the workspace matching a glob pattern (e.g. "src/**/*.ts"). Defaults to all files if omitted.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Glob pattern, relative to workspace root. Defaults to **/*.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read the full text contents of a file, given a path relative to the workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace root.' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_code',
      description:
        'Search text files in the workspace for one or more keywords/phrases/regexes (comma-separated), ' +
        'returning matches grouped by file with surrounding context lines. Files matching more of the given ' +
        'keywords are ranked first. Use this first when investigating a bug: search for the error message, ' +
        'symptom, or related terms to find the relevant files before reading them.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              'Comma-separated list of keywords, phrases, or regexes to search for (e.g. "TypeError, handleSubmit, /api/users").',
          },
          context: {
            type: 'number',
            description: 'Number of lines of context to show before/after each match. Defaults to 2.',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_definition',
      description:
        'Find where a function, class, variable, interface, or type is defined (not just referenced). ' +
        'Use this after search_code turns up a symbol name, to jump straight to its source definition ' +
        'across common languages (JS/TS, Python, Go, Java/C#, Rust).',
      parameters: {
        type: 'object',
        properties: {
          symbol: { type: 'string', description: 'The exact name of the function, class, or variable to find the definition of.' },
        },
        required: ['symbol'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        'Creates a new file, or fully replaces an existing file\'s contents, with the given complete text. ' +
        'Always pass the complete intended file contents, not a partial diff. Prefer this only for brand-new ' +
        'files or an intentional full rewrite — do not use it on an existing file just to make a small change; ' +
        'use edit_file for that so you do not replace content unnecessarily. Paths are resolved relative to, ' +
        'and restricted to, the open workspace root; a path that escapes it is rejected. In Agent mode this is ' +
        'authorized for the requested workspace change and does not need another confirmation — call it ' +
        'directly once you know the right content, do not ask first.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace root.' },
          content: { type: 'string', description: 'Complete new contents of the file.' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Modifies an existing file by replacing one exact snippet of its current content with new content, ' +
        'without rewriting the whole file. This is the preferred way to make any change to an existing file. ' +
        'You must call read_file on the file first so old_content matches its real, current text exactly ' +
        '(including whitespace/indentation) — old_content must match exactly once, or the edit is rejected and ' +
        'you should read_file again and retry with a corrected snippet. Paths are resolved relative to, and ' +
        'restricted to, the open workspace root; a path that escapes it is rejected. In Agent mode this is ' +
        'authorized for the requested workspace change and does not need another confirmation — once you know ' +
        'the exact change, call this tool directly instead of describing it or asking whether to proceed.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace root.' },
          old_content: { type: 'string', description: 'The exact existing snippet to replace (must match exactly, including whitespace).' },
          new_content: { type: 'string', description: 'The replacement text.' },
        },
        required: ['path', 'old_content', 'new_content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'quality_check',
      description:
        'Loopback-check code just written or edited before declaring a task done: catches unresolved merge ' +
        'conflict markers, leftover debugger statements, unbalanced braces/parens, and (for TypeScript files, ' +
        'when a tsconfig.json is present and tsc is installed) real type errors. Always call this after ' +
        'write_file/edit_file and fix anything it reports before finishing. With no arguments it checks every ' +
        'file written or edited so far this conversation.',
      parameters: {
        type: 'object',
        properties: {
          paths: {
            type: 'string',
            description:
              'Comma-separated file paths to check, relative to the workspace root. Omit to check all files ' +
              'written/edited so far in this conversation.',
          },
        },
        required: [],
      },
    },
  },
];

/** Files touched by write_file/edit_file this conversation, so quality_check can default to "what I just changed". */
const touchedFiles = new Set<string>();

function workspaceRoot(): vscode.WorkspaceFolder {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    throw new Error('No workspace folder is open.');
  }
  return folders[0];
}

/** Resolves a tool-supplied relative path to a workspace URI, rejecting anything that escapes the workspace root (e.g. `../../etc/passwd`). */
function resolveUri(relativePath: string): vscode.Uri {
  const root = workspaceRoot();
  const normalized = relativePath.replace(/^\.?[\\/]+/, '');
  const uri = vscode.Uri.joinPath(root.uri, normalized);
  const rootFsPath = path.normalize(root.uri.fsPath);
  const targetFsPath = path.normalize(uri.fsPath);
  if (targetFsPath !== rootFsPath && !targetFsPath.startsWith(rootFsPath + path.sep)) {
    throw new Error(`Path "${relativePath}" resolves outside the workspace and was rejected.`);
  }
  return uri;
}

async function listFiles(pattern?: string): Promise<string> {
  const glob = pattern && pattern.trim() ? pattern.trim() : '**/*';
  const uris = await vscode.workspace.findFiles(glob, EXCLUDE_GLOB, MAX_LIST_RESULTS);
  const root = workspaceRoot();
  const paths = uris.map((uri) => vscode.workspace.asRelativePath(uri, false)).sort();
  if (paths.length === 0) {
    return `No files matched "${glob}" in ${root.name}.`;
  }
  const suffix = paths.length === MAX_LIST_RESULTS ? `\n… (truncated at ${MAX_LIST_RESULTS} results)` : '';
  return paths.join('\n') + suffix;
}

async function readFile(relativePath: string): Promise<string> {
  const uri = resolveUri(relativePath);
  const bytes = await vscode.workspace.fs.readFile(uri);
  if (bytes.byteLength > MAX_FILE_BYTES) {
    return `File "${relativePath}" is ${bytes.byteLength} bytes, too large to read in full (limit ${MAX_FILE_BYTES}).`;
  }
  return Buffer.from(bytes).toString('utf8');
}

function toRegex(term: string): RegExp | undefined {
  try {
    return new RegExp(term, 'i');
  } catch {
    return new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
}

interface FileMatch {
  relPath: string;
  hits: number;
  termsMatched: Set<number>;
  blocks: string[];
}

async function searchCode(query: string, context?: number): Promise<string> {
  const terms = query
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (terms.length === 0) {
    return 'search_code requires a non-empty query.';
  }
  const contextLines = context && context > 0 ? Math.min(context, 10) : 2;
  const regexes = terms.map(toRegex).filter((r): r is RegExp => r !== undefined);

  const uris = await vscode.workspace.findFiles('**/*', EXCLUDE_GLOB, 2000);
  const fileMatches: FileMatch[] = [];
  let totalHits = 0;

  for (const uri of uris) {
    if (totalHits >= MAX_SEARCH_MATCHES) {
      break;
    }
    let text: string;
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.byteLength > MAX_FILE_BYTES) {
        continue;
      }
      text = Buffer.from(bytes).toString('utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    const relPath = vscode.workspace.asRelativePath(uri, false);
    const match: FileMatch = { relPath, hits: 0, termsMatched: new Set(), blocks: [] };

    for (let i = 0; i < lines.length && totalHits < MAX_SEARCH_MATCHES; i++) {
      for (let t = 0; t < regexes.length; t++) {
        if (regexes[t].test(lines[i])) {
          match.hits += 1;
          totalHits += 1;
          match.termsMatched.add(t);
          const start = Math.max(0, i - contextLines);
          const end = Math.min(lines.length - 1, i + contextLines);
          const block = [];
          for (let j = start; j <= end; j++) {
            const marker = j === i ? '>' : ' ';
            block.push(`  ${marker} ${j + 1}: ${lines[j].slice(0, 200)}`);
          }
          match.blocks.push(block.join('\n'));
          break;
        }
      }
    }
    if (match.hits > 0) {
      fileMatches.push(match);
    }
  }

  if (fileMatches.length === 0) {
    return `No matches for "${terms.join(', ')}".`;
  }

  fileMatches.sort((a, b) => b.termsMatched.size - a.termsMatched.size || b.hits - a.hits);

  const out = fileMatches.map(
    (m) => `${m.relPath} (${m.hits} hit${m.hits === 1 ? '' : 's'}, ${m.termsMatched.size}/${regexes.length} keywords matched)\n${m.blocks.join('\n  --\n')}`
  );
  const suffix = totalHits >= MAX_SEARCH_MATCHES ? `\n… (truncated at ${MAX_SEARCH_MATCHES} total hits)` : '';
  return out.join('\n\n') + suffix;
}

const DEFINITION_PATTERNS = (symbol: string): RegExp[] => [
  new RegExp(`\\b(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s+${symbol}\\s*\\(`),
  new RegExp(`\\b(?:export\\s+)?(?:const|let|var)\\s+${symbol}\\s*[:=]`),
  new RegExp(`\\bdef\\s+${symbol}\\s*\\(`),
  new RegExp(`\\bfunc\\s*(?:\\([^)]*\\))?\\s+${symbol}\\s*\\(`),
  new RegExp(`\\b(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+${symbol}\\b`),
  new RegExp(`\\b(?:export\\s+)?(?:interface|type)\\s+${symbol}\\b`),
  new RegExp(`\\b(?:public|private|protected|internal|static|final)[\\w<>\\[\\],\\s]*\\b${symbol}\\s*\\(`),
  new RegExp(`\\b(?:struct|enum|trait|impl)\\s+${symbol}\\b`),
];

async function searchDefinition(symbol: string): Promise<string> {
  if (!symbol.trim()) {
    return 'search_definition requires a non-empty symbol name.';
  }
  const escaped = symbol.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = DEFINITION_PATTERNS(escaped);

  const uris = await vscode.workspace.findFiles('**/*', EXCLUDE_GLOB, 2000);
  const results: string[] = [];

  for (const uri of uris) {
    if (results.length >= MAX_SEARCH_MATCHES) {
      break;
    }
    let text: string;
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.byteLength > MAX_FILE_BYTES) {
        continue;
      }
      text = Buffer.from(bytes).toString('utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    const relPath = vscode.workspace.asRelativePath(uri, false);
    for (let i = 0; i < lines.length && results.length < MAX_SEARCH_MATCHES; i++) {
      if (patterns.some((p) => p.test(lines[i]))) {
        results.push(`${relPath}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
      }
    }
  }

  if (results.length === 0) {
    return `No definition found for "${symbol}". It may be defined dynamically, imported from a dependency, or named differently.`;
  }
  const suffix = results.length === MAX_SEARCH_MATCHES ? `\n… (truncated at ${MAX_SEARCH_MATCHES} results)` : '';
  return results.join('\n') + suffix;
}

async function writeFile(relativePath: string, content: string): Promise<string> {
  const uri = resolveUri(relativePath);
  let existed = true;
  let previous = '';
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    previous = Buffer.from(bytes).toString('utf8');
  } catch {
    existed = false;
  }

  await saveFileContent(uri, content, existed);
  touchedFiles.add(relativePath.replace(/^\.?\/+/, ''));

  const addedLines = content.split('\n').length;
  const removedLines = previous.split('\n').length;
  return existed
    ? `Wrote ${relativePath} (${removedLines} → ${addedLines} lines).`
    : `Created ${relativePath} (${addedLines} lines).`;
}

async function saveFileContent(uri: vscode.Uri, content: string, existed: boolean): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  if (existed) {
    const doc = await vscode.workspace.openTextDocument(uri);
    const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
    edit.replace(uri, fullRange, content);
  } else {
    edit.createFile(uri, { ignoreIfExists: true });
    edit.insert(uri, new vscode.Position(0, 0), content);
  }
  await vscode.workspace.applyEdit(edit);
  const doc = await vscode.workspace.openTextDocument(uri);
  await doc.save();
}

/** Exported for unit testing — the edit_file exact-match/ambiguity contract that lets a model retry a rejected edit. */
export function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) {
    return 0;
  }
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

async function editFile(relativePath: string, oldContent: string, newContent: string): Promise<string> {
  if (!oldContent) {
    return 'edit_file requires a non-empty old_content snippet to match against the file.';
  }
  const uri = resolveUri(relativePath);
  let current: string;
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    current = Buffer.from(bytes).toString('utf8');
  } catch {
    return `File "${relativePath}" does not exist. Use write_file to create a new file instead.`;
  }

  const occurrences = countOccurrences(current, oldContent);
  if (occurrences === 0) {
    return (
      `old_content was not found in "${relativePath}". It must match the file's current text exactly, ` +
      `including whitespace and indentation — re-run read_file and copy the snippet verbatim.`
    );
  }
  if (occurrences > 1) {
    return (
      `old_content matches ${occurrences} places in "${relativePath}". Include more surrounding context ` +
      `in old_content so it uniquely identifies one location.`
    );
  }

  const matchIndex = current.indexOf(oldContent);
  const lineNumber = current.slice(0, matchIndex).split('\n').length;
  const updated = current.slice(0, matchIndex) + newContent + current.slice(matchIndex + oldContent.length);
  await saveFileContent(uri, updated, true);
  touchedFiles.add(relativePath.replace(/^\.?\/+/, ''));

  const oldLineCount = oldContent.split('\n').length;
  const newLineCount = newContent.split('\n').length;
  return `Edited "${relativePath}" at line ${lineNumber} (replaced ${oldLineCount} line(s) with ${newLineCount} line(s)).`;
}

const CODE_EXT_RE = /\.(ts|tsx|js|jsx|py|go|java|c|cpp|cs|rs)$/i;
const BRACE_PAIRS: Array<[string, string]> = [
  ['{', '}'],
  ['(', ')'],
  ['[', ']'],
];

/** Runs `tsc --noEmit` at the workspace root if a tsconfig.json is present, degrading gracefully if tsc isn't installed. */
function runTypeScriptCheck(root: vscode.WorkspaceFolder): Promise<string | undefined> {
  const tsconfigPath = path.join(root.uri.fsPath, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    cp.exec(
      'npx --no-install tsc --noEmit -p .',
      { cwd: root.uri.fsPath, timeout: 20_000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const output = (stdout || stderr || '').trim();
        if (!output) {
          resolve(
            err ? 'TypeScript check skipped (tsc not installed locally, or the check timed out).' : undefined
          );
          return;
        }
        const lines = output.split('\n').slice(0, 50);
        resolve(`TypeScript check (tsc --noEmit):\n${lines.join('\n')}`);
      }
    );
  });
}

/**
 * Cheap, dependency-free loopback checks for code just written/edited: no
 * network calls, no linter install required. Catches the failure modes most
 * likely from an LLM-driven edit — a dangling merge marker, a debug
 * statement left in, invalid JSON, or a brace count that doesn't balance —
 * plus real type errors via tsc when the workspace has one configured.
 */
async function qualityCheck(pathsArg?: string): Promise<string> {
  const root = workspaceRoot();
  const explicit = !!(pathsArg && pathsArg.trim());
  const targets = explicit
    ? pathsArg!.split(',').map((p) => p.trim()).filter((p) => p.length > 0)
    : [...touchedFiles];

  if (targets.length === 0) {
    return 'No files to check — pass paths explicitly, or write_file/edit_file a file first.';
  }

  const reports: string[] = [];
  for (const relPath of targets) {
    let text: string;
    try {
      text = await readFile(relPath);
    } catch (err) {
      reports.push(`${relPath}: could not read (${String(err instanceof Error ? err.message : err)})`);
      continue;
    }

    const issues: string[] = [];
    if (/^(<{7}|={7}|>{7})/m.test(text)) {
      issues.push('unresolved merge conflict markers');
    }
    if (/\bdebugger\s*;/.test(text)) {
      issues.push('leftover "debugger;" statement');
    }
    if (relPath.toLowerCase().endsWith('.json')) {
      try {
        JSON.parse(text);
      } catch (err) {
        issues.push(`invalid JSON (${String(err instanceof Error ? err.message : err)})`);
      }
    } else if (CODE_EXT_RE.test(relPath)) {
      for (const [open, close] of BRACE_PAIRS) {
        const opens = (text.match(new RegExp('\\' + open, 'g')) || []).length;
        const closes = (text.match(new RegExp('\\' + close, 'g')) || []).length;
        if (opens !== closes) {
          issues.push(
            `possibly unbalanced "${open}"/"${close}" (${opens} vs ${closes} — may be a false positive if one appears only in a string or comment)`
          );
        }
      }
    }
    reports.push(issues.length > 0 ? `${relPath}: ${issues.join('; ')}` : `${relPath}: no issues found`);
  }

  const tsReport = await runTypeScriptCheck(root);
  if (tsReport) {
    reports.push(tsReport);
  }
  if (!explicit) {
    touchedFiles.clear();
  }
  return reports.join('\n');
}

export interface ToolCallResult {
  summary: string;
}

/**
 * Executes a tool call by name with pre-parsed JSON arguments, returning text to feed back to the
 * model. `mode` is defense-in-depth: Ask mode's TOOL_DEFINITIONS never include write_file/edit_file
 * in the first place, but a write call is rejected here too regardless of how it was reached.
 */
export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  mode: AgentMode = 'agent'
): Promise<string> {
  const allowed = checkToolAllowed(mode, name);
  if (!allowed.allowed) {
    return `Error running ${name}: ${allowed.reason}`;
  }
  try {
    switch (name) {
      case 'list_files':
        return await listFiles(typeof args.pattern === 'string' ? args.pattern : undefined);
      case 'read_file':
        return await readFile(String(args.path ?? ''));
      case 'search_code':
        return await searchCode(String(args.query ?? ''), typeof args.context === 'number' ? args.context : undefined);
      case 'search_definition':
        return await searchDefinition(String(args.symbol ?? ''));
      case 'write_file':
        return await writeFile(String(args.path ?? ''), String(args.content ?? ''));
      case 'edit_file':
        return await editFile(String(args.path ?? ''), String(args.old_content ?? ''), String(args.new_content ?? ''));
      case 'quality_check':
        return await qualityCheck(typeof args.paths === 'string' ? args.paths : undefined);
      default:
        return `Unknown tool "${name}".`;
    }
  } catch (err) {
    return `Error running ${name}: ${String(err instanceof Error ? err.message : err)}`;
  }
}
