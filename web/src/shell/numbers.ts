/** A percentage rounded to a whole number. */
export const percent = (n: number) => `${Math.round(n)}%`;

/** Whether a usage limit is used enough to stand out (80% and up). */
export const isHigh = (limit: { percent: number }) => limit.percent >= 80;

const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** Bytes in the largest unit that keeps the number at 1 or more, e.g. 3.1 GB or 412 MB. */
export function formatBytes(bytes: number): string {
  let n = bytes;
  let unit = 0;
  while (n >= 1024 && unit < UNITS.length - 1) {
    n /= 1024;
    unit++;
  }
  return `${n < 10 && unit > 0 ? n.toFixed(1) : Math.round(n)} ${UNITS[unit]}`;
}

/** Tokens as a short count, e.g. 1.2k, 160k or 1M. */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${n >= 10_000 ? Math.round(n / 1000) : +(n / 1000).toFixed(1)}k`;
  return String(n);
}
