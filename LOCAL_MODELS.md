# Local Model Router

Runs two locally-hosted models via [Ollama](https://ollama.com) and exposes them
inside VS Code as chat participants:

* `@bank-general` — general-purpose prompting (Q&A, drafting, summarization).
* `@bank-code` — coding agent (code generation, refactors, directed edits).

## 1. Download the models

```bash
./scripts/setup-local-models.sh
```

This will:

* Install Ollama if it isn't already present.
* Start `ollama serve` in the background if it isn't running.
* Pull `llama3.1:8b-instruct-q4_K_M` (general) and `qwen2.5-coder:7b` (code).
* Write `models.config.json` at the repo root with the endpoint + role → model mapping.
* Send a one-line test prompt to each model to confirm it responds.

To use different models or a different Ollama host, set env vars before running:

```bash
GENERAL_MODEL=llama3.1:8b-instruct-q4_K_M CODE_MODEL=qwen2.5-coder:14b ./scripts/setup-local-models.sh
```

## 2. Build and run the extension

```bash
cd extension
npm install
npm run compile
```

Then open the `extension/` folder in VS Code and press **F5** to launch an
Extension Development Host window with the router loaded.

## 3. Use it

In the Development Host's chat panel:

```
@bank-general What's our policy on X?
@bank-code Refactor this function to use async/await
```

Run **Bank Local Models: Check Ollama Status** from the command palette to
confirm Ollama is reachable and see which model is mapped to each role.

## Troubleshooting

* **"Cannot reach Ollama"** — make sure `ollama serve` is running
  (`curl http://127.0.0.1:11434/api/version` should return a version string).
* **Model not found errors** — re-run `scripts/setup-local-models.sh`, or
  `ollama pull <model>` manually for whichever model is missing.
* **Slow responses** — drop to a smaller model (e.g. `qwen2.5-coder:7b`
  instead of `14b`) if you're on a lower-VRAM GPU.
