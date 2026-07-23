import { Cloud, Cpu, DollarSign, Timer, Zap, Leaf } from 'lucide-react';
import type { RunMetrics } from '../types';
import { useStreamingText } from '../hooks/useStreamingText';
import { useCountUp } from '../hooks/useCountUp';
import { formatGrams, formatMs, formatTokens, formatUSD } from '../lib/format';

interface AgentCardProps {
  title: string;
  metrics: RunMetrics;
  response: string;
  runId: string;
}

const ACCENTS = {
  cloud: {
    ring: 'ring-cloud/20',
    border: 'border-cloud/25',
    text: 'text-cloud',
    bg: 'bg-cloud/10',
    dot: 'bg-cloud',
    icon: Cloud,
  },
  hybrid: {
    ring: 'ring-hybrid/20',
    border: 'border-hybrid/25',
    text: 'text-hybrid',
    bg: 'bg-hybrid/10',
    dot: 'bg-hybrid',
    icon: Cpu,
  },
} as const;

export function AgentCard({ title, metrics, response, runId }: AgentCardProps) {
  const accent = ACCENTS[metrics.agent];
  const Icon = accent.icon;

  const { displayed, phaseDone, streaming } = useStreamingText({
    text: response,
    startDelayMs: metrics.phase1Ms,
    durationMs: metrics.phase2Ms,
    runId,
  });

  const phaseLabel = streaming || phaseDone ? metrics.phase2Label : metrics.phase1Label;
  const cost = useCountUp(metrics.costUSD, 700, runId);
  const cloudTokens = useCountUp(metrics.cloudTokens, 700, runId);
  const latency = useCountUp(phaseDone ? metrics.latencyMs : 0, phaseDone ? 400 : 0, phaseDone ? runId : undefined);
  const co2 = useCountUp(metrics.co2Grams, 700, runId);

  return (
    <div className={`flex flex-col overflow-hidden rounded-2xl border bg-white/[0.03] ring-1 ${accent.border} ${accent.ring}`}>
      <div className="flex items-center justify-between gap-3 border-b border-white/5 px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <span className={`flex h-7 w-7 items-center justify-center rounded-lg ${accent.bg}`}>
            <Icon className={`h-4 w-4 ${accent.text}`} strokeWidth={2.25} />
          </span>
          <div>
            <div className="text-sm font-semibold text-white">{title}</div>
            <div className="text-[11px] text-gray-500">{metrics.modelLabel}</div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/30 px-2.5 py-1 text-[11px] font-medium text-gray-300">
          {!phaseDone && (
            <span className={`h-1.5 w-1.5 animate-pulse rounded-full ${accent.dot}`} />
          )}
          {phaseDone ? 'Done' : phaseLabel}
        </div>
      </div>

      <div className="relative min-h-[220px] flex-1 whitespace-pre-wrap px-5 py-4 font-mono text-[12.5px] leading-relaxed text-gray-300">
        {displayed}
        {!phaseDone && streaming && (
          <span className={`ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-blink ${accent.bg}`} />
        )}
        {!streaming && !phaseDone && (
          <span className="text-gray-600">{'· '.repeat(3)}</span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-px border-t border-white/5 bg-white/5 sm:grid-cols-4">
        <Metric icon={Zap} label="Cloud Tokens" value={formatTokens(cloudTokens)} accent={accent.text} />
        <Metric icon={DollarSign} label="Cost" value={formatUSD(cost)} accent={accent.text} />
        <Metric icon={Timer} label="Latency" value={phaseDone ? formatMs(latency) : '—'} accent={accent.text} />
        <Metric icon={Leaf} label="CO₂e" value={formatGrams(co2)} accent={accent.text} />
      </div>
    </div>
  );
}

function Metric({
  icon: Icon,
  label,
  value,
  accent,
}: {
  icon: typeof Zap;
  label: string;
  value: string;
  accent: string;
}) {
  return (
    <div className="flex flex-col gap-1 bg-[#0a0b10] px-4 py-3">
      <div className="flex items-center gap-1.5 text-[10.5px] uppercase tracking-wider text-gray-500">
        <Icon className="h-3 w-3" />
        {label}
      </div>
      <div className={`mono-nums text-[15px] font-semibold text-white`}>
        <span className={accent}>{value}</span>
      </div>
    </div>
  );
}
