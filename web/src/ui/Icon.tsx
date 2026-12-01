import type { ComponentProps } from "react";
import { ICONS, type IconName } from "./icons";

/** The bare glyph, `--icon` square; for places that are already a slot, like an icon button. */
export function Glyph({ name }: { name: IconName }) {
  const Svg = ICONS[name];
  return <Svg className="i" aria-hidden="true" />;
}

/** An icon in its `--row-h` square slot. With `label`, it is an image with that name and tooltip. */
export function Icon({ name, label }: { name: IconName; label?: string }) {
  return (
    <span className="ms-icon" {...(label && { role: "img", title: label, "aria-label": label })}>
      <Glyph name={name} />
    </span>
  );
}

type IconButtonProps = Omit<ComponentProps<"button">, "title" | "aria-label"> & {
  name: IconName;
  /** Its tooltip and its accessible name. */
  label: string;
  /** Show the label at once on hover and focus, below the button, instead of the browser's delayed `title`. */
  tip?: boolean;
};

/** A `--row-h` square button showing only an icon. `className` adds a variant: primary, danger or ghost. */
export function IconButton({ name, label, tip, className, type = "button", children, ...rest }: IconButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      className={className ? `icon ${className}` : "icon"}
      aria-label={label}
      {...(tip ? { "data-tip": label } : { title: label })}
    >
      <Glyph name={name} />
      {children}
    </button>
  );
}
