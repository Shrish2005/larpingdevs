# Model Router: Architecture & Pipeline

This document describes the cost-optimized model routing system in the
`extension/` VS Code extension. It lets staff pick any configured model
(local Ollama or Claude cloud) explicitly, or let the router pick for them —
defaulting to free local models and escalating to paid Claude models only
when a task actually needs it.

See [LOCAL_MODELS.md](./LOCAL_MODELS.md) for the local-model setup steps this
builds on.

## Goals

1. **Cheapest-first.** Local models cost $0 per token. Every request tries
   local before cloud, unless the user explicitly picks a cloud model.
2. **User choice.** A model picker on each chat tab lets staff force a
   specific model (e.g. "always use Claude Sonnet for this") or leave it on
   `Auto` and let the router decide.
3. **Easy onboarding of new endpoints.** Adding a provider (another
   Ollama-compatible server, a different cloud API) is one new class plus one
   config entry — the router, cost tracker, and UI never change.
4. **Claude-like processing, at local prices.** The Code role runs the same
   read → search → edit tool-calling loop Claude Code uses
   (`list_files` / `read_file` / `search_code` / `search_definition` /
   `edit_file` / `write_file`), driven by whichever model — local or cloud —
   is currently selected.

## Architecture

```
                         ┌─────────────────────────┐
                         │   webviewProvider.ts     │  UI: chat tabs, model
                         │   (per-session state)    │  picker, cost badge
                         └───────────┬─────────────┘
                                     │ role, prompt, selectedModelId
                                     ▼
                         ┌─────────────────────────┐
                         │      taskRouter.ts       │  chooseModel(...)
                         │  (chooseModel + score)   │  → { model, reason }
                         └───────────┬─────────────┘
                                     │ ModelSpec
                                     ▼
                         ┌─────────────────────────┐
                         │        router.ts         │  ModelSpec catalog,
                         │  (models.config.json)     │  loaded from config
                         └───────────┬─────────────┘
                                     │ model.provider
                                     ▼
                    ┌────────────────────────────────────┐
                    │      providers/registry.ts          │  one ChatProvider
                    │  (builds provider instances)        │  per configured
                    └───────┬─────────────────┬──────────┘  provider
                            ▼                 ▼
                ┌──────────────────┐ ┌──────────────────────┐
                │ OllamaProvider    │ │ AnthropicProvider     │
                │ (local, free)     │ │ (cloud, metered)      │
                └──────────────────┘ └──────────────────────┘
                            │                 │
                            ▼                 ▼
                  local Ollama server    api.anthropic.com
```

### `models.config.json` — the model catalog

A single config file lists every provider and every model, e.g.:

```json
{
  "providers": {
    "ollama": { "type": "ollama", "endpoint": "http://127.0.0.1:11434" },
    "anthropic": { "type": "anthropic" }
  },
  "models": [
    { "id": "local-general", "provider": "ollama", "model": "llama3.1:8b-instruct-q4_K_M",
      "label": "Local · General (free)", "tier": "local", "roles": ["general"],
      "costPerMInput": 0, "costPerMOutput": 0 },
    { "id": "claude-haiku", "provider": "anthropic", "model": "claude-haiku-4-5",
      "label": "Claude Haiku 4.5 (cloud, cheap)", "tier": "cloud", "roles": ["general", "code"],
      "costPerMInput": 1, "costPerMOutput": 5 }
  ],
  "routing": {
    "escalation": { "maxLocalToolFailures": 2, "complexityEscalateThreshold": 6 }
  }
}
```

**Onboarding a new endpoint** means two edits, no code changes for the
common case:

- Another Ollama-compatible server (LM Studio, vLLM's OpenAI-compatible
  route, etc.): add a `"type": "ollama"` provider with its `endpoint`, then a
  model entry pointing at it.
- A genuinely different API shape: add a new `ChatProvider` implementation
  under `extension/src/providers/` (see `types.ts` for the three methods to
  implement — `streamChat`, `chatWithTools`, `checkStatus`), register its
  `type` in `providers/registry.ts`, then add config entries. Everything
  downstream (router, cost tracker, UI) is provider-agnostic.

`models.config.json` also still accepts the old single-endpoint,
role-keyed shape produced by `scripts/setup-local-models.sh` — `router.ts`
upgrades it automatically and adds the Claude cloud tiers alongside it, so
existing setups don't break.

### `providers/*.ts` — the provider abstraction

Every backend implements the same `ChatProvider` interface
(`extension/src/providers/types.ts`):

```ts
interface ChatProvider {
  streamChat(model, messages, signal): AsyncGenerator<string>;
  chatWithTools(model, messages, tools, signal): Promise<ProviderChatResult>;
  checkStatus(): Promise<{ ok: boolean; detail: string }>;
}
```

- `OllamaProvider` wraps the existing `ollamaClient.ts` HTTP client — no
  behavior change from before, just conforms to the shared interface.
- `AnthropicProvider` wraps `@anthropic-ai/sdk`, translating the extension's
  internal `ChatMessage[]` / tool-definition format to and from the Claude
  Messages API shape (system prompt extraction, `tool_use`/`tool_result`
  content blocks, token usage on the response).

The Claude API key lives in VS Code's `SecretStorage` (never in
`models.config.json` or any file on disk). Set it via **Bank Local Models:
Set Claude API Key** in the command palette; clear it with **Bank Local
Models: Clear Claude API Key**. Until a key is set, cloud models are simply
absent from the provider map — the router falls back to local, and the UI
shows a one-click "Set Claude API key…" prompt if a cloud model is picked
explicitly with no key configured.

### `taskRouter.ts` — the routing pipeline

`chooseModel(models, routing, context)` is the whole decision:

1. **Explicit pick wins.** If the user selected a specific model on that
   chat tab (not "Auto"), use it — no scoring, no override.
2. **Auto: local first.** With "Auto" selected, prefer the free local model
   for the role.
3. **Escalate on signal, not vibes.** Two independent triggers push
   "Auto" onto the cheapest cloud tier instead:
   - **Repeated local failure**: the session has hit
     `routing.escalation.maxLocalToolFailures` local tool-calling/parse
     failures (small local models frequently mis-format tool calls or
     return empty responses under load).
   - **Complexity score**: a cheap, local heuristic
     (`estimateComplexity`) scores the prompt on length, code-shaped
     content, and phrases signaling a genuinely hard task ("across the
     codebase", "security audit", "large refactor", …). At or above
     `routing.escalation.complexityEscalateThreshold`, escalate.
4. Escalation always picks the **cheapest** cloud tier first
   (`costPerMInput` ascending) — Haiku before Sonnet — so paying for
   capability is also cost-minimized.

The Code role's agent loop re-runs this decision **mid-conversation**: if a
tool call errors out while on a local model, the next iteration re-checks
the route and can escalate to cloud without the user restarting the chat.

Every routing decision is surfaced in the UI ("Local · Code (free) — auto:
local model (free), task looks routine" / "escalated to cloud — complexity
score 7 (threshold 6)") so routing is never a black box.

### `costTracker.ts` — cost visibility

Local calls cost nothing and are never recorded. Every Claude response
carries `usage.input_tokens` / `usage.output_tokens`; `CostTracker.record()`
multiplies those by the model's configured `$/1M tokens` rates and
accumulates a running total in `globalState`, shown live in the panel as
"Cloud spend this install: $X.XXXX". This makes the savings from
local-first routing something you can point to, not just assume.

## Pipeline, end to end

1. User types a prompt in a chat tab (General or Code) with a model picker
   set to `Auto` or a specific model.
2. `webviewProvider.ts` calls `chooseModel(...)` to get a `ModelSpec` +
   human-readable `reason`.
3. It looks up the matching `ChatProvider` from the pre-built provider map
   (skipping straight to an explanatory "set your API key" error if a cloud
   model was picked with no key configured).
4. **General role**: streams the response via `provider.streamChat(...)`,
   token by token, straight to the chat bubble.
5. **Code role**: runs the same tool-calling agent loop regardless of
   provider — `provider.chatWithTools(...)` with the shared
   `list_files`/`read_file`/`search_code`/`search_definition`/`edit_file`/
   `write_file` tool set (`extension/src/tools.ts`), executing each
   requested tool call, feeding the result back, and repeating until the
   model stops calling tools or the 12-iteration cap is hit — mirroring how
   Claude Code investigates before editing (search → read → edit), just
   running for free on local hardware until the task's difficulty or local
   model's reliability says otherwise.
6. Any usage the provider reports is priced and added to the running cloud
   spend total shown in the panel.
