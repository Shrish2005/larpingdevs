import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export interface RoleConfig {
  model: string;
  description?: string;
}

export interface ModelsConfig {
  endpoint: string;
  roles: Record<string, RoleConfig>;
}

const DEFAULT_CONFIG: ModelsConfig = {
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
export function loadModelsConfig(): ModelsConfig {
  const folders = vscode.workspace.workspaceFolders ?? [];
  for (const folder of folders) {
    const candidate = path.join(folder.uri.fsPath, 'models.config.json');
    if (fs.existsSync(candidate)) {
      try {
        const raw = fs.readFileSync(candidate, 'utf8');
        return JSON.parse(raw) as ModelsConfig;
      } catch (err) {
        vscode.window.showWarningMessage(
          `bank-local-model-router: failed to parse ${candidate}, using defaults. (${String(err)})`
        );
      }
    }
  }
  return DEFAULT_CONFIG;
}

export function resolveRole(config: ModelsConfig, role: 'general' | 'code'): RoleConfig {
  const roleConfig = config.roles[role];
  if (!roleConfig) {
    throw new Error(`No model configured for role "${role}". Run scripts/setup-local-models.sh.`);
  }
  return roleConfig;
}
