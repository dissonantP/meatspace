import type { ReactNode } from "react";
import { Icon } from "./Icon";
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

/** A failed request: the server's message, and Retry where retrying makes sense. */
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="ms-state ms-state-error" role="alert">
      <span className="ms-state-message">{message}</span>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}
