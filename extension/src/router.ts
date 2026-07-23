import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export type Role = 'general' | 'code';
export type Tier = 'local' | 'cloud';

export interface ProviderConfig {
  type: 'ollama' | 'anthropic';
  /** Ollama only. */
  endpoint?: string;
}

export interface ModelSpec {
  /** Stable id used for user selection and persistence, e.g. "local-general". */
  id: string;
  /** Key into ModelsConfig.providers. */
  provider: string;
  /** The model name/tag the provider itself understands. */
  model: string;
  /** Shown in the model picker. */
  label: string;
  tier: Tier;
  roles: Role[];
  /** $ per million input/output tokens. Local models are 0. */
  costPerMInput: number;
  costPerMOutput: number;
  description?: string;
}

export interface EscalationConfig {
  /** Escalate to the cheapest cloud model after this many local tool-call failures in a session. */
  maxLocalToolFailures: number;
  /** Escalate to cloud when the prompt's estimated complexity score is >= this. */
  complexityEscalateThreshold: number;
}

export interface RoutingConfig {
  escalation: EscalationConfig;
}

export interface ModelsConfig {
  providers: Record<string, ProviderConfig>;
  models: ModelSpec[];
  routing: RoutingConfig;
}

const DEFAULT_ROUTING: RoutingConfig = {
  escalation: { maxLocalToolFailures: 2, complexityEscalateThreshold: 6 },
};

const DEFAULT_CONFIG: ModelsConfig = {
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

/** The old single-endpoint, role-keyed shape produced by scripts/setup-local-models.sh. */
interface LegacyModelsConfig {
  endpoint: string;
  roles: Record<string, { model: string; description?: string }>;
}

function isLegacyConfig(raw: unknown): raw is LegacyModelsConfig {
  return !!raw && typeof raw === 'object' && 'endpoint' in raw && 'roles' in raw && !('models' in raw);
}

/** Upgrades the legacy single-endpoint config to the multi-provider shape, adding cloud tiers alongside it. */
function migrateLegacyConfig(legacy: LegacyModelsConfig): ModelsConfig {
  const models: ModelSpec[] = [];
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
export function loadModelsConfig(): ModelsConfig {
  const folders = vscode.workspace.workspaceFolders ?? [];
  for (const folder of folders) {
    const candidate = path.join(folder.uri.fsPath, 'models.config.json');
    if (fs.existsSync(candidate)) {
      try {
        const raw = JSON.parse(fs.readFileSync(candidate, 'utf8')) as unknown;
        if (isLegacyConfig(raw)) {
          return migrateLegacyConfig(raw);
        }
        const config = raw as Partial<ModelsConfig>;
        return {
          providers: config.providers ?? DEFAULT_CONFIG.providers,
          models: config.models ?? DEFAULT_CONFIG.models,
          routing: config.routing ?? DEFAULT_ROUTING,
        };
      } catch (err) {
        vscode.window.showWarningMessage(
          `bank-local-model-router: failed to parse ${candidate}, using defaults. (${String(err)})`
        );
      }
    }
  }
  return DEFAULT_CONFIG;
}

export function modelsForRole(models: ModelSpec[], role: Role): ModelSpec[] {
  return models.filter((m) => m.roles.includes(role));
}

export function findModel(config: ModelsConfig, id: string): ModelSpec | undefined {
  return config.models.find((m) => m.id === id);
}
