import { attachmentsOf, IMAGE } from "../chat/attachments";
import { Glyph } from "../ui/Icon";

/** A message sent, its attachments by name: where they're kept there means nothing here. */
export function Said({ text }: { text: string }) {
  const { text: said, files } = attachmentsOf(text);
  return (
    <div className="ms-chat-user">
      {said && <div className="ms-chat-said">{said}</div>}
      {files.length > 0 && (
        <ul className="ms-chat-files" aria-label="Attached">
          {files.map((f) => (
            <li key={f.path}>
              <Glyph name={IMAGE.test(f.name) ? "image" : "file"} />
              <span className="ms-chat-file-name">{f.name}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
