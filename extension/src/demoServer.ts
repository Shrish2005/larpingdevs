import * as http from 'http';
import * as path from 'path';
import { runBugFixPipeline } from './demo/bugFixPipeline';

/**
 * Standalone (non-VS-Code) HTTP server so website-bug-demo.html's Run button
 * can trigger the real MCP -> Claude -> Qwen pipeline from a browser via SSE.
 * Run with: ANTHROPIC_API_KEY=sk-ant-... node out/demoServer.js
 */

const PORT = Number(process.env.DEMO_SERVER_PORT ?? 8787);
const OLLAMA_ENDPOINT = process.env.OLLAMA_ENDPOINT ?? 'http://127.0.0.1:11434';
// out/demoServer.js -> extension/out -> extension -> repo root
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

function sendEvent(res: http.ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (req.url !== '/api/run-bug-fix-demo') {
    res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
    res.end('not found');
    return;
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': '*' });
    sendEvent(res, 'pipeline_error', 'ANTHROPIC_API_KEY is not set on the demo server. Restart it with the key set.');
    res.end();
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });

  const abortController = new AbortController();
  req.on('close', () => abortController.abort());

  runBugFixPipeline({
    workspaceRoot: WORKSPACE_ROOT,
    anthropicApiKey: apiKey,
    ollamaEndpoint: OLLAMA_ENDPOINT,
    signal: abortController.signal,
    log: (line) => sendEvent(res, 'log', line),
  })
    .then((trace) => sendEvent(res, 'done', trace))
    .catch((err) => sendEvent(res, 'pipeline_error', String(err instanceof Error ? err.message : err)))
    .finally(() => res.end());
});

server.listen(PORT, () => {
  console.log(`[demo-server] listening on http://127.0.0.1:${PORT}`);
  console.log(`[demo-server] workspace root: ${WORKSPACE_ROOT}`);
  console.log(`[demo-server] ollama endpoint: ${OLLAMA_ENDPOINT}`);
  if (!process.env.ANTHROPIC_API_KEY) {
    console.warn('[demo-server] WARNING: ANTHROPIC_API_KEY is not set — requests will fail until it is.');
  }
});
