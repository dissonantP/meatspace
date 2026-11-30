import { Glyph } from "./Icon";
import type { IconName } from "./icons";

/**
 * A mark in a row's leading slot, in the accent (e.g. the default role's star, the active style's
 * tick), or an empty slot so the names of rows without it line up.
 */
export function RowMark({ on, glyph, label }: { on: boolean; glyph: IconName; label: string }) {
  return on ? (
    <span className={`ms-icon ms-row-mark ${glyph}`} role="img" title={label} aria-label={label}>
      <Glyph name={glyph} />
    </span>
  ) : (
    <span className="ms-icon" />
  );
}
