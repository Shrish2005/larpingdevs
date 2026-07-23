export function formatUSD(value: number): string {
  if (value === 0) return '$0.00';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(3)}`;
}

export function formatTokens(value: number): string {
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return Math.round(value).toString();
}

export function formatMs(value: number): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)}s`;
  return `${sign}${Math.round(abs)}ms`;
}

export function formatPct(value: number): string {
  return `${Math.round(value)}%`;
}

export function formatGrams(value: number): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)}kg`;
  return `${sign}${abs.toFixed(1)}g`;
}

export function formatDelta(a: number, b: number): string {
  if (a <= 0) return '—';
  const pct = ((a - b) / a) * 100;
  return `${pct >= 0 ? '-' : '+'}${Math.abs(pct).toFixed(0)}%`;
}

export function multiplier(a: number, b: number): string {
  if (b <= 0) return '∞×';
  return `${(a / b).toFixed(1)}×`;
}
