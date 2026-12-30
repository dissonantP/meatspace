import { hostOf, machineName } from "../meatspaceHost";
import "./subspace-names.css";

/** A list longer than this starts closed. */
const MANY = 6;

type Subspace = { id: string; name: string; host?: string | undefined };

/**
 * The subspaces that a confirmation takes along, by name, with the machine of each that isn't on the space's own,
 * which the sidebar doesn't show under it. `title` leads the list; a long one starts closed under it.
 */
export function SubspaceNames({ title, subspaces, from }: { title?: string; subspaces: Subspace[]; from?: string }) {
  // Without `from`, none is marked.
  const elsewhere = (s: Subspace) => (from === undefined || hostOf(s) === from ? undefined : machineName(hostOf(s)));
  const list = (
    <ul className="ms-subspace-names">
      {subspaces.map((s) => (
        <li key={s.id}>
          {s.name}
          {elsewhere(s) && <span> on {elsewhere(s)}</span>}
        </li>
      ))}
    </ul>
  );
  if (subspaces.length <= MANY)
    return (
      <div>
        {title && <div>{title}:</div>}
        {list}
      </div>
    );
  // Closed, it still says that some are on another machine.
  const machines = [...new Set(subspaces.flatMap((s) => elsewhere(s) ?? []))];
  const away = subspaces.filter(elsewhere).length;
  return (
    <details className="ms-subspaces">
      <summary>
        {title ?? "Show them"}
        {away > 0 && `, ${away} on ${machines.join(", ")}`}
      </summary>
      {list}
    </details>
  );
}
