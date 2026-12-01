import { Glyph } from "../ui/Icon";

/** A notice under the top bar while the server restarts or can't be reached (see useServerNotice); it goes by itself. */
export function ConnectionLost({ notice }: { notice: string | undefined }) {
  if (!notice) return null;
  return (
    <div className="ms-lost" role="alert">
      <Glyph name="plugoff" />
      <span>{notice}</span>
    </div>
  );
}
