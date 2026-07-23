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
const http = __importStar(require("http"));
const path = __importStar(require("path"));
const bugFixPipeline_1 = require("./demo/bugFixPipeline");
/**
 * Standalone (non-VS-Code) HTTP server so website-bug-demo.html's Run button
 * can trigger the real MCP -> Claude -> Qwen pipeline from a browser via SSE.
 * Run with: ANTHROPIC_API_KEY=sk-ant-... node out/demoServer.js
 */
const PORT = Number(process.env.DEMO_SERVER_PORT ?? 8787);
const OLLAMA_ENDPOINT = process.env.OLLAMA_ENDPOINT ?? 'http://127.0.0.1:11434';
// out/demoServer.js -> extension/out -> extension -> repo root
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');
function sendEvent(res, event, data) {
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
    (0, bugFixPipeline_1.runBugFixPipeline)({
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
//# sourceMappingURL=demoServer.js.map