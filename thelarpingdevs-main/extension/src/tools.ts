import * as vscode from 'vscode';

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
      description: 'Search text files in the workspace for a literal substring or regex, returning matching lines with file/line numbers.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Substring or regular expression to search for.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        'Create or overwrite a file with the given full text content, given a path relative to the workspace root. ' +
        'Always pass the complete intended file contents, not a partial diff.',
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
];

function workspaceRoot(): vscode.WorkspaceFolder {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    throw new Error('No workspace folder is open.');
  }
  return folders[0];
}

function resolveUri(relativePath: string): vscode.Uri {
  const root = workspaceRoot();
  const normalized = relativePath.replace(/^\.?\/+/, '');
  return vscode.Uri.joinPath(root.uri, normalized);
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

async function searchCode(query: string): Promise<string> {
  if (!query.trim()) {
    return 'search_code requires a non-empty query.';
  }
  let regex: RegExp;
  try {
    regex = new RegExp(query, 'i');
  } catch {
    regex = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
  const uris = await vscode.workspace.findFiles('**/*', EXCLUDE_GLOB, 2000);
  const matches: string[] = [];
  for (const uri of uris) {
    if (matches.length >= MAX_SEARCH_MATCHES) {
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
    for (let i = 0; i < lines.length && matches.length < MAX_SEARCH_MATCHES; i++) {
      if (regex.test(lines[i])) {
        const relPath = vscode.workspace.asRelativePath(uri, false);
        matches.push(`${relPath}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
      }
    }
  }
  if (matches.length === 0) {
    return `No matches for "${query}".`;
  }
  const suffix = matches.length === MAX_SEARCH_MATCHES ? `\n… (truncated at ${MAX_SEARCH_MATCHES} matches)` : '';
  return matches.join('\n') + suffix;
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

  const addedLines = content.split('\n').length;
  const removedLines = previous.split('\n').length;
  return existed
    ? `Wrote ${relativePath} (${removedLines} → ${addedLines} lines).`
    : `Created ${relativePath} (${addedLines} lines).`;
}

export interface ToolCallResult {
  summary: string;
}

/** Executes a tool call by name with pre-parsed JSON arguments, returning text to feed back to the model. */
export async function executeTool(name: string, args: Record<string, unknown>): Promise<string> {
  try {
    switch (name) {
      case 'list_files':
        return await listFiles(typeof args.pattern === 'string' ? args.pattern : undefined);
      case 'read_file':
        return await readFile(String(args.path ?? ''));
      case 'search_code':
        return await searchCode(String(args.query ?? ''));
      case 'write_file':
        return await writeFile(String(args.path ?? ''), String(args.content ?? ''));
      default:
        return `Unknown tool "${name}".`;
    }
  } catch (err) {
    return `Error running ${name}: ${String(err instanceof Error ? err.message : err)}`;
  }
}
