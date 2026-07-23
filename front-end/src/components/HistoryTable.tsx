import { History } from 'lucide-react';
import type { RunResult } from '../types';
import { SectionHeading } from './DemoSection';
import { formatTokens, formatUSD } from '../lib/format';

interface HistoryTableProps {
  runs: RunResult[];
}

export function HistoryTable({ runs }: HistoryTableProps) {
  const ordered = [...runs].reverse();

  return (
    <section id="history" className="mx-auto max-w-6xl px-6 pb-24">
      <SectionHeading
        eyebrow="Session Log"
        title="Every prompt this session"
        description="A running receipt — what each agent would have billed, side by side."
      />

      <div className="mt-8 overflow-hidden rounded-2xl border border-white/10">
        <div className="grid grid-cols-[1fr_repeat(4,auto)] gap-2 border-b border-white/10 bg-white/[0.04] px-4 py-2.5 text-[11px] font-medium uppercase tracking-wider text-gray-500 sm:gap-6">
          <span>Prompt</span>
          <span className="text-right">Cloud cost</span>
          <span className="text-right">Tandem cost</span>
          <span className="text-right">Cloud tok.</span>
          <span className="text-right">Saved</span>
        </div>

        {ordered.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-14 text-center text-gray-500">
            <History className="h-6 w-6" />
            <p className="text-sm">No runs yet this session.</p>
          </div>
        ) : (
          <div className="divide-y divide-white/5">
            {ordered.map((run) => {
              const saved = run.cloud.costUSD - run.hybrid.costUSD;
              return (
                <div
                  key={run.id}
                  className="grid grid-cols-[1fr_repeat(4,auto)] items-center gap-2 px-4 py-3 text-sm sm:gap-6"
                >
                  <span className="truncate text-gray-300" title={run.prompt}>
                    {run.prompt}
                  </span>
                  <span className="mono-nums text-right text-gray-400">{formatUSD(run.cloud.costUSD)}</span>
                  <span className="mono-nums text-right text-hybrid">{formatUSD(run.hybrid.costUSD)}</span>
                  <span className="mono-nums text-right text-gray-500">
                    {formatTokens(run.cloud.cloudTokens)} → {formatTokens(run.hybrid.cloudTokens)}
                  </span>
                  <span className="mono-nums text-right font-semibold text-hybrid">{formatUSD(saved)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {ordered.length > 0 && (
        <p className="mt-3 text-xs text-gray-600">
          Latency delta isn't shown here — see the comparison panel above for per-run timing.
        </p>
      )}
    </section>
  );
}
