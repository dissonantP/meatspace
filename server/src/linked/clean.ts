/**
 * Text of the other side's without what would redraw or reorder what's around it: control and format characters, but
 * for newlines, tabs and the joiner emoji are made with.
 */
export const clean = (value: unknown): unknown => {
  if (typeof value === "string") return value.replace(/(?![\n\r\t\u200D])[\p{Cc}\p{Cf}]/gu, "");
  if (Array.isArray(value)) return value.map(clean);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
};
