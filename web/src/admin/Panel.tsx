import type { ReactNode } from "react";
import { Glyph } from "../ui/Icon";
import "./admin.css";

/**
 * A section of an Admin page: a heading (with where its files live, if anywhere, and its New button) and at most
 * one line, over its rows; beside them where there's room.
 */
export function Panel({
  title,
  path,
  aside,
  action,
  about,
  wide,
  children,
}: {
  title?: string;
  path?: string;
  /** By the heading, e.g. a Saved mark. */
  aside?: ReactNode;
  /** The heading's button, e.g. New role. */
  action?: ReactNode;
  /** What its settings are for, under the heading. */
  about?: ReactNode;
  /** Its heading stays over its rows, which take the page's width, e.g. a table. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={wide ? "ms-admin-panel wide" : "ms-admin-panel"} aria-label={title}>
      <div className="ms-panel-grid">
        <div className="ms-panel-head">
          {(title || path || action) && (
            <header>
              {title && <h2>{title}</h2>}
              {aside}
              {action}
              {path && <code title={path}>{path}</code>}
            </header>
          )}
          {about && <p className="ms-panel-about">{about}</p>}
        </div>
        <div className="ms-panel-body">{children}</div>
      </div>
    </section>
  );
}

/** The button that makes a new one, or adds one, in a section's heading. */
export function NewButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="ms-new" onClick={onClick}>
      <Glyph name="plus" />
      {label}
    </button>
  );
}

/** A setting with a control that names no label of its own: its name, then the control at the right. */
export function Setting({ name, hint, children }: { name: ReactNode; hint?: string; children?: ReactNode }) {
  return (
    <div className="ms-setting">
      <div className="ms-setting-name">
        {name}
        {hint && <small>{hint}</small>}
      </div>
      <div className="ms-setting-control">{children}</div>
    </div>
  );
}
