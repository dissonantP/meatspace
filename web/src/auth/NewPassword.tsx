import { PASSWORD_MIN_LENGTH, passwordLongEnough } from "@meatspace/shared";
import { type FormEvent, type ReactNode, useState } from "react";
import { TextField } from "../ui/Field";
import "./new-password.css";
import { ErrorState } from "../ui/StatePatterns";

/**
 * A new password typed twice, with its submit button; one too short says so under the first field,
 * a mismatch under the second. `before` goes above them (e.g. the current password), `error` under them.
 */
export function NewPassword({
  submit,
  busy,
  error,
  before,
  onSubmit,
}: {
  submit: string;
  busy: boolean;
  error?: string;
  before?: ReactNode;
  onSubmit: (password: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [tooShort, setTooShort] = useState(false);
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!passwordLongEnough(password)) return setTooShort(true);
    if (password !== confirm) return setMismatch(true);
    onSubmit(password);
  };
  return (
    <form className="ms-new-password" onSubmit={send}>
      {before}
      <TextField
        label="New password"
        type="password"
        autoComplete="new-password"
        required
        error={tooShort ? `At least ${PASSWORD_MIN_LENGTH} characters` : undefined}
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
          setTooShort(false);
          setMismatch(false);
        }}
      />
      <TextField
        label="Confirm new password"
        type="password"
        autoComplete="new-password"
        required
        error={mismatch ? "The passwords don’t match" : undefined}
        value={confirm}
        onChange={(e) => {
          setConfirm(e.target.value);
          setMismatch(false);
        }}
      />
      {error && <ErrorState message={error} />}
      <button type="submit" className="primary" disabled={busy}>
        {submit}
      </button>
    </form>
  );
}
