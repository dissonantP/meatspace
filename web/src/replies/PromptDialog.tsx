import { MAX_PROMPT } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { TextArea } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";

/** The user's own words on how agents write replies, on top of the format and the theme. */
export function PromptDialog({
  prompt,
  onSave,
  onClose,
}: {
  prompt: string;
  onSave: (prompt: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [text, setText] = useState(prompt);
  const [error, setError] = useState<string>();
  return (
    <Dialog
      wide
      title="Reply prompt"
      primary="Save"
      onPrimary={() => void onSave(text).then(onClose, (e) => setError(errorText(e)))}
      onClose={onClose}
    >
      <TextArea
        label="How should agents write their replies?"
        data-reply-prompt
        maxLength={MAX_PROMPT}
        placeholder="e.g. Lead with the answer. Keep it under five lines."
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
