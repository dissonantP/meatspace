import type { ReplyFormat } from "@meatspace/shared";
import { useReplies } from "../replies/store";
import { Segmented } from "../ui/Segmented";
import { ErrorState } from "../ui/StatePatterns";
import { Panel } from "./Panel";

const FORMATS: { value: ReplyFormat; label: string }[] = [
  { value: "text", label: "Plain text" },
  { value: "markdown", label: "Markdown" },
  { value: "html", label: "HTML" },
  { value: "openui", label: "OpenUI" },
];

/** The format agents are asked to write their chat replies in; the theme is in the bottom bar. */
export function RepliesPanel() {
  const { replies, save, error } = useReplies();
  if (!replies) return null;
  return (
    <Panel title="Reply format">
      <Segmented
        label="Reply format"
        segments={FORMATS}
        value={replies.format}
        onChange={(format) => save({ format })}
      />
      {error && <ErrorState message={error} />}
    </Panel>
  );
}
