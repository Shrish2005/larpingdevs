import { useCountUp } from '../hooks/useCountUp';

interface StatTileProps {
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  value: number;
  format: (n: number) => string;
  accent?: 'cloud' | 'hybrid' | 'neutral';
  sublabel?: string;
}

const ACCENT_TEXT: Record<string, string> = {
  cloud: 'text-cloud',
  hybrid: 'text-hybrid',
  neutral: 'text-white',
};

export function StatTile({ icon: Icon, label, value, format, accent = 'hybrid', sublabel }: StatTileProps) {
  const animated = useCountUp(value, 800);

  return (
    <div className="flex flex-col gap-2.5 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
      <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-gray-500">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </div>
      <div className={`mono-nums text-2xl font-bold ${ACCENT_TEXT[accent]}`}>{format(animated)}</div>
      {sublabel && <div className="text-[11px] text-gray-500">{sublabel}</div>}
    </div>
  );
}
