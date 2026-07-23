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
exports.OllamaProvider = void 0;
const ollama = __importStar(require("../ollamaClient"));
const types_1 = require("./types");
/** Adapts the existing Ollama HTTP client to the shared ChatProvider surface. Zero marginal cost. */
class OllamaProvider {
    endpoint;
    constructor(endpoint) {
        this.endpoint = endpoint;
    }
    streamChat(model, messages, signal) {
        return ollama.streamChat(this.endpoint, model, messages, signal);
    }
    async chatWithTools(model, messages, tools, signal) {
        const result = await ollama.chatWithTools(this.endpoint, model, messages, tools, signal);
        return { content: result.content, tool_calls: result.tool_calls };
    }
    async checkStatus() {
        return (0, types_1.withStatusTimeout)(async () => {
            try {
                const version = await ollama.checkVersion(this.endpoint);
                return { ok: true, detail: `Ollama ${version} at ${this.endpoint}` };
            }
            catch (err) {
                return { ok: false, detail: String(err instanceof Error ? err.message : err) };
            }
        }, `Ollama at ${this.endpoint}`);
    }
}
exports.OllamaProvider = OllamaProvider;
//# sourceMappingURL=ollamaProvider.js.map