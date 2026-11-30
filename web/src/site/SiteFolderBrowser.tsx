import { useMemo } from "react";
import { FolderBrowser } from "../folders/FolderBrowser";
import { spaceFolders } from "../folders/folders";

/**
 * The folder browser for a site folder: the space's folder (its full path) and what's in it, the
 * folder itself not choosable; gets the chosen folder's path from there.
 */
export function SiteFolderBrowser({
  space,
  onChoose,
  onClose,
}: {
  space: { id: string; folder: string };
  onChoose: (siteFolder: string) => void;
  onClose: () => void;
}) {
  const source = useMemo(() => spaceFolders(space.id, space.folder), [space.id, space.folder]);
  return (
    <FolderBrowser
      source={source}
      choosable={(path) => path !== space.folder}
      onChoose={(path) => onChoose(path.slice(space.folder.length + 1))}
      onClose={onClose}
    />
  );
}
