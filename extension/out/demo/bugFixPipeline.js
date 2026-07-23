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
exports.runBugFixPipeline = runBugFixPipeline;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const mcpClient_1 = require("../mcpClient");
const promptEngine_1 = require("../promptEngine");
const anthropicProvider_1 = require("../providers/anthropicProvider");
const ollamaProvider_1 = require("../providers/ollamaProvider");
const ANTHROPIC_MODEL = 'claude-sonnet-5';
const QWEN_MODEL = 'qwen2.5-coder:1.5b';
const CODE_BLOCK_RE = /```[a-zA-Z0-9_+-]*\n([\s\S]*?)```/;
/**
 * Runs the full demo pipeline for the one hardcoded BANK-1010 bug scenario:
 * MCP (real bug context) -> prompt engine -> Anthropic (diagnosis + fix
 * instructions) -> prompt engine -> Qwen/Ollama (applies the fix locally).
 */
async function runBugFixPipeline(opts) {
    const { workspaceRoot, anthropicApiKey, ollamaEndpoint, signal, log } = opts;
    const buggyFilePath = path.join(workspaceRoot, 'demo', 'transferConsole.js');
    const buggyCode = fs.readFileSync(buggyFilePath, 'utf8');
    log('[MCP] querying mcp-server for authorizeTransfer bug context...');
    const mcpContext = await (0, mcpClient_1.fetchBugContext)(workspaceRoot);
    log(mcpContext);
    log(`\n[Claude/${ANTHROPIC_MODEL}] diagnosing root cause and writing fix instructions...`);
    const claude = new anthropicProvider_1.AnthropicProvider(anthropicApiKey);
    const analysis = await claude.chatWithTools(ANTHROPIC_MODEL, (0, promptEngine_1.buildAnalysisMessages)(mcpContext, buggyCode), [], signal);
    log(analysis.content);
    log(`\n[Qwen/${QWEN_MODEL}] applying fix instructions locally...`);
    const qwen = new ollamaProvider_1.OllamaProvider(ollamaEndpoint);
    const fix = await qwen.chatWithTools(QWEN_MODEL, (0, promptEngine_1.buildFixMessages)(analysis.content, buggyCode), [], signal);
    log(fix.content);
    const match = fix.content.match(CODE_BLOCK_RE);
    const fixedCode = match ? match[1].replace(/\n$/, '') : undefined;
    let fixedFilePath;
    if (fixedCode) {
        fixedFilePath = path.join(workspaceRoot, 'demo', 'transferConsole.fixed.js');
        fs.writeFileSync(fixedFilePath, fixedCode + '\n', 'utf8');
        log(`\n[done] wrote ${fixedFilePath}`);
    }
    else {
        log('\n[warn] could not extract a fenced code block from the Qwen output — nothing written.');
    }
    return { mcpContext, claudeInstructions: analysis.content, qwenOutput: fix.content, fixedCode, fixedFilePath };
}
//# sourceMappingURL=bugFixPipeline.js.map