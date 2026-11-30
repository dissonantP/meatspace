import { Glyph } from "./Icon";
import type { IconName } from "./icons";

/** How a status reads: good (ready, connected), bad (an error, not logged in), off (not found) or unknown (not checked yet). */
export type StatusTone = "ok" | "bad" | "off" | "unknown";

const GLYPHS: Record<StatusTone, IconName> = { ok: "check", bad: "alert", off: "xcircle", unknown: "pending" };

/** A status in a row's leading slot, in its tone's color, named by `label` (its tooltip). */
export function StatusMark({ tone, label }: { tone: StatusTone; label: string }) {
  return (
    <span className={`ms-icon ms-status-mark ${tone}`} role="img" title={label} aria-label={label}>
      <Glyph name={GLYPHS[tone]} />
    </span>
  );
}
