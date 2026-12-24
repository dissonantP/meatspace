import "./stop-button.css";

/** A background work row's stop control, at its right end: a button with the word, so it can't pass for a checkbox. */
export function StopButton({ label, text = "Stop", onClick }: { label: string; text?: string; onClick: () => void }) {
  return (
    <button type="button" className="ms-stop" aria-label={label} title={label} onClick={onClick}>
      {text}
    </button>
  );
}
