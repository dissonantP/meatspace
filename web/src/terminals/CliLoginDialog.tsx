import { type AgentCliLoginRequest, Terminal } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { cliName } from "../agentClis";
import { api, errorText, postJson } from "../api";
import { Dialog } from "../ui/Dialog";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { TerminalView } from "./TerminalView";
import "./cli-login.css";

/**
 * A terminal in the space running the agent CLI's own login, in a dialog. It closes when the login
 * exits; closing it first ends the login. Either way the server then checks the login, and
 * `onClose` follows.
 */
export function CliLoginDialog({ cli, spaceId, onClose }: { cli: string; spaceId: string; onClose: () => void }) {
  const start = () =>
    postJson(`/api/agent-clis/${encodeURIComponent(cli)}/login`, { spaceId } satisfies AgentCliLoginRequest);
  return <LoginDialog title={`Log in to ${cliName(cli)}`} start={start} onClose={onClose} />;
}

/** The terminal a login runs in, which `start` opens (its answer is the Terminal), until it exits or is closed. */
export function LoginDialog({
  title,
  start,
  onClose,
}: {
  title: string;
  start: () => Promise<Response>;
  onClose: () => void;
}) {
  const [terminal, setTerminal] = useState<string>();
  const [error, setError] = useState<string>();
  const started = useRef<Promise<string>>(undefined);

  useEffect(() => {
    // Once, even when the effect runs twice (StrictMode): each start is a login terminal.
    started.current ??= start().then(async (res) => Terminal.parse(await res.json()).id);
    started.current.then(setTerminal, (e) => setError(errorText(e)));
  }, [start]);

  // Ends the login even if its terminal is still being made.
  const close = () => {
    void started.current
      ?.then((id) => api(`/api/terminals/${encodeURIComponent(id)}`, { method: "DELETE" }))
      .catch(() => undefined);
    onClose();
  };

  return (
    <Dialog title={title} onClose={close}>
      <div className="ms-cli-login">
        {error ? (
          <ErrorState message={error} />
        ) : terminal ? (
          <TerminalView paneId={terminal} onEnded={onClose} />
        ) : (
          <LoadingState />
        )}
      </div>
    </Dialog>
  );
}
