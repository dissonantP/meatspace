import type { ReactNode } from "react";

type Props = {
  label: string;
  ticked: number;
  of: number;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  className?: string;
  /** Text beside the box, which ticks it too. */
  children?: ReactNode;
};

/** The checkbox over a group: ticks or unticks all of it, and shows when only some are. */
export function TickAll({ label, ticked, of, disabled, onChange, className, children }: Props) {
  return (
    <label className={className}>
      <input
        type="checkbox"
        aria-label={label}
        checked={of > 0 && ticked === of}
        ref={(box) => {
          if (box) box.indeterminate = ticked > 0 && ticked < of;
        }}
        disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      {children}
    </label>
  );
}
