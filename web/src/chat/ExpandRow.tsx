import { type ReactElement, type ReactNode, useState } from "react";
import { Icon } from "../ui/Icon";
import type { IconName } from "../ui/icons";
import { Row } from "../ui/Row";
import "./expand-row.css";

type ExpandRowProps = {
  /** An icon by name, or a mark of its own (e.g. a space's state). */
  icon: IconName | ReactElement;
  /** The row's one line, truncated; a function gets whether the row is open. */
  label: ReactNode | ((open: boolean) => ReactNode);
  /** The full line, as the tooltip. */
  title?: string;
  /** Marks after the label, e.g. "failed". */
  actions?: ReactNode;
  /** What opens under the row; without it, the row opens nothing and its chevron slot stays empty. */
  body?: ReactNode;
  className?: string;
  /** Open until closed by hand. */
  defaultOpen?: boolean;
};

/** A chat row that a chevron opens, e.g. a tool call or the agent's thinking. Its body shows under the label. */
export function ExpandRow({ icon, label, title, actions, body, className, defaultOpen = false }: ExpandRowProps) {
  // What you did to it, if anything: `defaultOpen` can change once who sent a message is known.
  const [toggled, setOpen] = useState<boolean>();
  const open = toggled ?? defaultOpen;
  return (
    <div className={className ? `ms-xrow ${className}` : "ms-xrow"}>
      <Row
        icons={
          <>
            <span className="ms-xrow-chev">{body && <Icon name={open ? "down" : "right"} />}</span>
            {typeof icon === "string" ? <Icon name={icon} /> : icon}
          </>
        }
        title={title}
        onOpen={body ? () => setOpen(!open) : undefined}
        expanded={body ? open : undefined}
        actions={actions}
      >
        {typeof label === "function" ? label(open) : label}
      </Row>
      {open && <div className="ms-xrow-out">{body}</div>}
    </div>
  );
}
