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
exports.fetchBugContext = fetchBugContext;
const path = __importStar(require("path"));
const index_js_1 = require("@modelcontextprotocol/sdk/client/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/client/stdio.js");
/**
 * Hardcoded for the single BANK-1010 demo scenario: spawns the local
 * mcp-server, asks it to locate `authorizeTransfer` and list the symbols in
 * the file that defines it, then disconnects. Not a general-purpose client —
 * the query and target file are fixed on purpose for this one bug.
 */
async function fetchBugContext(workspaceRoot) {
    const serverEntry = path.join(workspaceRoot, 'mcp-server', 'dist', 'index.js');
    const transport = new stdio_js_1.StdioClientTransport({
        command: process.execPath,
        args: [serverEntry, '--root', workspaceRoot],
    });
    const client = new index_js_1.Client({ name: 'bank-local-bugfix-demo', version: '0.0.1' });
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
    }
    finally {
        await client.close();
    }
}
function extractText(content) {
    if (!Array.isArray(content)) {
        return '';
    }
    return content
        .filter((block) => block?.type === 'text')
        .map((block) => block.text)
        .join('\n');
}
//# sourceMappingURL=mcpClient.js.map