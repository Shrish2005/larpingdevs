import * as path from 'path';
import { z } from 'zod';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { getLayout, readWorkspaceFile, resolveInWorkspace, searchWorkspace } from './workspace';
import { getSymbols, getImports } from './analysis';

function resolveRoot(): string {
  const argIndex = process.argv.indexOf('--root');
  const fromArg = argIndex !== -1 ? process.argv[argIndex + 1] : undefined;
  return path.resolve(fromArg ?? process.env.WORKSPACE_ROOT ?? process.cwd());
}

const root = resolveRoot();

const server = new McpServer({ name: 'localforge-workspace', version: '0.1.0' });

server.registerResource(
  'layout',
  'workspace://layout',
  { title: 'Workspace layout', description: 'Directory tree of the workspace (excludes node_modules/.git/out/dist/build).', mimeType: 'application/json' },
  async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(getLayout(root), null, 2) }],
  })
);

server.registerResource(
  'file',
  new ResourceTemplate('file:///{+path}', { list: undefined }),
  { title: 'Workspace file', description: 'Raw contents of a file, given a path relative to the workspace root.' },
  async (uri, { path: relativePath }) => {
    const text = readWorkspaceFile(root, String(relativePath));
    return { contents: [{ uri: uri.href, text }] };
  }
);

server.registerTool(
  'search_code',
  {
    title: 'Search code',
    description: 'Search text files in the workspace for a literal substring or regex, returning file:line matches.',
    inputSchema: { query: z.string() },
  },
  async ({ query }) => {
    const matches = searchWorkspace(root, query);
    const text = matches.length === 0 ? `No matches for "${query}".` : matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join('\n');
    return { content: [{ type: 'text', text }] };
  }
);

server.registerTool(
  'get_symbols',
  {
    title: 'Get symbols',
    description: 'Top-level function/class/interface declarations in a file (heuristic, not a full parser).',
    inputSchema: { path: z.string() },
  },
  async ({ path: relativePath }) => {
    const content = readWorkspaceFile(root, relativePath);
    const symbols = getSymbols(content, path.extname(relativePath));
    return { content: [{ type: 'text', text: JSON.stringify(symbols, null, 2) }] };
  }
);

server.registerTool(
  'get_imports',
  {
    title: 'Get imports',
    description: 'Import/require statements in a file (heuristic, not a full parser).',
    inputSchema: { path: z.string() },
  },
  async ({ path: relativePath }) => {
    const content = readWorkspaceFile(root, relativePath);
    const imports = getImports(content, path.extname(relativePath));
    return { content: [{ type: 'text', text: JSON.stringify(imports, null, 2) }] };
  }
);

async function main() {
  resolveInWorkspace(root, '.'); // fail fast if root itself is bogus
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('localforge-mcp-server failed to start:', err);
  process.exit(1);
});
