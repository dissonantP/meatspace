import "./raw-details.css";

/** What a command or a file said, as it is, behind "Details"; nothing where there's nothing. */
export function RawDetails({ text }: { text?: string | undefined }) {
  if (!text) return null;
  return (
    <details className="ms-raw">
      <summary>Details</summary>
      <pre>{text}</pre>
    </details>
  );
}
