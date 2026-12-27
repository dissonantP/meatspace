import type { SpaceFolderChoice } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { lastFound, useAgentClis } from "../agentClis";
import { errorText } from "../api";
import { HostFolderBrowser } from "../folders/FolderBrowser";
import { FolderField } from "../folders/FolderField";
import { hostOf } from "../meatspaceHost";
import { Dialog } from "../ui/Dialog";
import { type Option, RadioOptions, Select, TextField } from "../ui/Field";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { loadChoices, type NewSpaceChoices, newSpaceCli, useAgentOptions } from "./newSpace";
import { createSpace, type Spaces, spaceOptions } from "./spaces";

type FolderKind = SpaceFolderChoice["kind"];

const FOLDER_KINDS: readonly { value: FolderKind; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "existing", label: "Existing folder" },
  { value: "new-repo", label: "New git repo" },
  { value: "new-worktree", label: "New worktree" },
];

/** The folder kinds that pick a folder in the browser, and what the folder is called. */
const PICKED: Partial<Record<FolderKind, string>> = { existing: "Folder", "new-worktree": "Repo" };

const NO_ROLE = "";

/**
 * The roles, with None while no default role is set: with one, a space always gets a role, since
 * the server copies the default into a space created without one.
 */
const roleOptions = ({ roles, defaultRole }: NewSpaceChoices): Option[] =>
  defaultRole ? roles : [{ value: NO_ROLE, label: "None" }, ...roles];

/** `path` is set for the kinds that pick one (create checks it first). */
function folderChoice(kind: FolderKind, path?: string): SpaceFolderChoice {
  if (kind === "existing") return { kind, path: path as string };
  if (kind === "new-worktree") return { kind, repo: path as string };
  return { kind };
}

export type NewSpaceFormProps = {
  spaces: Spaces;
  /** The parent it starts with. */
  parent: string;
  /** Gets the new space, once it's made. */
  onCreated: (space: { id: string; parentId: string }) => void;
  onClose: () => void;
};

/** The new-space form: the choices load first, then the form, preselected with the defaults. */
export function NewSpaceForm(props: NewSpaceFormProps) {
  const [choices, setChoices] = useState<NewSpaceChoices | { error: string }>();
  const load = () => {
    setChoices(undefined);
    loadChoices().then(setChoices, (e) => setChoices({ error: errorText(e) }));
  };
  useEffect(load, []);
  if (choices && !("error" in choices)) return <Form {...props} choices={choices} />;
  return (
    <Dialog title="New space" primary="Create" primaryDisabled onPrimary={() => {}} onClose={props.onClose}>
      {choices ? <ErrorState message={choices.error} onRetry={load} /> : <LoadingState />}
    </Dialog>
  );
}

/**
 * Name (required), Parent, Role, Host (the parent's; changing Parent resets it)
 * and Folder. Existing folder and New worktree pick their folder in the browser on the chosen host.
 */
function Form({
  spaces,
  parent: initialParent,
  onCreated,
  onClose,
  choices,
}: NewSpaceFormProps & { choices: NewSpaceChoices }) {
  const spaceHost = (id: string) => hostOf(spaces.space(id));
  const [name, setName] = useState("");
  const [parent, setParent] = useState(initialParent);
  const [role, setRole] = useState(choices.defaultRole ?? NO_ROLE);
  const [pickedCli, setAgentCli] = useState<string>();
  const [host, setHost] = useState(() => spaceHost(initialParent));
  const clis = useAgentClis().list ?? lastFound;
  const agentCli = pickedCli ?? newSpaceCli(choices.defaultCli, host, clis);
  const agentOptions = useAgentOptions(agentCli);
  const [kind, setKind] = useState<FolderKind>("auto");
  const [path, setPath] = useState<string>();
  const [browsing, setBrowsing] = useState(false);
  const [missingFolder, setMissingFolder] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();

  const changeHost = (h: string) => {
    // A folder is on one host.
    if (h !== host) setPath(undefined);
    setHost(h);
  };
  const picked = PICKED[kind];

  const create = async () => {
    if (picked && !path) return setMissingFolder(true);
    setCreating(true);
    setError(undefined);
    try {
      const space = await createSpace({
        parentId: parent,
        name,
        settings: { host, agentCli, ...(role !== NO_ROLE && { role }), folder: folderChoice(kind, path) },
      });
      onCreated({ id: space.id, parentId: parent });
    } catch (e) {
      setError(errorText(e));
      setCreating(false);
    }
  };

  return (
    <>
      <Dialog
        title="New space"
        primary={creating ? "Creating…" : "Create"}
        primaryDisabled={creating}
        onPrimary={() => void create()}
        onClose={onClose}
      >
        <TextField
          label="Name"
          required
          autoFocus
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          pattern=".*\S.*"
        />
        <Select
          label="Parent"
          options={spaceOptions(spaces)}
          value={parent}
          onChange={(p) => {
            setParent(p);
            changeHost(spaceHost(p));
          }}
        />
        <Select label="Agent" options={agentOptions} value={agentCli} onChange={setAgentCli} />
        <Select label="Role" options={roleOptions(choices)} value={role} onChange={setRole} />
        <Select label="Host" options={choices.hosts} value={host} onChange={changeHost} />
        <RadioOptions
          label="Folder"
          options={FOLDER_KINDS}
          value={kind}
          onChange={(k) => {
            setKind(k as FolderKind);
            setPath(undefined);
            setMissingFolder(false);
          }}
        />
        {picked && (
          <FolderField
            label={picked}
            path={path}
            invalid={missingFolder}
            onEdit={(p) => {
              setPath(p || undefined);
              setMissingFolder(false);
            }}
            onBrowse={() => setBrowsing(true)}
          />
        )}
        {error && <ErrorState message={error} />}
      </Dialog>
      {browsing && (
        <HostFolderBrowser
          host={host}
          onChoose={(p) => {
            setPath(p);
            setMissingFolder(false);
            setBrowsing(false);
          }}
          onClose={() => setBrowsing(false)}
        />
      )}
    </>
  );
}
