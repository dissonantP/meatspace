import { Glyph, IconButton } from "../ui/Icon";
import { StateIndicator } from "../ui/State";
import type { Attachments } from "./useAttachments";

/** The files attached to the message being written, as removable chips; one still uploading shows working. */
export function AttachedFiles({ attachments: { files, remove } }: { attachments: Attachments }) {
  if (!files.length) return null;
  return (
    <ul className="ms-composer-files" aria-label="Attached">
      {files.map((f) => (
        <li key={f.key} className="ms-attached" data-saving={!f.path || undefined} title={f.path ?? f.name}>
          {f.path ? <Glyph name={f.image ? "image" : "file"} /> : <StateIndicator state="working" dot />}
          <span className="ms-attached-name">{f.name}</span>
          <IconButton name="x" label={`Remove ${f.name}`} className="ghost" onClick={() => remove(f.key)} />
        </li>
      ))}
    </ul>
  );
}
