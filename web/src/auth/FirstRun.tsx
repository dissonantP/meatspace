import { HOME_SPACE_ID, isReady, type SetupPasswordRequest } from "@meatspace/shared";
import { useState } from "react";
import { AgentCliList } from "../admin/AgentCliList";
import { BackgroundMachinePicker } from "../admin/BackgroundMachine";
import { HostsList } from "../admin/HostsSection";
import { Panel } from "../admin/Panel";
import { BACKGROUND_URL, parseBackground } from "../admin/reporting";
import { SPACES_FOLDER_ABOUT, SpacesFolderField } from "../admin/SpacesFolderSection";
import { useAgentClis } from "../agentClis";
import { errorText, postJson } from "../api";
import { focusNextComposer } from "../chat/composerFocus";
import { meatspaceHost } from "../meatspaceHost";
import { navigate } from "../route";
import { InfoCard } from "../ui/InfoCard";
import { ErrorState } from "../ui/StatePatterns";
import { usePolled } from "../usePolled";
import { AuthPage } from "./AuthPage";
import { NewPassword } from "./NewPassword";

/** How often the machine picked is looked at again while it connects. */
const POLL_MS = 5000;

/** The one-time token in the setup link the server printed, `?setup=…`. */
const setupToken = () => new URLSearchParams(location.search).get("setup");

/** First run's first step: the password, set with the setup link's token, which logs this browser in. */
export function FirstRunPassword({ onSet }: { onSet: () => void }) {
  const token = setupToken();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!token)
    return (
      <AuthPage wide>
        <ErrorState message="Open the setup link from the server’s log." />
      </AuthPage>
    );
  const set = async (password: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await postJson("/api/setup/password", { token, password } satisfies SetupPasswordRequest);
      // The token is used up; the rest of first run needs no link.
      history.replaceState(history.state, "", location.pathname);
      onSet();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <AuthPage wide>
      <NewPassword submit="Set password" busy={busy} error={error} onSubmit={(p) => void set(p)} />
    </AuthPage>
  );
}

/**
 * The rest of first run, logged in: the agent CLIs and the spaces folder. Start needs a ready agent
 * CLI, here or on the machine picked for the background work, and lands in Home's chat, its composer focused.
 */
export function FirstRunSetup({ onStarted }: { onStarted: () => void }) {
  const clis = useAgentClis();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const readyHere = clis.list?.some(isReady) ?? false;
  // With none here, a machine with a logged-in one does.
  const background = usePolled(BACKGROUND_URL, parseBackground, POLL_MS);
  const chosen = background.value;
  const readyElsewhere = !!chosen && chosen.host !== meatspaceHost() && !chosen.problem;
  const ready = readyHere || readyElsewhere;
  const start = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await postJson("/api/setup/finish", {});
      focusNextComposer();
      navigate({ view: "space", space: HOME_SPACE_ID, tab: "chat" }, { replace: true });
      onStarted();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <AuthPage wide>
      {/* Not a form: the folder browser and login dialogs open inside it. */}
      <div className="ms-auth-setup">
        <Panel
          title="Agent CLIs"
          aside={
            <InfoCard label="Agent CLIs">
              The coding agent CLI that runs in a space, like Claude Code or Codex. It has to be installed and logged in
              on the space’s machine.
            </InfoCard>
          }
        >
          <AgentCliList clis={clis} />
        </Panel>
        {clis.list && !readyHere && (
          <HostsList title="Or use another machine" othersOnly>
            <p className="ms-dialog-text">
              It needs a logged-in agent CLI and Full access. The {meatspaceHost()} space's agent runs there.
            </p>
            {background.error && <ErrorState message={background.error} />}
            {chosen && <BackgroundMachinePicker value={chosen} onChanged={background.refresh} />}
          </HostsList>
        )}
        <SpacesFolderField aside={<InfoCard label="Spaces folder">{SPACES_FOLDER_ABOUT}</InfoCard>} />
        {error && <ErrorState message={error} />}
        <button type="button" className="primary" disabled={!ready || busy} onClick={() => void start()}>
          Start
        </button>
      </div>
    </AuthPage>
  );
}
