import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { fileUrl } from "../files/docs";
import { linkedParts } from "../linked/address";
import { OpenFileContext } from "../space/openFile";
import { ImageLinksContext } from "../ui/imageLinks";
import { filePathIn, imagePathIn } from "./imagePaths";
import "./image-viewer.css";

/** A thumbnail of an image in the space's folder that opens it full size. */
export function Thumb({
  space,
  path,
  name,
  onOpen,
}: {
  space: string;
  path: string;
  name: string;
  onOpen: () => void;
}) {
  const [failed, setFailed] = useState(false);
  // A linked space's files can't be read from here yet.
  if (failed || linkedParts(space)) return null;
  return (
    <button type="button" className="ms-thumb" title={name} aria-label={`Open ${name}`} onClick={onOpen}>
      <img src={fileUrl(space, path)} alt="" loading="lazy" onError={() => setFailed(true)} />
    </button>
  );
}

/** Whether the space's folder has a file at `path`: a HEAD of it, which reads none of it. */
const hasFile = (space: string, path: string) =>
  fetch(fileUrl(space, path), { method: "HEAD" }).then(
    (r) => r.ok,
    () => false,
  );

/**
 * Lets the chat's images open in a pop-up and its other file paths in the Files tab: gives what's below it
 * `useImageLinks`, and shows the image opened over it. `folder` is the space's folder, to read an absolute
 * path against. A path is only a link to a file once the space's folder is known to have it.
 */
export function ImageViewer({ space, folder, children }: { space: string; folder?: string; children: ReactNode }) {
  const [shown, setShown] = useState<{ path: string; src?: string }>();
  const [existing, setExisting] = useState<ReadonlySet<string>>(new Set());
  const asked = useRef(new Set<string>());
  const openInFiles = useContext(OpenFileContext);
  const links = useMemo(
    () => ({
      space,
      pathOf: (raw: string) => (linkedParts(space) ? undefined : imagePathIn(folder, raw, space)),
      open: (path: string, src?: string) => setShown({ path, src }),
      fileOf: (raw: string) => {
        const path = filePathIn(folder, raw);
        return path && existing.has(path) ? path : undefined;
      },
      openFile: (path: string) => openInFiles(space, path),
      check: (raws: string[]) => {
        for (const raw of raws) {
          const path = filePathIn(folder, raw);
          if (!path || linkedParts(space) || asked.current.has(path)) continue;
          asked.current.add(path);
          void hasFile(space, path).then((ok) => ok && setExisting((prev) => new Set(prev).add(path)));
        }
      },
    }),
    [space, folder, existing, openInFiles],
  );
  return (
    <ImageLinksContext.Provider value={links}>
      {children}
      {shown && (
        <Lightbox
          key={shown.path}
          name={shown.path.split("/").at(-1) ?? shown.path}
          src={shown.src ?? fileUrl(space, shown.path)}
          onClose={() => setShown(undefined)}
        />
      )}
    </ImageLinksContext.Provider>
  );
}

/** The image full size over the page; Esc, a tap anywhere or Close closes it. One that can't be read says so, quietly. */
function Lightbox({ name, src, onClose }: { name: string; src: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);
  const close = useCallback(() => onClose(), [onClose]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc is the dialog's own cancel.
    <dialog
      ref={ref}
      className="ms-lightbox"
      aria-label={name}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={close}
    >
      {failed ? (
        <p className="ms-lightbox-failed" role="status">
          {name} couldn't be shown
        </p>
      ) : (
        <img src={src} alt={name} onError={() => setFailed(true)} />
      )}
      <button type="button" className="ms-lightbox-close" aria-label="Close" onClick={close}>
        ×
      </button>
    </dialog>
  );
}
