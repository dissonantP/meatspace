import { useState } from "react";
import "../ui/save-status.css";
import { errorText } from "../api";
import { Glyph } from "../ui/Icon";
import { ErrorState } from "../ui/StatePatterns";
import { Setting } from "./Panel";

/** Send a test, then whether it went or why not, under it. */
export function TestRow({ send, disabled }: { send: () => Promise<unknown>; disabled?: boolean }) {
  const [result, setResult] = useState<{ sending: boolean; error?: string }>();
  const run = async () => {
    setResult({ sending: true });
    try {
      await send();
      setResult({ sending: false });
    } catch (e) {
      setResult({ sending: false, error: errorText(e) });
    }
  };
  return (
    <>
      <Setting name="Test">
        {result && !result.sending && !result.error && (
          <span className="ms-save-status" role="status">
            <Glyph name="check" />
            Sent
          </span>
        )}
        <button type="button" onClick={() => void run()} disabled={disabled || result?.sending}>
          Send a test
        </button>
      </Setting>
      {result?.error && <ErrorState message={result.error} />}
    </>
  );
}
