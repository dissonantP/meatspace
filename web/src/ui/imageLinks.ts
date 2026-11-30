import { createContext, useContext } from "react";

/** What turns an image path in an agent's text into something that opens the image (chat/ImageViewer.tsx provides it). */
export type ImageLinks = {
  /** The space the images are in. */
  space: string;
  /** The path from the space's folder of the image `raw` names; undefined if it isn't one the space's folder has. */
  pathOf(raw: string): string | undefined;
  open(path: string): void;
};

export const ImageLinksContext = createContext<ImageLinks | undefined>(undefined);
export const useImageLinks = () => useContext(ImageLinksContext);
