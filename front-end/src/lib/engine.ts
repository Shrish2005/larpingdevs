import type { RunMetrics, RunResult } from '../types';
import { getResponseForPrompt } from '../data/responseBank';

// Illustrative pricing/perf constants for a frontier cloud model vs a local
// Ollama-class model. Tuned to be plausible, not pulled from a live price sheet.
const CLOUD_INPUT_USD_PER_1K = 0.003;
const CLOUD_OUTPUT_USD_PER_1K = 0.015;
const CLOUD_TOKENS_PER_SEC = 42;
const CLOUD_ROUNDTRIP_MS = 550;

const LOCAL_TOKENS_PER_SEC = 90;
const LOCAL_WARMUP_MS = 80;

const CLOUD_ENERGY_WH_PER_1K_TOKENS = 0.55;
const LOCAL_ENERGY_WH_PER_1K_TOKENS = 0.12;
const GRID_CO2_G_PER_WH = 0.42;

const PLAN_OUTPUT_TOKENS_MIN = 40;
const PLAN_OUTPUT_TOKENS_MAX = 90;

function estimateTokens(text: string): number {
  return Math.max(1, Math.round(text.trim().length / 4));
}

function jitter(base: number, spread: number): number {
  return base + (Math.random() * 2 - 1) * spread;
}

function normalizeKey(prompt: string): string {
  return prompt.trim().toLowerCase().split(/\s+/).slice(0, 3).join(' ');
}

// Tracks which "plan shapes" have already been produced this session, so
// repeat-ish prompts can hit the hybrid plan cache the way a real deployment
// would.
const planCache = new Set<string>();

export function buildCloudRun(promptTokens: number, completionTokens: number): RunMetrics {
  const cost =
    (promptTokens / 1000) * CLOUD_INPUT_USD_PER_1K +
    (completionTokens / 1000) * CLOUD_OUTPUT_USD_PER_1K;
  const tokensPerSec = jitter(CLOUD_TOKENS_PER_SEC, 4);
  const connectMs = jitter(CLOUD_ROUNDTRIP_MS, 60);
  const streamMs = (completionTokens / tokensPerSec) * 1000;
  const latencyMs = connectMs + streamMs;
  const totalTokens = promptTokens + completionTokens;
  const energyWh = (totalTokens / 1000) * CLOUD_ENERGY_WH_PER_1K_TOKENS;

  return {
    agent: 'cloud',
    modelLabel: 'Frontier Cloud Model',
    promptTokens,
    completionTokens,
    cloudTokens: totalTokens,
    localTokens: 0,
    costUSD: cost,
    latencyMs,
    tokensPerSec,
    cacheHitRate: 0.03,
    energyWh,
    co2Grams: energyWh * GRID_CO2_G_PER_WH,
    localSharePct: 0,
    phase1Label: 'Connecting to cloud',
    phase1Ms: connectMs,
    phase2Label: 'Streaming from cloud',
    phase2Ms: streamMs,
    cacheHit: false,
  };
}

export function buildHybridRun(
  promptTokens: number,
  completionTokens: number,
  prompt: string,
): RunMetrics {
  const key = normalizeKey(prompt);
  const cacheHit = planCache.has(key);
  planCache.add(key);

  const planOutputTokens = Math.round(
    jitter((PLAN_OUTPUT_TOKENS_MIN + PLAN_OUTPUT_TOKENS_MAX) / 2, 20),
  );

  const cloudTokens = cacheHit ? 0 : promptTokens + planOutputTokens;
  const planLatencyMs = cacheHit
    ? jitter(15, 6)
    : jitter(CLOUD_ROUNDTRIP_MS, 60) + (planOutputTokens / CLOUD_TOKENS_PER_SEC) * 1000;

  const localTokensPerSec = jitter(LOCAL_TOKENS_PER_SEC, 3);
  const localLatencyMs = jitter(LOCAL_WARMUP_MS, 20) + (completionTokens / localTokensPerSec) * 1000;

  const cost = cacheHit
    ? 0
    : (promptTokens / 1000) * CLOUD_INPUT_USD_PER_1K +
      (planOutputTokens / 1000) * CLOUD_OUTPUT_USD_PER_1K;

  const energyWh =
    (cloudTokens / 1000) * CLOUD_ENERGY_WH_PER_1K_TOKENS +
    (completionTokens / 1000) * LOCAL_ENERGY_WH_PER_1K_TOKENS;

  const latencyMs = planLatencyMs + localLatencyMs;
  const blendedTokensPerSec = completionTokens / (latencyMs / 1000);

  return {
    agent: 'hybrid',
    modelLabel: cacheHit ? 'Cached Plan → Local Model' : 'Cloud Planner → Local Model',
    promptTokens,
    completionTokens,
    cloudTokens,
    localTokens: completionTokens,
    costUSD: cost,
    latencyMs,
    tokensPerSec: blendedTokensPerSec,
    cacheHitRate: cacheHit ? jitter(0.92, 0.05) : jitter(0.18, 0.08),
    energyWh,
    co2Grams: energyWh * GRID_CO2_G_PER_WH,
    localSharePct: (completionTokens / (completionTokens + planOutputTokens)) * 100,
    phase1Label: cacheHit ? 'Plan cache hit' : 'Planning with cloud model',
    phase1Ms: planLatencyMs,
    phase2Label: 'Executing locally',
    phase2Ms: localLatencyMs,
    cacheHit,
  };
}

export function generateRun(prompt: string): RunResult {
  const responseText = getResponseForPrompt(prompt);
  const promptTokens = estimateTokens(prompt);
  const completionTokens = estimateTokens(responseText);

  const cloud = buildCloudRun(promptTokens, completionTokens);
  const hybrid = buildHybridRun(promptTokens, completionTokens, prompt);

  return {
    id: `${Date.now()}-${Math.round(Math.random() * 1e6)}`,
    prompt,
    timestamp: Date.now(),
    cloud,
    hybrid,
    cloudResponse: responseText,
    hybridResponse: responseText,
  };
}
