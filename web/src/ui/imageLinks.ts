import { createContext, useContext } from "react";

/** What turns an image path (or a path to any other file) in an agent's text into something that opens the image (chat/ImageViewer.tsx provides it). */
export type ImageLinks = {
  /** The space the images are in. */
  space: string;
  /** The path from the space's folder of the image `raw` names; undefined if it isn't one the space's folder has. */
  pathOf(raw: string): string | undefined;
  /** Shows the image at `path`; with `src`, that picture of it instead of the file. */
  open(path: string, src?: string): void;
  /** The path from the space's folder of the existing non-image file `raw` names, line number dropped; undefined if none is known to exist (yet). */
  fileOf(raw: string): string | undefined;
  /** Opens the file in the Files tab. */
  openFile(path: string): void;
  /** Checks which of the paths in some text exist, so `fileOf` knows them. */
  check(raws: string[]): void;
};

export const ImageLinksContext = createContext<ImageLinks | undefined>(undefined);
export const useImageLinks = () => useContext(ImageLinksContext);
