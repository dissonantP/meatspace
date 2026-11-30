import { Glyph } from "../ui/Icon";

/** A notice under the top bar while the server can't be reached; it goes by itself when the server answers again. */
export function ConnectionLost({ lost }: { lost: boolean }) {
  if (!lost) return null;
  return (
    <div className="ms-lost" role="alert">
      <Glyph name="plugoff" />
      <span>Connection to the server lost. Reconnecting…</span>
    </div>
  );
}
