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
exports.loadModelsConfig = loadModelsConfig;
exports.resolveRole = resolveRole;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const vscode = __importStar(require("vscode"));
const DEFAULT_CONFIG = {
    endpoint: 'http://127.0.0.1:11434',
    roles: {
        general: {
            model: 'llama3.1:8b-instruct-q4_K_M',
            description: 'General-purpose prompting for bank staff.',
        },
        code: {
            model: 'qwen2.5-coder:7b',
            description: 'Coding agent role: code generation, refactors, tool-directed edits.',
        },
    },
};
/**
 * models.config.json is produced by scripts/setup-local-models.sh at the repo
 * root. Falls back to DEFAULT_CONFIG (kept in sync with that script) if the
 * file hasn't been generated yet, so the extension still activates.
 */
function loadModelsConfig() {
    const folders = vscode.workspace.workspaceFolders ?? [];
    for (const folder of folders) {
        const candidate = path.join(folder.uri.fsPath, 'models.config.json');
        if (fs.existsSync(candidate)) {
            try {
                const raw = fs.readFileSync(candidate, 'utf8');
                return JSON.parse(raw);
            }
            catch (err) {
                vscode.window.showWarningMessage(`bank-local-model-router: failed to parse ${candidate}, using defaults. (${String(err)})`);
            }
        }
    }
    return DEFAULT_CONFIG;
}
function resolveRole(config, role) {
    const roleConfig = config.roles[role];
    if (!roleConfig) {
        throw new Error(`No model configured for role "${role}". Run scripts/setup-local-models.sh.`);
    }
    return roleConfig;
}
//# sourceMappingURL=router.js.map