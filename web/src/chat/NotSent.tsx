import { IconButton } from "../ui/Icon";

/** For a message that failed to send: a plain sentence, what went wrong behind it, Retry where given, and Dismiss. */
export function NotSent({
  error,
  onRetry,
  onDismiss,
}: {
  error?: string;
  onRetry?: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="ms-chat-pending-failed" role="alert">
      <span>Your message wasn’t sent.</span>
      {error && (
        <details>
          <summary>Details</summary>
          <span>{error}</span>
        </details>
      )}
      {onRetry && <IconButton name="reset" label="Retry" className="ghost" onClick={onRetry} />}
      <IconButton name="x" label="Dismiss" className="ghost" onClick={onDismiss} />
    </div>
  );
}
