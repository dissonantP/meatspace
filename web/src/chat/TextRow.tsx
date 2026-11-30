import type { IconName } from "../ui/icons";
import { Markdown } from "../ui/Markdown";
import { ExpandRow } from "./ExpandRow";

/**
 * A text as one row: its name in bold and, while closed, the text's first line, opening to the
 * whole text as Markdown.
 */
export function TextRow({
  icon,
  name,
  text,
  className,
}: {
  icon: IconName;
  name: string;
  text: string;
  className?: string;
}) {
  // Without Markdown's marks, as texts often open with a bold heading.
  const first = (text.trim().split("\n")[0] ?? "").replace(/[*_#`]/g, "").trim();
  return (
    <ExpandRow
      className={className}
      icon={icon}
      title={first}
      label={(open) => (
        <>
          <b className="ms-xrow-name">{name}</b>
          {!open && first && ` ${first}`}
        </>
      )}
      body={text.trim() ? <Markdown text={text} /> : undefined}
    />
  );
}
