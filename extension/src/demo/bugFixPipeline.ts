import * as fs from 'fs';
import * as path from 'path';
import { fetchBugContext } from '../mcpClient';
import { buildAnalysisMessages, buildFixMessages } from '../promptEngine';
import { AnthropicProvider } from '../providers/anthropicProvider';
import { OllamaProvider } from '../providers/ollamaProvider';

const ANTHROPIC_MODEL = 'claude-sonnet-5';
const QWEN_MODEL = 'qwen2.5-coder:1.5b';
const CODE_BLOCK_RE = /```[a-zA-Z0-9_+-]*\n([\s\S]*?)```/;

export interface BugFixTrace {
  mcpContext: string;
  claudeInstructions: string;
  qwenOutput: string;
  fixedCode?: string;
  fixedFilePath?: string;
}

/**
 * Runs the full demo pipeline for the one hardcoded BANK-1010 bug scenario:
 * MCP (real bug context) -> prompt engine -> Anthropic (diagnosis + fix
 * instructions) -> prompt engine -> Qwen/Ollama (applies the fix locally).
 */
export async function runBugFixPipeline(opts: {
  workspaceRoot: string;
  anthropicApiKey: string;
  ollamaEndpoint: string;
  signal: AbortSignal;
  log: (line: string) => void;
}): Promise<BugFixTrace> {
  const { workspaceRoot, anthropicApiKey, ollamaEndpoint, signal, log } = opts;

  const buggyFilePath = path.join(workspaceRoot, 'demo', 'transferConsole.js');
  const buggyCode = fs.readFileSync(buggyFilePath, 'utf8');

  log('[MCP] querying mcp-server for authorizeTransfer bug context...');
  const mcpContext = await fetchBugContext(workspaceRoot);
  log(mcpContext);

  log(`\n[Claude/${ANTHROPIC_MODEL}] diagnosing root cause and writing fix instructions...`);
  const claude = new AnthropicProvider(anthropicApiKey);
  const analysis = await claude.chatWithTools(ANTHROPIC_MODEL, buildAnalysisMessages(mcpContext, buggyCode), [], signal);
  log(analysis.content);

  log(`\n[Qwen/${QWEN_MODEL}] applying fix instructions locally...`);
  const qwen = new OllamaProvider(ollamaEndpoint);
  const fix = await qwen.chatWithTools(QWEN_MODEL, buildFixMessages(analysis.content, buggyCode), [], signal);
  log(fix.content);

  const match = fix.content.match(CODE_BLOCK_RE);
  const fixedCode = match ? match[1].replace(/\n$/, '') : undefined;

  let fixedFilePath: string | undefined;
  if (fixedCode) {
    fixedFilePath = path.join(workspaceRoot, 'demo', 'transferConsole.fixed.js');
    fs.writeFileSync(fixedFilePath, fixedCode + '\n', 'utf8');
    log(`\n[done] wrote ${fixedFilePath}`);
  } else {
    log('\n[warn] could not extract a fenced code block from the Qwen output — nothing written.');
  }

  return { mcpContext, claudeInstructions: analysis.content, qwenOutput: fix.content, fixedCode, fixedFilePath };
}
