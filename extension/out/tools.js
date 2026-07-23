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
exports.TOOL_DEFINITIONS = void 0;
exports.executeTool = executeTool;
const vscode = __importStar(require("vscode"));
const child_process_1 = require("child_process");
const EXCLUDE_GLOB = '**/{node_modules,.git,out,dist,build}/**';
const MAX_LIST_RESULTS = 200;
const MAX_SEARCH_MATCHES = 40;
const MAX_FILE_BYTES = 200_000;
exports.TOOL_DEFINITIONS = [
    {
        type: 'function',
        function: {
            name: 'list_files',
            description: 'List files in the workspace matching a glob pattern (e.g. "src/**/*.ts"). Defaults to all files if omitted.',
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
            description: 'Search text files in the workspace for one or more keywords/phrases/regexes (comma-separated), ' +
                'returning matches grouped by file with surrounding context lines. Files matching more of the given ' +
                'keywords are ranked first. Use this first when investigating a bug: search for the error message, ' +
                'symptom, or related terms to find the relevant files before reading them.',
            parameters: {
                type: 'object',
                properties: {
                    query: {
                        type: 'string',
                        description: 'Comma-separated list of keywords, phrases, or regexes to search for (e.g. "TypeError, handleSubmit, /api/users").',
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
            name: 'write_file',
            description: 'Create a brand-new file, or fully overwrite an existing one, with the given complete text content. ' +
                'Always pass the complete intended file contents, not a partial diff. For fixing a bug in an existing ' +
                'file, prefer edit_file instead — it is far more reliable for small, targeted changes.',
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
            description: 'Make a targeted fix to an existing file by replacing one exact snippet of its current content with new ' +
                'content, without rewriting the whole file. This is the preferred way to fix a bug: read_file first, copy ' +
                'the exact broken lines (matching whitespace) as old_content, and provide the corrected replacement as ' +
                'new_content. old_content must match exactly once in the file, or the edit is rejected.',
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
            name: 'delete_file',
            description: 'Delete a file from the workspace (sent to the OS trash, not permanently erased). Use for cleanup, e.g. removing a file you created by mistake.',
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
            name: 'run_command',
            description: 'Run an arbitrary shell command in the workspace root. The user is shown the exact command and must ' +
                'approve it before it runs — expect it to be rejected if it looks unnecessary or destructive. Prefer a ' +
                'more specific tool (read_file, search_code, run_tests, etc.) when one applies; use this for things like ' +
                'checking a tool version, running a build, or invoking a CLI you don\'t have a dedicated tool for.',
            parameters: {
                type: 'object',
                properties: {
                    command: { type: 'string', description: 'The shell command to run.' },
                },
                required: ['command'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'run_tests',
            description: 'Run the project\'s test suite using the configured test command (bankLocal.testCommand setting, default "npm test"). No approval prompt, since the command is fixed by workspace configuration, not written by you.',
            parameters: {
                type: 'object',
                properties: {},
                required: [],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'ask_planner',
            description: 'Escalate to a stronger cloud model when this task genuinely needs more reasoning, context, or ' +
                'capability than you can provide — not as a first resort. Explain what you need help with; if a cloud ' +
                'model is available, the rest of the conversation continues on it.',
            parameters: {
                type: 'object',
                properties: {
                    reason: { type: 'string', description: 'Why this task needs escalation.' },
                },
                required: ['reason'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'mark_task_done',
            description: 'Call this once the requested change is complete (and verified with run_tests if applicable) to end the turn with a summary, instead of trailing off.',
            parameters: {
                type: 'object',
                properties: {
                    summary: { type: 'string', description: 'Brief summary of what was accomplished.' },
                },
                required: ['summary'],
            },
        },
    },
];
function workspaceRoot() {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
        throw new Error('No workspace folder is open.');
    }
    return folders[0];
}
function resolveUri(relativePath) {
    const root = workspaceRoot();
    const normalized = relativePath.replace(/^\.?\/+/, '');
    return vscode.Uri.joinPath(root.uri, normalized);
}
async function listFiles(pattern) {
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
async function readFile(relativePath) {
    const uri = resolveUri(relativePath);
    const bytes = await vscode.workspace.fs.readFile(uri);
    if (bytes.byteLength > MAX_FILE_BYTES) {
        return `File "${relativePath}" is ${bytes.byteLength} bytes, too large to read in full (limit ${MAX_FILE_BYTES}).`;
    }
    return Buffer.from(bytes).toString('utf8');
}
function toRegex(term) {
    try {
        return new RegExp(term, 'i');
    }
    catch {
        return new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
}
async function searchCode(query, context) {
    const terms = query
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
    if (terms.length === 0) {
        return 'search_code requires a non-empty query.';
    }
    const contextLines = context && context > 0 ? Math.min(context, 10) : 2;
    const regexes = terms.map(toRegex).filter((r) => r !== undefined);
    const uris = await vscode.workspace.findFiles('**/*', EXCLUDE_GLOB, 2000);
    const fileMatches = [];
    let totalHits = 0;
    for (const uri of uris) {
        if (totalHits >= MAX_SEARCH_MATCHES) {
            break;
        }
        let text;
        try {
            const bytes = await vscode.workspace.fs.readFile(uri);
            if (bytes.byteLength > MAX_FILE_BYTES) {
                continue;
            }
            text = Buffer.from(bytes).toString('utf8');
        }
        catch {
            continue;
        }
        const lines = text.split('\n');
        const relPath = vscode.workspace.asRelativePath(uri, false);
        const match = { relPath, hits: 0, termsMatched: new Set(), blocks: [] };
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
    const out = fileMatches.map((m) => `${m.relPath} (${m.hits} hit${m.hits === 1 ? '' : 's'}, ${m.termsMatched.size}/${regexes.length} keywords matched)\n${m.blocks.join('\n  --\n')}`);
    const suffix = totalHits >= MAX_SEARCH_MATCHES ? `\n… (truncated at ${MAX_SEARCH_MATCHES} total hits)` : '';
    return out.join('\n\n') + suffix;
}
const COMMAND_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MS = 120_000;
const MAX_COMMAND_BUFFER = 10 * 1024 * 1024;
/** Runs a shell command in the workspace root, capping wall-clock time so a stuck command can't hang the extension. */
function runShellCommand(command, timeoutMs) {
    const root = workspaceRoot();
    return new Promise((resolve) => {
        (0, child_process_1.exec)(command, { cwd: root.uri.fsPath, timeout: timeoutMs, maxBuffer: MAX_COMMAND_BUFFER }, (error, stdout, stderr) => {
            const output = [stdout, stderr].filter((s) => s.trim()).join('\n');
            if (error) {
                const timedOut = !!error.killed && error.signal === 'SIGTERM';
                resolve(`Command exited with error${timedOut ? ' (timed out)' : ` (${error.message})`}:\n${output || '(no output)'}`);
            }
            else {
                resolve(output || '(no output)');
            }
        });
    });
}
async function writeFile(relativePath, content) {
    const uri = resolveUri(relativePath);
    let existed = true;
    let previous = '';
    try {
        const bytes = await vscode.workspace.fs.readFile(uri);
        previous = Buffer.from(bytes).toString('utf8');
    }
    catch {
        existed = false;
    }
    await saveFileContent(uri, content, existed);
    const addedLines = content.split('\n').length;
    const removedLines = previous.split('\n').length;
    return existed
        ? `Wrote ${relativePath} (${removedLines} → ${addedLines} lines).`
        : `Created ${relativePath} (${addedLines} lines).`;
}
async function saveFileContent(uri, content, existed) {
    const edit = new vscode.WorkspaceEdit();
    if (existed) {
        const doc = await vscode.workspace.openTextDocument(uri);
        const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
        edit.replace(uri, fullRange, content);
    }
    else {
        edit.createFile(uri, { ignoreIfExists: true });
        edit.insert(uri, new vscode.Position(0, 0), content);
    }
    await vscode.workspace.applyEdit(edit);
    const doc = await vscode.workspace.openTextDocument(uri);
    await doc.save();
}
function countOccurrences(haystack, needle) {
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
async function editFile(relativePath, oldContent, newContent) {
    if (!oldContent) {
        return 'edit_file requires a non-empty old_content snippet to match against the file.';
    }
    const uri = resolveUri(relativePath);
    let current;
    try {
        const bytes = await vscode.workspace.fs.readFile(uri);
        current = Buffer.from(bytes).toString('utf8');
    }
    catch {
        return `File "${relativePath}" does not exist. Use write_file to create a new file instead.`;
    }
    const occurrences = countOccurrences(current, oldContent);
    if (occurrences === 0) {
        return (`old_content was not found in "${relativePath}". It must match the file's current text exactly, ` +
            `including whitespace and indentation — re-run read_file and copy the snippet verbatim.`);
    }
    if (occurrences > 1) {
        return (`old_content matches ${occurrences} places in "${relativePath}". Include more surrounding context ` +
            `in old_content so it uniquely identifies one location.`);
    }
    const matchIndex = current.indexOf(oldContent);
    const lineNumber = current.slice(0, matchIndex).split('\n').length;
    const updated = current.slice(0, matchIndex) + newContent + current.slice(matchIndex + oldContent.length);
    await saveFileContent(uri, updated, true);
    const oldLineCount = oldContent.split('\n').length;
    const newLineCount = newContent.split('\n').length;
    return `Edited "${relativePath}" at line ${lineNumber} (replaced ${oldLineCount} line(s) with ${newLineCount} line(s)).`;
}
async function deleteFile(relativePath) {
    const uri = resolveUri(relativePath);
    try {
        await vscode.workspace.fs.delete(uri, { useTrash: true });
    }
    catch (err) {
        return `Could not delete "${relativePath}": ${String(err instanceof Error ? err.message : err)}`;
    }
    return `Deleted "${relativePath}" (sent to trash).`;
}
async function runCommand(command) {
    if (!command.trim()) {
        return 'run_command requires a non-empty command.';
    }
    const choice = await vscode.window.showWarningMessage(`Allow the code agent to run this command in the workspace?\n\n${command}`, { modal: true }, 'Run', 'Cancel');
    if (choice !== 'Run') {
        return 'User declined to run this command.';
    }
    return runShellCommand(command, COMMAND_TIMEOUT_MS);
}
async function runTests() {
    const command = vscode.workspace.getConfiguration('bankLocal').get('testCommand', 'npm test');
    return runShellCommand(command, TEST_TIMEOUT_MS);
}
/** Executes a tool call by name with pre-parsed JSON arguments, returning text to feed back to the model. */
async function executeTool(name, args) {
    try {
        switch (name) {
            case 'list_files':
                return await listFiles(typeof args.pattern === 'string' ? args.pattern : undefined);
            case 'read_file':
                return await readFile(String(args.path ?? ''));
            case 'search_code':
                return await searchCode(String(args.query ?? ''), typeof args.context === 'number' ? args.context : undefined);
            case 'write_file':
                return await writeFile(String(args.path ?? ''), String(args.content ?? ''));
            case 'edit_file':
                return await editFile(String(args.path ?? ''), String(args.old_content ?? ''), String(args.new_content ?? ''));
            case 'delete_file':
                return await deleteFile(String(args.path ?? ''));
            case 'run_command':
                return await runCommand(String(args.command ?? ''));
            case 'run_tests':
                return await runTests();
            case 'mark_task_done':
                return `Marked done: ${String(args.summary ?? '')}`;
            case 'ask_planner':
                return 'ask_planner must be handled by the calling agent loop, not executed directly.';
            default:
                return `Unknown tool "${name}".`;
        }
    }
    catch (err) {
        return `Error running ${name}: ${String(err instanceof Error ? err.message : err)}`;
    }
}
//# sourceMappingURL=tools.js.map