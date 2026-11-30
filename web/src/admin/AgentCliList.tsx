import { type AgentCliStatus, HOME_SPACE_ID } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import type { useAgentClis } from "../agentClis";
import { CliLoginDialog } from "../terminals/CliLoginDialog";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { CliRow } from "./CliRow";

/**
 * This machine's agent CLIs, each with its status and Log in while it isn't logged in (a terminal
 * running its login, in Home), then Check again. `mark` and `muted` style each CLI's row.
 */
export function AgentCliList({
  clis: { list: clis, error, refresh },
  mark,
  muted,
}: {
  clis: ReturnType<typeof useAgentClis>;
  mark?: (cli: AgentCliStatus) => ReactNode;
  muted?: (cli: AgentCliStatus) => boolean;
}) {
  const [checking, setChecking] = useState(false);
  const [loggingIn, setLoggingIn] = useState<string>();
  const checkAgain = () => {
    setChecking(true);
    void refresh().finally(() => setChecking(false));
  };
  return (
    <>
      {error ? (
        <ErrorState message={error} onRetry={checkAgain} />
      ) : !clis ? (
        <LoadingState label="Checking…" />
      ) : (
        clis.map((cli) => (
          <CliRow
            key={cli.id}
            cli={cli}
            mark={mark?.(cli)}
            muted={muted?.(cli)}
            onLogIn={cli.status === "not-logged-in" ? () => setLoggingIn(cli.id) : undefined}
          />
        ))
      )}
      <Row
        icons={
          <>
            <Icon name="reset" />
            {mark && <span className="ms-icon" />}
          </>
        }
        muted
        disabled={checking || !clis}
        onOpen={checkAgain}
      >
        {checking ? "Checking…" : "Check again"}
      </Row>
      {loggingIn && (
        <CliLoginDialog
          cli={loggingIn}
          spaceId={HOME_SPACE_ID}
          onClose={() => {
            setLoggingIn(undefined);
            checkAgain();
          }}
        />
      )}
    </>
  );
}
