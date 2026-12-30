import type { DescribedFile } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { errorText } from "../api";
import { useAutosavedFile } from "../ui/autosave";
import { DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { TextArea, TextField } from "../ui/Field";
import { Markdown } from "../ui/Markdown";
import { ReloadButton, SaveStatus } from "../ui/SaveStatus";
import { Segmented } from "../ui/Segmented";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { getDescribed, saveDescribed } from "./api";
import { DASHED_PATTERN, dashedNameProblem } from "./names";

/** The fields of a skill or output style: what it says about itself, and its instructions. */
export type DescribedDraft = { description: string; body: string };

/** Its description and instructions fields; `descriptionLabel` names the description for what it's for. */
export function DescribedFields({
  draft,
  onChange,
  descriptionLabel,
  descriptionHint,
  descriptionRequired,
}: {
  draft: DescribedDraft;
  onChange: (d: DescribedDraft) => void;
  descriptionLabel: string;
  descriptionHint?: string | undefined;
  descriptionRequired?: boolean;
}) {
  const [view, setView] = useState(false);
  return (
    <>
      <TextArea
        label={descriptionLabel}
        hint={descriptionHint}
        className="ms-lines"
        rows={1}
        required={descriptionRequired}
        value={draft.description}
        onChange={(e) => onChange({ ...draft, description: e.target.value })}
      />
      <Segmented
        label="Instructions mode"
        segments={[
          { value: "edit", label: "Edit" },
          { value: "view", label: "View" },
        ]}
        value={view ? "view" : "edit"}
        onChange={(v) => setView(v === "view")}
        small
      />
      {view ? (
        <Markdown text={draft.body} />
      ) : (
        <TextArea
          label="Instructions"
          mono
          rows={10}
          value={draft.body}
          onChange={(e) => onChange({ ...draft, body: e.target.value })}
        />
      )}
    </>
  );
}

const toDraft = (f: DescribedFile): DescribedDraft => ({ description: f.description, body: f.body });

/**
 * An existing skill or output style (at `url`): loaded, then saved as you edit it. `children` go
 * after its fields (e.g. Active), and Delete asks the caller.
 */
export function EditDescribed({
  url,
  name,
  descriptionLabel,
  descriptionHint,
  descriptionRequired,
  children,
  onDelete,
  onClose,
}: {
  url: string;
  name: string;
  descriptionLabel: string;
  descriptionHint?: string;
  descriptionRequired?: boolean;
  children?: ReactNode;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { draft, setDraft, loadError, state, reload, flush } = useAutosavedFile({
    load: () => getDescribed(url),
    save: (d, f) => saveDescribed(url, f.version, d),
    toDraft,
    valid: (d) => !descriptionRequired || !!d.description.trim(),
  });
  // The list behind is refreshed on close, so it waits for the last edit to be saved.
  const close = () => void flush().finally(onClose);

  return (
    <Dialog
      wide
      title={name}
      onClose={close}
      footer={
        <>
          <DeleteButton onClick={onDelete} />
          {draft && <SaveStatus state={state} action={<ReloadButton onClick={reload} />} />}
        </>
      }
    >
      {loadError ? (
        <ErrorState message={loadError} onRetry={reload} />
      ) : !draft ? (
        <LoadingState />
      ) : (
        <>
          <DescribedFields
            draft={draft}
            onChange={setDraft}
            descriptionLabel={descriptionLabel}
            descriptionHint={descriptionHint}
            descriptionRequired={descriptionRequired}
          />
          {children}
        </>
      )}
    </Dialog>
  );
}

/** A new skill or output style: its name, then its fields; `create` makes it. */
export function NewDescribed({
  title,
  dashedName,
  nameHint,
  descriptionLabel,
  descriptionHint,
  descriptionRequired,
  children,
  create,
  onClose,
}: {
  title: string;
  /** The name is lowercase words joined by dashes, not just anything. */
  dashedName?: boolean;
  nameHint?: string;
  descriptionLabel: string;
  descriptionHint?: string;
  descriptionRequired?: boolean;
  children?: ReactNode;
  create: (name: string, draft: DescribedDraft) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<DescribedDraft>({ description: "", body: "" });
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async () => {
    setCreating(true);
    setError(undefined);
    try {
      await create(name.trim(), draft);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setCreating(false);
    }
  };
  return (
    <Dialog
      wide
      title={title}
      primary={creating ? "Creating…" : "Create"}
      primaryDisabled={creating}
      onPrimary={() => void submit()}
      onClose={onClose}
    >
      <TextField
        label="Name"
        hint={nameHint}
        required
        pattern={dashedName ? DASHED_PATTERN : undefined}
        {...(dashedName && { error: name ? dashedNameProblem(name) : undefined })}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <DescribedFields
        draft={draft}
        onChange={setDraft}
        descriptionLabel={descriptionLabel}
        descriptionHint={descriptionHint}
        descriptionRequired={descriptionRequired}
      />
      {children}
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
