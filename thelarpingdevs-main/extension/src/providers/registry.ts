import * as vscode from 'vscode';
import { ModelsConfig } from '../router';
import { AnthropicProvider } from './anthropicProvider';
import { OllamaProvider } from './ollamaProvider';
import { ChatProvider } from './types';

export const ANTHROPIC_API_KEY_SECRET = 'bankLocal.anthropicApiKey';

/** How long to wait on the OS secret-storage backend before giving up and treating the key as unset. */
const SECRET_LOOKUP_TIMEOUT_MS = 3000;

/**
 * On Linux hosts without a running keyring/secret-service (common in bare
 * WSL or headless remote setups — no gnome-keyring, no libsecret backend),
 * VS Code's SecretStorage API can hang indefinitely instead of erroring.
 * Bound it so a missing keyring degrades to "no cloud key configured"
 * instead of freezing the whole panel on load.
 */
async function getSecretWithTimeout(context: vscode.ExtensionContext, key: string): Promise<string | undefined> {
  return Promise.race([
    Promise.resolve(context.secrets.get(key)).catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), SECRET_LOOKUP_TIMEOUT_MS)),
  ]);
}

/**
 * Builds one ChatProvider per configured provider entry. Onboarding a new
 * backend (another Ollama-compatible endpoint, a different cloud API, etc.)
 * means adding a "type" case here and a provider entry in models.config.json
 * — the router and UI never need to change.
 */
export async function buildProviders(
  config: ModelsConfig,
  context: vscode.ExtensionContext
): Promise<Record<string, ChatProvider>> {
  const providers: Record<string, ChatProvider> = {};

  for (const [name, providerConfig] of Object.entries(config.providers)) {
    switch (providerConfig.type) {
      case 'ollama':
        providers[name] = new OllamaProvider(providerConfig.endpoint ?? 'http://127.0.0.1:11434');
        break;
      case 'anthropic': {
        const apiKey = await getSecretWithTimeout(context, ANTHROPIC_API_KEY_SECRET);
        if (apiKey) {
          providers[name] = new AnthropicProvider(apiKey);
        }
        break;
      }
    }
  }

  return providers;
}
