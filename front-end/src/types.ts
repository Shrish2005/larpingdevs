export type AgentKind = 'cloud' | 'hybrid';

export interface RunMetrics {
  agent: AgentKind;
  modelLabel: string;
  promptTokens: number;
  completionTokens: number;
  cloudTokens: number;
  localTokens: number;
  costUSD: number;
  latencyMs: number;
  tokensPerSec: number;
  cacheHitRate: number;
  energyWh: number;
  co2Grams: number;
  localSharePct: number;
  phase1Label: string;
  phase1Ms: number;
  phase2Label: string;
  phase2Ms: number;
  cacheHit: boolean;
}

export interface RunResult {
  id: string;
  prompt: string;
  timestamp: number;
  cloud: RunMetrics;
  hybrid: RunMetrics;
  cloudResponse: string;
  hybridResponse: string;
}

export interface SessionTotals {
  runs: number;
  tokensSaved: number;
  usdSaved: number;
  msSaved: number;
  co2SavedGrams: number;
  cloudTokensAvoided: number;
}
