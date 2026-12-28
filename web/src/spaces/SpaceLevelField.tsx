import type { MachineLevel } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { useHosts } from "../admin/hosts";
import { ConfirmFullAccess, SpaceLevelPicker } from "../admin/LevelPicker";
import { setSpaceLevel, useSpaceLevels } from "../admin/spaceLevels";
import { errorText } from "../api";
import { ErrorState } from "../ui/StatePatterns";

/** `name`: the space's; `host`: the other machine it's on, or none if it's on Meatspace's, which has no level. */
type Props = { spaceId: string; name: string; host: string | undefined };

/**
 * What the space's agent may do on its machine, saved as it's picked, apart from the other settings: the `field`, and
 * the question before full access (`confirm`), which a dialog puts outside itself.
 */
export function useSpaceLevel({ spaceId, name, host }: Props): { field: ReactNode; confirm: ReactNode } {
  const hosts = useHosts();
  const levels = useSpaceLevels();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  /** Whether full access is picked but not confirmed yet. */
  const [confirming, setConfirming] = useState(false);
  const machineLevel = hosts.list?.find((h) => h.name === host)?.level;
  const save = async (next: MachineLevel | undefined) => {
    // One at a time: a pick made meanwhile is ignored.
    if (saving) return;
    setSaving(true);
    setError(undefined);
    try {
      await setSpaceLevel(spaceId, next);
      await levels.refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  if (!host) return { field: null, confirm: null };
  if (!levels.list || !machineLevel) {
    const failed = hosts.error ?? levels.error;
    return { field: failed ? <ErrorState message={failed} /> : null, confirm: null };
  }
  const field = (
    <>
      <SpaceLevelPicker
        level={levels.list.find((l) => l.spaceId === spaceId)?.level}
        host={host}
        machineLevel={machineLevel}
        onPick={(next) => (next === "full" ? setConfirming(true) : void save(next))}
      />
      {error && <ErrorState message={`Not saved: ${error}`} />}
    </>
  );
  const confirm = confirming && (
    <ConfirmFullAccess
      name={name}
      host={host}
      onConfirm={() => {
        setConfirming(false);
        void save("full");
      }}
      onClose={() => setConfirming(false)}
    />
  );
  return { field, confirm };
}
