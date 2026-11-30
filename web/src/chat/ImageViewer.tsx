import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fileUrl } from "../files/docs";
import { ImageLinksContext } from "../ui/imageLinks";
import { imagePathIn } from "./imagePaths";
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
  if (failed) return null;
  return (
    <button type="button" className="ms-thumb" title={name} aria-label={`Open ${name}`} onClick={onOpen}>
      <img src={fileUrl(space, path)} alt="" loading="lazy" onError={() => setFailed(true)} />
    </button>
  );
}

/**
 * Lets the chat's images open in a pop-up: gives what's below it `useImageLinks`, and shows the image
 * opened over it. `folder` is the space's folder, to read an absolute path against.
 */
export function ImageViewer({ space, folder, children }: { space: string; folder?: string; children: ReactNode }) {
  const [shown, setShown] = useState<string>();
  const links = useMemo(
    () => ({ space, pathOf: (raw: string) => imagePathIn(folder, raw), open: setShown }),
    [space, folder],
  );
  return (
    <ImageLinksContext.Provider value={links}>
      {children}
      {shown && <Lightbox key={shown} space={space} path={shown} onClose={() => setShown(undefined)} />}
    </ImageLinksContext.Provider>
  );
}

/** The image full size over the page; Esc, a tap anywhere or Close closes it. One that can't be read says so, quietly. */
function Lightbox({ space, path, onClose }: { space: string; path: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  const name = path.split("/").at(-1) ?? path;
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
        <img src={fileUrl(space, path)} alt={name} onError={() => setFailed(true)} />
      )}
      <button type="button" className="ms-lightbox-close" aria-label="Close" onClick={close}>
        ×
      </button>
    </dialog>
  );
}
