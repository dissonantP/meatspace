import { AGENT_CLIS, type AgentCliStatus } from "@meatspace/shared";
import type { ReactNode } from "react";
import { Status, type StatusKind } from "../ui/Status";
import { ListRow } from "./ListRow";

const STATUS: Record<AgentCliStatus["status"], { kind: StatusKind; word: string }> = {
  ready: { kind: "ok", word: "Ready" },
  "not-logged-in": { kind: "setup", word: "Needs setup" },
  "not-found": { kind: "off", word: "Not found" },
};

/** One agent CLI and its status: ready (with its version), not logged in, or not found. */
export function CliRow({
  cli,
  mark,
  onLogIn,
}: {
  cli: AgentCliStatus;
  /** The leading slot, e.g. the default's star. */
  mark?: ReactNode;
  /** Shows Log in, e.g. while it isn't logged in. */
  onLogIn?: () => void;
}) {
  const status = STATUS[cli.status];
  const detail = cli.status === "ready" ? cli.version : cli.status === "not-logged-in" ? "Not logged in" : undefined;
  return (
    <ListRow
      icons={mark}
      title={`${AGENT_CLIS[cli.id]}: ${status.word}`}
      muted={cli.status === "not-found"}
      name={AGENT_CLIS[cli.id]}
      detail={detail}
      status={<Status {...status} />}
      actions={
        onLogIn && (
          <button type="button" onClick={onLogIn}>
            Log in
          </button>
        )
      }
    />
  );
}
