"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ANTHROPIC_API_KEY_SECRET = void 0;
exports.buildProviders = buildProviders;
const anthropicProvider_1 = require("./anthropicProvider");
const ollamaProvider_1 = require("./ollamaProvider");
exports.ANTHROPIC_API_KEY_SECRET = 'bankLocal.anthropicApiKey';
/** How long to wait on the OS secret-storage backend before giving up and treating the key as unset. */
const SECRET_LOOKUP_TIMEOUT_MS = 3000;
/**
 * On Linux hosts without a running keyring/secret-service (common in bare
 * WSL or headless remote setups — no gnome-keyring, no libsecret backend),
 * VS Code's SecretStorage API can hang indefinitely instead of erroring.
 * Bound it so a missing keyring degrades to "no cloud key configured"
 * instead of freezing the whole panel on load.
 */
async function getSecretWithTimeout(context, key) {
    return Promise.race([
        Promise.resolve(context.secrets.get(key)).catch(() => undefined),
        new Promise((resolve) => setTimeout(() => resolve(undefined), SECRET_LOOKUP_TIMEOUT_MS)),
    ]);
}
/**
 * Builds one ChatProvider per configured provider entry. Onboarding a new
 * backend (another Ollama-compatible endpoint, a different cloud API, etc.)
 * means adding a "type" case here and a provider entry in models.config.json
 * — the router and UI never need to change.
 */
async function buildProviders(config, context) {
    const providers = {};
    for (const [name, providerConfig] of Object.entries(config.providers)) {
        switch (providerConfig.type) {
            case 'ollama':
                providers[name] = new ollamaProvider_1.OllamaProvider(providerConfig.endpoint ?? 'http://127.0.0.1:11434');
                break;
            case 'anthropic': {
                const apiKey = await getSecretWithTimeout(context, exports.ANTHROPIC_API_KEY_SECRET);
                if (apiKey) {
                    providers[name] = new anthropicProvider_1.AnthropicProvider(apiKey);
                }
                break;
            }
        }
    }
    return providers;
}
//# sourceMappingURL=registry.js.map