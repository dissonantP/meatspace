import { type ReactNode, useId } from "react";
import { Count } from "./Count";
import { Glyph } from "./Icon";
import type { IconName } from "./icons";
import "./segmented.css";

/** A segment shows its label, or with `icon` that glyph, the label then its name and tooltip. */
export type Segment<T extends string> =
  | { value: T; label: ReactNode; icon?: undefined; count?: number }
  | { value: T; label: string; icon: IconName; count?: number };

/**
 * A filled segmented control: one choice of a few, the selected segment filled. Native radios, so it is
 * one Tab stop and the arrow keys move the choice. A segment can carry a count pill. `small` is a row
 * tall, to sit in a strip such as the space's tabs.
 */
export function Segmented<T extends string>({
  label,
  segments,
  value,
  onChange,
  small,
}: {
  /** The group's accessible name. */
  label: string;
  segments: Segment<T>[];
  value: T;
  onChange: (value: T) => void;
  small?: boolean;
}) {
  const name = useId();
  return (
    <div className={small ? "ms-seg small" : "ms-seg"} role="radiogroup" aria-label={label}>
      {segments.map((s) => (
        <label key={s.value} title={s.icon && s.label}>
          <input
            type="radio"
            name={name}
            value={s.value}
            checked={s.value === value}
            onChange={() => onChange(s.value)}
            aria-label={s.icon && (s.count ? `${s.label} (${s.count})` : s.label)}
          />
          <span className="ms-seg-label">{s.icon ? <Glyph name={s.icon} /> : s.label}</span>
          {s.count !== undefined && <Count n={s.count} />}
        </label>
      ))}
    </div>
  );
}
