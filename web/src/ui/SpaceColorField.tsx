import { SPACE_COLORS, type SpaceColor } from "@meatspace/shared";
import { type CSSProperties, useId, useRef } from "react";
import { ColorPicker } from "./ColorPicker";
import "./space-color.css";

/** The custom property a colored element sets, `--sc`: a picked `#rrggbb` as it is, a named color as the scheme's. */
export const spaceColorStyle = (color?: SpaceColor) =>
  color ? ({ "--sc": color.startsWith("#") ? color : `var(--sc-${color})` } as CSSProperties) : undefined;

const NAMES: Record<string, string> = {
  red: "Red",
  amber: "Amber",
  green: "Green",
  cyan: "Cyan",
  blue: "Blue",
  violet: "Violet",
  pink: "Pink",
  slate: "Slate",
};

/** The scheme's color for a name as `#rrggbb` (the picker works in hex), black if the scheme gives no hex. */
function hexOf(probe: HTMLElement | null, color?: SpaceColor) {
  if (!color) return "#000000";
  if (color.startsWith("#")) return color;
  const v = probe && getComputedStyle(probe).getPropertyValue(`--sc-${color}`).trim();
  return v && /^#[0-9a-f]{6}$/i.test(v) ? v : "#000000";
}

/**
 * A space's color: a color picker shown at once, with the scheme's named colors as swatches below it and
 * None (no color of its own) first among them.
 */
export function SpaceColorField({
  value,
  onChange,
}: {
  value?: SpaceColor;
  onChange: (color: SpaceColor | undefined) => void;
}) {
  const probe = useRef<HTMLFieldSetElement>(null);
  const group = useId();
  const options: [SpaceColor | undefined, string][] = [
    [undefined, "None"],
    ...SPACE_COLORS.map((c): [SpaceColor, string] => [c, NAMES[c] ?? c]),
  ];
  return (
    <fieldset ref={probe} className="ms-field ms-space-colors">
      <legend>Color</legend>
      <ColorPicker value={hexOf(probe.current, value)} onChange={onChange} />
      <div className="ms-space-color-opts" role="radiogroup" aria-label="Default colors">
        {options.map(([c, label]) => (
          <label key={c ?? "none"} className="ms-space-color-opt" title={label} style={spaceColorStyle(c)}>
            <input type="radio" name={group} aria-label={label} checked={c === value} onChange={() => onChange(c)} />
            <span className={c ? "ms-space-swatch" : "ms-space-swatch none"} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}
