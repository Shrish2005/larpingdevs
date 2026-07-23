import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { RunResult } from '../types';

interface CostPerRunChartProps {
  runs: RunResult[];
}

const TEXT_MUTED = '#898781';
const GRID = '#2c2c2a';

export function CostPerRunChart({ runs }: CostPerRunChartProps) {
  const data = runs.map((r, i) => ({
    name: `#${i + 1}`,
    Cloud: Number(r.cloud.costUSD.toFixed(4)),
    Tandem: Number(r.hybrid.costUSD.toFixed(4)),
  }));

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
      <div className="mb-1 text-sm font-semibold text-white">Cost per run</div>
      <div className="mb-4 text-xs text-gray-500">Cloud-only spend vs. Tandem hybrid spend, per prompt</div>
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={data} barGap={2} margin={{ top: 4, right: 4, left: -12, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="0" />
          <XAxis dataKey="name" stroke={TEXT_MUTED} tick={{ fill: TEXT_MUTED, fontSize: 11 }} axisLine={{ stroke: GRID }} tickLine={false} />
          <YAxis
            stroke={TEXT_MUTED}
            tick={{ fill: TEXT_MUTED, fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v: number) => `$${v}`}
            width={44}
          />
          <Tooltip
            cursor={{ fill: 'rgba(255,255,255,0.04)' }}
            contentStyle={{ background: '#111218', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, fontSize: 12 }}
            labelStyle={{ color: '#e5e7eb' }}
            formatter={(value) => `$${Number(value).toFixed(4)}`}
          />
          <Legend wrapperStyle={{ fontSize: 12, color: '#9ca3af' }} iconType="circle" iconSize={8} />
          <Bar dataKey="Cloud" fill="var(--color-cloud)" radius={[4, 4, 0, 0]} maxBarSize={22} />
          <Bar dataKey="Tandem" fill="var(--color-hybrid)" radius={[4, 4, 0, 0]} maxBarSize={22} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
