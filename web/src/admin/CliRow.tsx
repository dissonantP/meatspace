import { AGENT_CLIS, type AgentCliStatus } from "@meatspace/shared";
import type { ReactNode } from "react";
import { Row } from "../ui/Row";
import { StatusMark, type StatusTone } from "../ui/StatusMark";

const STATUS: Record<AgentCliStatus["status"], { tone: StatusTone; label: string }> = {
  ready: { tone: "ok", label: "Ready" },
  "not-logged-in": { tone: "bad", label: "Not logged in" },
  "not-found": { tone: "off", label: "Not found" },
};

/** One agent CLI and its status: ready (with its version), not logged in, or not found. */
export function CliRow({
  cli,
  mark,
  muted,
  onLogIn,
}: {
  cli: AgentCliStatus;
  /** A second leading slot, e.g. the default's star. */
  mark?: ReactNode;
  /** Mutes its name, e.g. for a CLI that can't be picked. */
  muted?: boolean;
  /** Shows Log in, e.g. while it isn't logged in. */
  onLogIn?: () => void;
}) {
  const { tone, label } = STATUS[cli.status];
  const detail = cli.status === "ready" ? cli.version : cli.status === "not-found" ? "not found" : "not logged in";
  return (
    <Row
      icons={
        <>
          <StatusMark tone={tone} label={label} />
          {mark}
        </>
      }
      title={`${AGENT_CLIS[cli.id]}: ${label}`}
      muted={muted || cli.status === "not-found"}
      actions={
        onLogIn && (
          <button type="button" className="ms-cli-login-button" onClick={onLogIn}>
            Log in
          </button>
        )
      }
    >
      {AGENT_CLIS[cli.id]} <span className="ms-row-detail">· {detail}</span>
    </Row>
  );
}
