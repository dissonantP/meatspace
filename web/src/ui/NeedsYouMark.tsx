import "./needs-you.css";

/** The small yellow "!" box before a space's name: it needs something from you. */
export function NeedsYouMark() {
  return (
    <span className="ms-icon" role="img" title="Needs you" aria-label="Needs you">
      <span className="ms-needs-you">!</span>
    </span>
  );
}
