import { type ReactNode, useRef } from "react";

type Props<T> = {
  label: string;
  /** Everything the box covers, and what of it is picked. */
  all: readonly T[];
  picked: readonly T[];
  /** Shows ticked though not all of it is picked: what's picked is enough. */
  whole?: boolean;
  disabled?: boolean;
  onChange: (picked: T[]) => void;
  className?: string | undefined;
  /** The id of the text that says more about the box. */
  describedBy?: string | undefined;
  /** Text beside the box, which ticks it too. */
  children?: ReactNode;
};

/**
 * The checkbox over a group, part-ticked when only some are picked. Clicks go round all, none, and
 * back to the part that was picked, so none of it is lost.
 */
export function TickAll<T>({
  label,
  all,
  picked,
  whole,
  disabled,
  onChange,
  className,
  describedBy,
  children,
}: Props<T>) {
  const part = useRef<readonly T[]>([]);
  const ticked = whole || (all.length > 0 && picked.length === all.length);
  const click = () => {
    if (!picked.length) {
      const back = part.current.filter((p) => all.includes(p));
      return onChange(back.length ? back : [...all]);
    }
    if (picked.length < all.length) part.current = picked;
    onChange(ticked ? [] : [...all]);
  };
  return (
    <label className={className}>
      <input
        type="checkbox"
        aria-label={label}
        aria-describedby={describedBy}
        checked={ticked}
        ref={(box) => {
          if (box) box.indeterminate = !ticked && picked.length > 0;
        }}
        disabled={disabled}
        onChange={click}
      />
      {children}
    </label>
  );
}
