import type { IconName } from "../ui/icons";
import { Markdown } from "../ui/Markdown";
import { ExpandRow } from "./ExpandRow";

// Without Markdown's marks, as texts often open with a bold heading.
const plain = (line: string) => line.replace(/[*_#`]/g, "").trim();
export const firstLine = (text: string) => plain(text.trim().split("\n")[0] ?? "");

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
  foreign,
}: {
  icon: IconName;
  name: string;
  text: string;
  className?: string;
  defaultOpen?: boolean;
  /** The text is from another Meatspace: its links aren't resolved here. */
  foreign?: boolean;
}) {
  const line = firstLine(text);
  const first = line === plain(name) ? "" : line;
  return (
    <ExpandRow
      className={className}
      defaultOpen={defaultOpen}
      icon={icon}
      title={first}
      label={(open) => (
        <>
          <b className="ms-xrow-name">{name}</b>
          {!open && first && ` ${first}`}
        </>
      )}
      body={text.trim() ? <Markdown text={text} foreign={foreign ?? false} /> : undefined}
    />
  );
}
