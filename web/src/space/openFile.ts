import { createContext } from "react";

/** Opens a file of a space's folder in its Files tab, beside the chat if there's room (SpaceView provides it). */
export const OpenFileContext = createContext<(space: string, path: string) => void>(() => undefined);
