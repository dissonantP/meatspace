import { Glyph } from "./Icon";
import type { IconName } from "./icons";
import "./status.css";

/** Good, broken, waiting for the user's OK, needing setup, or neither good nor bad. */
export type StatusKind = "ok" | "bad" | "review" | "setup" | "off";

const GLYPHS: Record<StatusKind, IconName> = {
  ok: "check",
  bad: "alert",
  review: "eye",
  setup: "alert",
  off: "pending",
};

/** How something stands, as a glyph and a word: the same words on every page. */
export function Status({ kind, word }: { kind: StatusKind; word: string }) {
  return (
    <span className={`ms-status ${kind}`} role="img" aria-label={word}>
      <Glyph name={GLYPHS[kind]} />
      {word}
    </span>
  );
}
