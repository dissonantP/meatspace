import type { Colors, Scheme } from "../appearance/schemes";
import { IconButton } from "../ui/Icon";

/** A scheme's swatch: its background, panel, text and accent, then its four state colors. */
function Swatch({ colors }: { colors: Colors }) {
  return (
    <span className="ms-swatch" aria-hidden="true">
      <span className="ms-swatch-bar">
        {(["bg", "panel", "fg", "accent"] as const).map((t) => (
          <i key={t} style={{ background: colors[t] }} />
        ))}
      </span>
      <span className="ms-swatch-dots">
        {(["st-working", "st-idle", "st-blocked", "st-new"] as const).map((t) => (
          <b key={t} style={{ background: colors[t] }} />
        ))}
      </span>
    </span>
  );
}

/** One scheme as a radio-style card: its name and swatch, and for a custom scheme an edit button. */
export function SchemeCard({
  scheme,
  checked,
  onPick,
  onEdit,
}: {
  scheme: Scheme;
  checked: boolean;
  onPick: () => void;
  onEdit?: () => void;
}) {
  return (
    <div className="ms-scheme">
      <label>
        <input type="radio" name="ms-scheme" checked={checked} onChange={onPick} />
        <span className="ms-scheme-name">{scheme.name}</span>
        <Swatch colors={scheme.colors} />
      </label>
      {onEdit && <IconButton name="pencil" label={`Edit ${scheme.name}`} className="ghost" onClick={onEdit} />}
    </div>
  );
}
