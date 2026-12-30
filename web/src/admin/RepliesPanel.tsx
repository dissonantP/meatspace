import { FORMATS } from "../replies/formats";
import { useReplies } from "../replies/store";
import { Segmented } from "../ui/Segmented";
import { ErrorState } from "../ui/StatePatterns";
import { Panel, Setting } from "./Panel";

/** The format agents are asked to write their chat replies in; also in the bottom bar, with the theme. */
export function RepliesPanel() {
  const { replies, save, error } = useReplies();
  if (!replies) return null;
  return (
    <Panel title="Reply format" about="The format agents are asked to use for chat replies.">
      <Setting name="Format">
        <Segmented
          label="Reply format"
          segments={FORMATS}
          value={replies.format}
          onChange={(format) => save({ format })}
        />
      </Setting>
      {error && <ErrorState message={error} />}
    </Panel>
  );
}
