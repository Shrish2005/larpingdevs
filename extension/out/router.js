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
exports.modelsForRole = modelsForRole;
exports.findModel = findModel;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const vscode = __importStar(require("vscode"));
const DEFAULT_ROUTING = {
    escalation: { maxLocalToolFailures: 2, complexityEscalateThreshold: 6 },
};
const DEFAULT_CONFIG = {
    providers: {
        ollama: { type: 'ollama', endpoint: 'http://127.0.0.1:11434' },
        anthropic: { type: 'anthropic' },
    },
    models: [
        {
            id: 'local-general',
            provider: 'ollama',
            model: 'llama3.1:8b-instruct-q4_K_M',
            label: 'Local · General (free)',
            tier: 'local',
            roles: ['general'],
            costPerMInput: 0,
            costPerMOutput: 0,
            description: 'General-purpose prompting for bank staff.',
        },
        {
            id: 'local-code',
            provider: 'ollama',
            model: 'qwen2.5-coder:7b',
            label: 'Local · Code (free)',
            tier: 'local',
            roles: ['code'],
            costPerMInput: 0,
            costPerMOutput: 0,
            description: 'Coding agent role: code generation, refactors, tool-directed edits.',
        },
        {
            id: 'claude-haiku',
            provider: 'anthropic',
            model: 'claude-haiku-4-5',
            label: 'Claude Haiku 4.5 (cloud, cheap)',
            tier: 'cloud',
            roles: ['general', 'code'],
            costPerMInput: 1,
            costPerMOutput: 5,
            description: 'Cheapest cloud escalation tier — fast and cost-effective for moderate tasks.',
        },
        {
            id: 'claude-sonnet',
            provider: 'anthropic',
            model: 'claude-sonnet-5',
            label: 'Claude Sonnet 5 (cloud, strongest)',
            tier: 'cloud',
            roles: ['general', 'code'],
            costPerMInput: 3,
            costPerMOutput: 15,
            description: 'Highest-capability escalation tier for hard or high-stakes tasks.',
        },
    ],
    routing: DEFAULT_ROUTING,
};
function isLegacyConfig(raw) {
    return !!raw && typeof raw === 'object' && 'endpoint' in raw && 'roles' in raw && !('models' in raw);
}
/** Upgrades the legacy single-endpoint config to the multi-provider shape, adding cloud tiers alongside it. */
function migrateLegacyConfig(legacy) {
    const models = [];
    for (const [role, roleConfig] of Object.entries(legacy.roles)) {
        if (role !== 'general' && role !== 'code') {
            continue;
        }
        models.push({
            id: `local-${role}`,
            provider: 'ollama',
            model: roleConfig.model,
            label: `Local · ${role === 'general' ? 'General' : 'Code'} (free)`,
            tier: 'local',
            roles: [role],
            costPerMInput: 0,
            costPerMOutput: 0,
            description: roleConfig.description,
        });
    }
    return {
        providers: {
            ollama: { type: 'ollama', endpoint: legacy.endpoint },
            anthropic: { type: 'anthropic' },
        },
        models: [...models, ...DEFAULT_CONFIG.models.filter((m) => m.tier === 'cloud')],
        routing: DEFAULT_ROUTING,
    };
}
/**
 * models.config.json is produced by scripts/setup-local-models.sh (legacy shape)
 * or hand-written in the multi-provider shape below. Falls back to
 * DEFAULT_CONFIG if the file hasn't been generated yet, so the extension
 * still activates.
 */
function loadModelsConfig() {
    const folders = vscode.workspace.workspaceFolders ?? [];
    for (const folder of folders) {
        const candidate = path.join(folder.uri.fsPath, 'models.config.json');
        if (fs.existsSync(candidate)) {
            try {
                const raw = JSON.parse(fs.readFileSync(candidate, 'utf8'));
                if (isLegacyConfig(raw)) {
                    return migrateLegacyConfig(raw);
                }
                const config = raw;
                return {
                    providers: config.providers ?? DEFAULT_CONFIG.providers,
                    models: config.models ?? DEFAULT_CONFIG.models,
                    routing: config.routing ?? DEFAULT_ROUTING,
                };
            }
            catch (err) {
                vscode.window.showWarningMessage(`bank-local-model-router: failed to parse ${candidate}, using defaults. (${String(err)})`);
            }
        }
    }
    return DEFAULT_CONFIG;
}
function modelsForRole(models, role) {
    return models.filter((m) => m.roles.includes(role));
}
function findModel(config, id) {
    return config.models.find((m) => m.id === id);
}
//# sourceMappingURL=router.js.map