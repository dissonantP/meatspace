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
