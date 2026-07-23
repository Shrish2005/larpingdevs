import type { RunResult, SessionTotals } from '../types';

export function computeTotals(runs: RunResult[]): SessionTotals {
  return runs.reduce<SessionTotals>(
    (acc, run) => ({
      runs: acc.runs + 1,
      tokensSaved:
        acc.tokensSaved +
        (run.cloud.cloudTokens + run.cloud.localTokens - (run.hybrid.cloudTokens + run.hybrid.localTokens)),
      usdSaved: acc.usdSaved + (run.cloud.costUSD - run.hybrid.costUSD),
      msSaved: acc.msSaved + (run.cloud.latencyMs - run.hybrid.latencyMs),
      co2SavedGrams: acc.co2SavedGrams + (run.cloud.co2Grams - run.hybrid.co2Grams),
      cloudTokensAvoided: acc.cloudTokensAvoided + (run.cloud.cloudTokens - run.hybrid.cloudTokens),
    }),
    { runs: 0, tokensSaved: 0, usdSaved: 0, msSaved: 0, co2SavedGrams: 0, cloudTokensAvoided: 0 },
  );
}

export function averageCacheHitRate(runs: RunResult[]): number {
  if (runs.length === 0) return 0;
  const sum = runs.reduce((acc, r) => acc + r.hybrid.cacheHitRate, 0);
  return (sum / runs.length) * 100;
}

export function averageLocalShare(runs: RunResult[]): number {
  if (runs.length === 0) return 0;
  const sum = runs.reduce((acc, r) => acc + r.hybrid.localSharePct, 0);
  return sum / runs.length;
}
