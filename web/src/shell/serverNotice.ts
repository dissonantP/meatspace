import { HealthResponse } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { noteBoot } from "../serverRestart";
import { POLL_MS } from "../spaces/spaces";
import { usePolled } from "../usePolled";

/** How long "Meatspace restarted" stays up. */
const RESTARTED_MS = 8000;

const parseHealth = (body: unknown) => HealthResponse.parse(body);

/** What the notice says, most pressing first: a restart announced by a deploy, one that happened, or a server that can't be reached. */
export function noticeOf(n: { restarting: boolean; restarted: boolean; lost: boolean }) {
  if (n.restarting) return "Meatspace is restarting for a deploy…";
  if (n.restarted) return "Meatspace restarted";
  if (n.lost) return "Connection to the server lost. Reconnecting…";
  return undefined;
}

/**
 * Reads the server's boot id every poll, so any restart is noticed, even one between two polls. While a deploy's
 * announcement is up it says so, and once the boot id changes it says Meatspace restarted (open streams reconnect on
 * their own, see useRestarts).
 */
export function useServerNotice(lost: boolean) {
  const { value } = usePolled("/api/health", parseHealth, POLL_MS);
  const [restarted, setRestarted] = useState(false);
  const bootId = value?.bootId;
  useEffect(() => {
    if (!bootId || !noteBoot(bootId)) return;
    setRestarted(true);
    const timer = setTimeout(() => setRestarted(false), RESTARTED_MS);
    return () => clearTimeout(timer);
  }, [bootId]);
  return noticeOf({ restarting: !!value?.restarting, restarted, lost });
}
