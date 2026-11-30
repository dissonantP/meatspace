import { useState } from "react";
import { errorText } from "../api";
import { Glyph, Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";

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
      <Row
        icons={<Icon name="bellring" />}
        onOpen={() => void run()}
        disabled={disabled || result?.sending}
        actions={
          result &&
          !result.sending &&
          !result.error && (
            <span className="ms-save-status" role="status">
              <Glyph name="check" />
              Sent
            </span>
          )
        }
      >
        Send a test
      </Row>
      {result?.error && <ErrorState message={result.error} />}
    </>
  );
}
