import type { ReactNode } from "react";
import "./admin.css";

/** A group of rows in an Admin section: a heading (with where its files live, if anywhere), over its rows. */
export function Panel({
  title,
  path,
  aside,
  children,
}: {
  title?: string;
  path?: string;
  /** At the heading's far end, e.g. a Saved mark. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="ms-admin-panel" aria-label={title}>
      {(title || path) && (
        <header>
          {title && <h2>{title}</h2>}
          {path && <code title={path}>{path}</code>}
          {aside}
        </header>
      )}
      {children}
    </section>
  );
}
