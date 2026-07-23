import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { RunResult } from '../types';

interface SavingsChartProps {
  runs: RunResult[];
}

const TEXT_MUTED = '#898781';
const GRID = '#2c2c2a';

export function SavingsChart({ runs }: SavingsChartProps) {
  let cumulative = 0;
  const data = runs.map((r, i) => {
    cumulative += r.cloud.costUSD - r.hybrid.costUSD;
    return { name: `#${i + 1}`, saved: Number(cumulative.toFixed(4)) };
  });

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
      <div className="mb-1 text-sm font-semibold text-white">Cumulative savings this session</div>
      <div className="mb-4 text-xs text-gray-500">Running total of dollars kept out of cloud billing</div>
      <ResponsiveContainer width="100%" height={220}>
        <AreaChart data={data} margin={{ top: 4, right: 4, left: -12, bottom: 0 }}>
          <defs>
            <linearGradient id="savingsFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-hybrid)" stopOpacity={0.28} />
              <stop offset="100%" stopColor="var(--color-hybrid)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke={GRID} />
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
            contentStyle={{ background: '#111218', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, fontSize: 12 }}
            labelStyle={{ color: '#e5e7eb' }}
            formatter={(value) => [`$${Number(value).toFixed(4)}`, 'Saved']}
          />
          <Area
            type="monotone"
            dataKey="saved"
            stroke="var(--color-hybrid)"
            strokeWidth={2}
            fill="url(#savingsFill)"
            dot={{ r: 4, fill: 'var(--color-hybrid)', strokeWidth: 2, stroke: '#0b0c12' }}
            activeDot={{ r: 5, strokeWidth: 2, stroke: '#0b0c12' }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
