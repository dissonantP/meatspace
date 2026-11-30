import "./count.css";

/** A filled pill holding a count. */
export function Count({ n }: { n: number }) {
  return <span className="ms-count">{n}</span>;
}
