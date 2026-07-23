import * as path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

/**
 * Hardcoded for the single BANK-1010 demo scenario: spawns the local
 * mcp-server, asks it to locate `authorizeTransfer` and list the symbols in
 * the file that defines it, then disconnects. Not a general-purpose client —
 * the query and target file are fixed on purpose for this one bug.
 */
export async function fetchBugContext(workspaceRoot: string): Promise<string> {
  const serverEntry = path.join(workspaceRoot, 'mcp-server', 'dist', 'index.js');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry, '--root', workspaceRoot],
  });

  const client = new Client({ name: 'bank-local-bugfix-demo', version: '0.0.1' });

  try {
    await client.connect(transport);

    const searchResult = await client.callTool({
      name: 'search_code',
      arguments: { query: 'authorizeTransfer' },
    });

    const symbolsResult = await client.callTool({
      name: 'get_symbols',
      arguments: { path: 'demo/transferConsole.js' },
    });

    const searchText = extractText(searchResult.content);
    const symbolsText = extractText(symbolsResult.content);

    return [
      '--- MCP search_code("authorizeTransfer") ---',
      searchText,
      '',
      '--- MCP get_symbols("demo/transferConsole.js") ---',
      symbolsText,
    ].join('\n');
  } finally {
    await client.close();
  }
}

function extractText(content: unknown): string {
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .filter((block): block is { type: 'text'; text: string } => (block as { type?: string })?.type === 'text')
    .map((block) => block.text)
    .join('\n');
}
