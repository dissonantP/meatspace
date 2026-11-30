import type { ReactNode } from "react";
import { Glyph } from "../ui/Icon";
import "./alert-card.css";

/** What stops the agent until you act (it crashed, its login expired): an alert mark, what happened, and the way out. */
export function AlertCard({ children, action }: { children: ReactNode; action: ReactNode }) {
  return (
    <div className="ms-alert-card" role="alert">
      <span className="ms-icon ms-alert-card-mark">
        <Glyph name="alert" />
      </span>
      <span className="ms-alert-card-text">{children}</span>
      {action}
    </div>
  );
}
