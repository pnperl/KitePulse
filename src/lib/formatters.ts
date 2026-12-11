export function formatCompactIndian(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e7) return `${sign}${(abs / 1e7).toFixed(2)}Cr`;
  if (abs >= 1e5) return `${sign}${(abs / 1e5).toFixed(1)}L`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${Math.round(abs)}`;
}

export function formatSignedCompact(value: number): string {
  if (value === 0) return '0';
  return value > 0 ? `+${formatCompactIndian(value)}` : formatCompactIndian(value);
}

export function formatPrice(value: number): string {
  return value.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}
