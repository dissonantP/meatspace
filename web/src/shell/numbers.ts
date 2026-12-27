/** A percentage rounded to a whole number. */
export const percent = (n: number) => `${Math.round(n)}%`;

/** Whether a usage limit is used enough to stand out (80% and up). */
export const isHigh = (limit: { percent: number }) => limit.percent >= 80;

/** Tokens as a short count, e.g. 1.2k, 160k or 1M. */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${n >= 10_000 ? Math.round(n / 1000) : +(n / 1000).toFixed(1)}k`;
  return String(n);
}
