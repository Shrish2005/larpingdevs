import { BarChart3, Clock, Coins, Database, Leaf, Zap } from 'lucide-react';
import type { RunResult } from '../types';
import { computeTotals, averageCacheHitRate, averageLocalShare } from '../lib/aggregate';
import { StatTile } from './StatTile';
import { CostPerRunChart } from './CostPerRunChart';
import { SavingsChart } from './SavingsChart';
import { SectionHeading } from './DemoSection';
import { formatGrams, formatMs, formatPct, formatTokens, formatUSD } from '../lib/format';

interface DashboardProps {
  runs: RunResult[];
}

export function Dashboard({ runs }: DashboardProps) {
  const totals = computeTotals(runs);
  const cacheRate = averageCacheHitRate(runs);
  const localShare = averageLocalShare(runs);
  const hasRuns = runs.length > 0;

  return (
    <section id="metrics" className="mx-auto max-w-6xl px-6 py-16">
      <SectionHeading
        eyebrow="Session Metrics"
        title="What Tandem is actually saving"
        description="Aggregated across every prompt you've run this session, versus sending the same work straight to the cloud."
      />

      <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        <StatTile icon={Coins} label="$ Saved" value={totals.usdSaved} format={formatUSD} accent="hybrid" />
        <StatTile icon={Zap} label="Cloud Tokens Avoided" value={totals.cloudTokensAvoided} format={formatTokens} accent="hybrid" />
        <StatTile icon={Clock} label="Time Saved" value={totals.msSaved} format={formatMs} accent={totals.msSaved >= 0 ? 'hybrid' : 'neutral'} />
        <StatTile icon={Leaf} label="CO₂e Saved" value={totals.co2SavedGrams} format={formatGrams} accent={totals.co2SavedGrams >= 0 ? 'hybrid' : 'neutral'} />
        <StatTile icon={Database} label="Plan Cache Hit Rate" value={cacheRate} format={formatPct} accent="cloud" />
        <StatTile icon={BarChart3} label="Generated Locally" value={localShare} format={formatPct} accent="cloud" />
      </div>

      {hasRuns ? (
        <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-2">
          <CostPerRunChart runs={runs} />
          <SavingsChart runs={runs} />
        </div>
      ) : (
        <div className="mt-6 rounded-2xl border border-dashed border-white/10 py-14 text-center text-sm text-gray-500">
          Charts fill in once you run a few prompts.
        </div>
      )}
    </section>
  );
}
