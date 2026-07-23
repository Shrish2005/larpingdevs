#!/usr/bin/env bash
# Installs Ollama (if needed) and pulls the local models used by the VS Code
# extension router: one general-purpose model and one coding-agent model.
#
# Usage:
#   ./scripts/setup-local-models.sh
#
# Override model choices without editing this file:
#   GENERAL_MODEL=llama3.1:8b-instruct-q4_K_M CODE_MODEL=qwen2.5-coder:14b ./scripts/setup-local-models.sh

set -euo pipefail

GENERAL_MODEL="${GENERAL_MODEL:-llama3.1:8b-instruct-q4_K_M}"
CODE_MODEL="${CODE_MODEL:-qwen2.5-coder:7b}"
OLLAMA_HOST_URL="${OLLAMA_HOST_URL:-http://127.0.0.1:11434}"
CONFIG_PATH="${CONFIG_PATH:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/models.config.json}"

log() { printf '\n[setup-local-models] %s\n' "$1"; }

if ! command -v ollama >/dev/null 2>&1; then
  log "Ollama not found, installing..."
  case "$(uname -s)" in
    Linux|Darwin)
      curl -fsSL https://ollama.com/install.sh | sh
      ;;
    *)
      echo "Unsupported OS for automatic install. Install Ollama manually from https://ollama.com/download" >&2
      exit 1
      ;;
  esac
else
  log "Ollama already installed: $(ollama --version)"
fi

if ! curl -fsS "${OLLAMA_HOST_URL}/api/version" >/dev/null 2>&1; then
  log "Starting ollama serve in the background..."
  nohup ollama serve >/tmp/ollama-serve.log 2>&1 &
  for _ in $(seq 1 30); do
    curl -fsS "${OLLAMA_HOST_URL}/api/version" >/dev/null 2>&1 && break
    sleep 1
  done
fi

log "Pulling general-prompting model: ${GENERAL_MODEL}"
ollama pull "${GENERAL_MODEL}"

log "Pulling coding-agent model: ${CODE_MODEL}"
ollama pull "${CODE_MODEL}"

log "Writing router config to ${CONFIG_PATH}"
cat > "${CONFIG_PATH}" <<EOF
{
  "endpoint": "${OLLAMA_HOST_URL}",
  "roles": {
    "general": {
      "model": "${GENERAL_MODEL}",
      "description": "General-purpose prompting for bank staff (Q&A, drafting, summarization)."
    },
    "code": {
      "model": "${CODE_MODEL}",
      "description": "Coding agent role: code generation, refactors, tool-directed edits."
    }
  }
}
EOF

log "Done. Verifying models respond..."
for model in "${GENERAL_MODEL}" "${CODE_MODEL}"; do
  echo "--- ${model} ---"
  curl -fsS "${OLLAMA_HOST_URL}/api/generate" \
    -d "{\"model\": \"${model}\", \"prompt\": \"Reply with OK.\", \"stream\": false}" \
    | sed -n 's/.*"response":"\([^"]*\)".*/\1/p'
done

log "Setup complete. Router config: ${CONFIG_PATH}"
