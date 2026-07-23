# localforge-mcp-server

An MCP server that exposes a workspace — files, layout, symbols, imports — as
structured, queryable resources and tools, instead of concatenating whole files
into a prompt. Built for Pod 2's planner to use as its context layer (see
`../project-context.md`, section 5: "MCP is the context layer").

The server itself doesn't call any LLM. It's a plain MCP server: something else
(a planner backend) connects to it as an MCP client and decides what to fetch.

## Build

```bash
npm install
npm run build
```

## Run standalone

```bash
node dist/index.js --root /path/to/workspace
# or
WORKSPACE_ROOT=/path/to/workspace node dist/index.js
```

Talks MCP over stdio (newline-delimited JSON-RPC on stdin/stdout) — no HTTP server,
no open port. Defaults `--root` to the current working directory if omitted.

## Try it without writing any client code

```bash
npx @modelcontextprotocol/inspector node dist/index.js --root /path/to/workspace
```

Opens a local web UI to list resources/tools and call them interactively.

## What it exposes

**Resources** (URI-addressable):
- `workspace://layout` — a JSON directory tree of the workspace (excludes
  `node_modules`, `.git`, `out`, `dist`, `build`), capped at 2000 entries.
- `file:///{path}` — raw contents of a file, `path` relative to the workspace
  root. Capped at 200KB; larger files return a message instead of their content.
  Path traversal outside the root is rejected.

**Tools** (invokable):
- `search_code(query)` — literal or regex substring search across workspace text
  files, returning `path:line: text` matches (capped at 40).
- `get_symbols(path)` — top-level function/class/interface/const-arrow-function
  declarations in a file.
- `get_imports(path)` — import/require statements in a file.

`get_symbols`/`get_imports` are regex heuristics (`src/analysis.ts`), not a real
parser — good enough to answer "what's in this file" without a per-language
dependency. Swap in a proper parser (e.g. tree-sitter) there later if needed;
nothing else needs to change.

## Connecting from a planner backend

Use the SDK's client side, not a raw subprocess pipe:

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({
  command: 'node',
  args: ['dist/index.js', '--root', workspacePath],
});
const client = new Client({ name: 'planner', version: '0.1.0' });
await client.connect(transport);

const layout = await client.readResource({ uri: 'workspace://layout' });
const file = await client.readResource({ uri: 'file:///src/app.ts' });
const hits = await client.callTool({ name: 'search_code', arguments: { query: 'TODO' } });
```

The planner's own code decides what to fetch and folds it into the Gemini
prompt — the model itself does not connect to this server directly.
