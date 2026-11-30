import type { LoginRequest } from "@meatspace/shared";
import { type FormEvent, useState } from "react";
import { errorText, postJson, Unauthorized } from "../api";
import { TextField } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { AuthPage } from "./AuthPage";

/** The wordmark, the password and Log in; a wrong password marks the field. */
export function Login({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError(undefined);
    try {
      await postJson("/api/login", { password } satisfies LoginRequest);
      onLoggedIn();
    } catch (err) {
      setWrong(err instanceof Unauthorized);
      setError(err instanceof Unauthorized ? "Wrong password" : errorText(err));
      setBusy(false);
    }
  }

  return (
    <AuthPage>
      <form onSubmit={submit}>
        <TextField
          label="Password"
          type="password"
          autoComplete="current-password"
          autoFocus
          invalid={wrong}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setWrong(false);
          }}
        />
        {error && <ErrorState message={error} />}
        <button type="submit" className="primary" disabled={busy}>
          Log in
        </button>
      </form>
    </AuthPage>
  );
}
