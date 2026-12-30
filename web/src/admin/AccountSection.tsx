import type { ChangePasswordRequest } from "@meatspace/shared";
import { useState } from "react";
import { ApiError, errorText, postJson } from "../api";
import { NewPassword } from "../auth/NewPassword";
import { forgetBoards } from "../tracker/lastBoard";
import { TextField } from "../ui/Field";
import { SaveStatus } from "../ui/SaveStatus";
import { Panel, Setting } from "./Panel";

/**
 * Admin › General's password: change the password (which logs out every other browser), marked Saved once
 * changed, with the form empty again; and Log out.
 */
export function AccountSection() {
  const [changes, setChanges] = useState(0);
  return (
    <>
      <Panel
        title="Password"
        about="Changing it logs out your other browsers."
        aside={changes > 0 && <SaveStatus state={{ saving: false }} />}
      >
        <ChangePassword key={changes} onChanged={() => setChanges((n) => n + 1)} />
      </Panel>
      <Panel title="This browser">
        <Setting name="Logged in">
          <button type="button" onClick={() => void logOut()}>
            Log out
          </button>
        </Setting>
      </Panel>
    </>
  );
}

/** Logs out, then reloads, so the App shows the login page. */
async function logOut() {
  await postJson("/api/logout", {}).catch(() => undefined);
  forgetBoards();
  location.reload();
}

function ChangePassword({ onChanged }: { onChanged: () => void }) {
  const [current, setCurrent] = useState("");
  const [wrong, setWrong] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const change = async (password: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await postJson("/api/account/password", { current, password } satisfies ChangePasswordRequest);
      onChanged();
    } catch (e) {
      const isWrong = e instanceof ApiError && e.status === 403;
      setWrong(isWrong);
      setError(isWrong ? "Wrong current password" : errorText(e));
      setBusy(false);
    }
  };
  return (
    <NewPassword
      submit="Change password"
      busy={busy}
      error={error}
      onSubmit={(p) => void change(p)}
      before={
        <TextField
          label="Current password"
          type="password"
          autoComplete="current-password"
          required
          invalid={wrong}
          value={current}
          onChange={(e) => {
            setCurrent(e.target.value);
            setWrong(false);
          }}
        />
      }
    />
  );
}
