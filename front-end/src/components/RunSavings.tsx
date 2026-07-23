import { motion } from 'framer-motion';
import type { RunMetrics } from '../types';
import { formatDelta, formatTokens, formatUSD, multiplier } from '../lib/format';

interface RunSavingsProps {
  cloud: RunMetrics;
  hybrid: RunMetrics;
  runId: string;
}

export function RunSavings({ cloud, hybrid, runId }: RunSavingsProps) {
  const usdSaved = cloud.costUSD - hybrid.costUSD;
  const cloudTokensSaved = cloud.cloudTokens - hybrid.cloudTokens;
  const pctCheaper = formatDelta(cloud.costUSD, hybrid.costUSD);
  const mult = multiplier(cloud.costUSD, Math.max(hybrid.costUSD, 0.00001));

  return (
    <motion.div
      key={runId}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4 }}
      className="flex flex-col items-center gap-3 rounded-2xl border border-white/10 bg-gradient-to-r from-cloud/[0.06] to-hybrid/[0.06] px-5 py-4 text-center sm:flex-row sm:justify-between sm:text-left"
    >
      <div className="text-sm text-gray-300">
        This run saved <span className="font-semibold text-hybrid">{formatUSD(usdSaved)}</span>{' '}
        and <span className="font-semibold text-hybrid">{formatTokens(cloudTokensSaved)}</span> cloud
        tokens by keeping generation local.
      </div>
      <div className="flex items-center gap-2">
        <Badge label={`${pctCheaper} cheaper`} />
        <Badge label={`${mult} cost ratio`} />
        {hybrid.cacheHit && <Badge label="plan cache hit" />}
      </div>
    </motion.div>
  );
}

function Badge({ label }: { label: string }) {
  return (
    <span className="whitespace-nowrap rounded-full border border-hybrid/30 bg-hybrid/10 px-3 py-1 text-xs font-semibold text-hybrid">
      {label}
    </span>
  );
}
