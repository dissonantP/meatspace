import type { ReactNode } from "react";
import type { IconName } from "../ui/icons";
import { Markdown } from "../ui/Markdown";
import { ExpandRow } from "./ExpandRow";

/**
 * A text as one row: its name in bold and, while closed, the text's first line (unless that only
 * repeats the name), opening to the whole text as Markdown.
 */
export function TextRow({
  icon,
  name,
  text,
  className,
  defaultOpen,
  actions,
  after,
}: {
  icon: IconName;
  name: string;
  text: string;
  className?: string;
  defaultOpen?: boolean;
  actions?: ReactNode;
  /** Under the text, once open. */
  after?: ReactNode;
}) {
  // Without Markdown's marks, as texts often open with a bold heading.
  const plain = (line: string) => line.replace(/[*_#`]/g, "").trim();
  const line = plain(text.trim().split("\n")[0] ?? "");
  const first = line === plain(name) ? "" : line;
  return (
    <ExpandRow
      className={className}
      defaultOpen={defaultOpen}
      actions={actions}
      icon={icon}
      title={first}
      label={(open) => (
        <>
          <b className="ms-xrow-name">{name}</b>
          {!open && first && ` ${first}`}
        </>
      )}
      body={
        text.trim() ? (
          <>
            <Markdown text={text} />
            {after}
          </>
        ) : undefined
      }
    />
  );
}
