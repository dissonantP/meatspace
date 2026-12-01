import { FILES_START, type FilesPlace } from "../route";

const KEY = "meatspace.filesPlace";

function all(): Record<string, FilesPlace> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, FilesPlace>;
  } catch {
    return {};
  }
}

/** Whether this is the place the Files tab opens at, which is also what a URL without a place means. */
export const isFilesStart = (p: FilesPlace) => p.view === FILES_START.view && !("file" in p && p.file);

/** Where the space's Files tab was left on this browser. */
export function loadFilesPlace(spaceId: string): FilesPlace | undefined {
  const p = all()[spaceId];
  return p && typeof p.view === "string" ? p : undefined;
}

export function saveFilesPlace(spaceId: string, place: FilesPlace) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...all(), [spaceId]: place }));
  } catch {
    // Storage unavailable: it just isn't remembered.
  }
}
