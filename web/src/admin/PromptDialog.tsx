import type { PromptId, ReportingPrompt } from "@meatspace/shared";
import { useAutosavedFile } from "../ui/autosave";
import { Dialog } from "../ui/Dialog";
import { TextArea } from "../ui/Field";
import { Glyph } from "../ui/Icon";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { getPrompt, PROMPT_INFO, putPrompt } from "./reporting";

/**
 * A prompt's dialog: its text, saved as you edit it, then its safety line, which always goes with
 * it and can't be edited; Reset to default puts the default's text back.
 */
export function PromptDialog({ id, onClose }: { id: PromptId; onClose: () => void }) {
  const { file, draft, setDraft, loadError, state, reload, flush } = useAutosavedFile({
    load: () => getPrompt(id),
    save: (text: string) => putPrompt(id, text),
    toDraft: (p: ReportingPrompt) => p.text,
    valid: (text) => !!text.trim(),
  });
  const close = () => void flush().finally(onClose);
  return (
    <Dialog
      wide
      title={PROMPT_INFO[id].name}
      onClose={close}
      footer={
        file &&
        draft !== undefined && (
          <>
            <button
              type="button"
              className="ghost ms-prompt-reset"
              disabled={draft === file.defaultText}
              onClick={() => setDraft(file.defaultText)}
            >
              <Glyph name="reset" />
              Reset to default
            </button>
            <SaveStatus state={state} />
          </>
        )
      }
    >
      {loadError ? (
        <ErrorState message={loadError} onRetry={reload} />
      ) : !file || draft === undefined ? (
        <LoadingState />
      ) : (
        <div className="ms-prompt">
          <TextArea
            label="Prompt"
            mono
            className="ms-prompt-text"
            value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
          />
          <p className="ms-prompt-safety" title="Always included; can't be edited">
            <span className="ms-icon">
              <Glyph name="lock" />
            </span>
            <span>{file.safety}</span>
          </p>
        </div>
      )}
    </Dialog>
  );
}
