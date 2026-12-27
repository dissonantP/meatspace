import type { ReactNode } from "react";
import { Icon, IconButton } from "./Icon";
import type { IconName } from "./icons";
import "./state-patterns.css";

/** Nothing here yet: a short label and, where it fits, the one action (e.g. "No site" with Create site). */
export function EmptyState({ icon, label, action }: { icon?: IconName; label: string; action?: ReactNode }) {
  return (
    <div className="ms-state">
      {icon && <Icon name={icon} />}
      <span>{label}</span>
      {action}
    </div>
  );
}

/** Waiting for the server; `label` says what for, where it takes a while. */
export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="ms-state" role="status">
      {label}
    </div>
  );
}

/** A failed request: the server's message, Retry where retrying makes sense, and a close where it can be put away. */
export function ErrorState({
  message,
  onRetry,
  onDismiss,
}: {
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  return (
    <div className="ms-state ms-state-error" role="alert">
      <span className="ms-state-message">{message}</span>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          Retry
        </button>
      )}
      {onDismiss && <IconButton name="x" label="Dismiss" className="ghost" onClick={onDismiss} />}
    </div>
  );
}

/** How far something that takes a while is: a bar, with what it's doing under it. Without a `value` the bar stays empty. */
export function ProgressState({
  name,
  label,
  value,
  max,
}: {
  name: string;
  label: string;
  value?: number;
  max?: number;
}) {
  return (
    <div className="ms-progress" role="status">
      <progress max={max || 1} value={value} aria-label={name} />
      <span>{label}</span>
    </div>
  );
}
