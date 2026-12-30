import type { Environment, EnvironmentLosses, SpaceDeleted, SpaceDeletion } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../api";
import { deleteEnvironment, environmentLosses, readEnvironments } from "../environments";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Field";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { machineOf } from "./machine";
import { SubspaceNames } from "./SubspaceNames";
import { deleteSpace, deletionOf, type Space } from "./spaces";

/** The environments with a space that goes and none that stays. */
function useEnvironmentsWithin(within: string[]) {
  const [found, setFound] = useState<Environment[]>([]);
  const [error, setError] = useState<string>();
  // The spaces going don't change while the dialog asks.
  const [ids] = useState(() => new Set(within));
  useEffect(() => {
    readEnvironments().then(
      ({ environments }) =>
        setFound(environments.filter((e) => e.spaces.length > 0 && e.spaces.every((s) => ids.has(s.id)))),
      (e) => setError(`Couldn't tell whether it has an environment, which would be kept: ${errorText(e)}`),
    );
  }, [ids]);
  return { environments: found, error };
}

/** What deleting each environment would lose, as each is found out. */
function useLosses(environments: Environment[]) {
  const [losses, setLosses] = useState<Record<string, EnvironmentLosses>>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const { name } of environments) {
      if (asked.current.has(name)) continue;
      asked.current.add(name);
      const set = (found: EnvironmentLosses) => setLosses((all) => ({ ...all, [name]: found }));
      environmentLosses(name).then(set, (e) => set({ error: errorText(e) }));
    }
  }, [environments]);
  return losses;
}

/** What deleting an environment loses. */
function Losses({ name, losses }: { name: string; losses: EnvironmentLosses | undefined }) {
  return (
    <div>
      Everything on {name} is lost.{" "}
      {!losses ? (
        "Looking for work that isn't pushed…"
      ) : losses.error ? (
        `Couldn't check for work that isn't pushed: ${losses.error}`
      ) : !losses.repos?.length ? (
        "No unpushed git work."
      ) : (
        <>
          These repos have work that isn't pushed:
          {losses.repos.map((repo) => (
            <div key={repo}>
              <code>{repo}</code>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export type DeleteSpaceDialogProps = {
  space: Space;
  /** The space's id and those of everything under it, which go with it. */
  within: string[];
  /** Deleting its environment too is what was asked for. */
  withEnvironment?: boolean;
  onDeleted: () => void;
  onClose: () => void;
};

/**
 * Confirms deleting a space: which subspaces go with it, and “Also delete its files” only when
 * there are files the deletion would remove.
 */
export function DeleteSpaceDialog({
  space,
  within,
  withEnvironment = false,
  onDeleted,
  onClose,
}: DeleteSpaceDialogProps) {
  const [deletion, setDeletion] = useState<SpaceDeletion | { error: string }>();
  const [files, setFiles] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();
  const [kept, setKept] = useState<SpaceDeleted["kept"]>();
  const { environments, error: unread } = useEnvironmentsWithin(within);
  const [alsoEnvironments, setAlsoEnvironments] = useState(withEnvironment);
  const losses = useLosses(alsoEnvironments ? environments : []);
  /** Environments that couldn't be deleted once the space was, each with why. */
  const [left, setLeft] = useState<string[]>([]);

  const load = () => {
    setDeletion(undefined);
    deletionOf(space.id).then(setDeletion, (e) => setDeletion({ error: errorText(e) }));
  };
  useEffect(load, [space.id]);

  const remove = async () => {
    setDeleting(true);
    setError(undefined);
    try {
      const result = await deleteSpace(space.id, files);
      const failed: string[] = [];
      for (const name of alsoEnvironments ? environments.map((e) => e.name) : [])
        await deleteEnvironment(name).catch((e) => failed.push(`${name}: ${errorText(e)}`));
      setLeft(failed);
      if (result.kept.length === 0 && failed.length === 0) return onDeleted();
      setKept(result.kept);
      setDeleting(false);
    } catch (e) {
      setError(errorText(e));
      setDeleting(false);
    }
  };

  return (
    <Dialog
      title={kept ? `Deleted ${space.name}` : `Delete ${space.name}?`}
      narrow
      primary={kept ? "OK" : deleting ? "Deleting…" : "Delete"}
      danger={!kept}
      // Not before what would be lost has been said.
      primaryDisabled={
        !kept &&
        (!deletion ||
          "error" in deletion ||
          deleting ||
          (alsoEnvironments && environments.some((e) => !losses[e.name])))
      }
      onPrimary={kept ? onDeleted : () => void remove()}
      onClose={kept ? onDeleted : onClose}
    >
      {kept ? (
        <>
          {kept.length > 0 && <div>These folders were kept so nothing unmerged is lost:</div>}
          {kept.map((k) => (
            <div key={k.path}>
              <code>{k.path}</code>: {k.reason}
            </div>
          ))}
          {left.map((why) => (
            <ErrorState key={why} message={`Not deleted, see Admin › Ephemeral environments. ${why}`} />
          ))}
        </>
      ) : !deletion ? (
        <LoadingState />
      ) : "error" in deletion ? (
        <ErrorState message={deletion.error} onRetry={load} />
      ) : (
        <>
          {deletion.subspaces.length > 0 && (
            <SubspaceNames
              title={
                deletion.subspaces.length === 1
                  ? "Its subspace goes with it"
                  : `Its ${deletion.subspaces.length} subspaces go with it`
              }
              subspaces={deletion.subspaces}
              from={machineOf(space)}
            />
          )}
          {deletion.files && <Switch label="Also delete its files" checked={files} onChange={setFiles} />}
          {environments.length > 0 && (
            <>
              <Switch
                label={environments.length === 1 ? "Also delete its environment" : "Also delete its environments"}
                checked={alsoEnvironments}
                onChange={setAlsoEnvironments}
              />
              {alsoEnvironments ? (
                environments.map((e) => <Losses key={e.name} name={e.name} losses={losses[e.name]} />)
              ) : (
                <div>{environments.map((e) => e.name).join(", ")} keeps running and costing.</div>
              )}
            </>
          )}
        </>
      )}
      {unread && <ErrorState message={unread} />}
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
