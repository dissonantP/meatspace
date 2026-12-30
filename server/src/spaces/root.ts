import { dirname, resolve } from "node:path";
import { isMeatspaceHost } from "../agents/off-machine";
import { editSettings, loadSettings } from "../settings";
import { madeFolder } from "./folders";
import type { SpaceStore } from "./store";

/**
 * Admin › General's spaces folder: the spaces root, where Auto (and New git repo, New worktree) folders are
 * made, in settings.json's `spacesRoot` (relative to the config folder). Changing it affects only
 * folders made afterwards: the ones made before never move.
 */
export class SpacesRoot {
  constructor(
    private readonly configDir: string,
    private readonly spaces: SpaceStore,
    private readonly opts: {
      /** `path` as a folder on this machine, if agents may work there (else FolderError). */
      resolveFolder: (path: string) => string;
      /** Called with `all()` after the root changes. */
      onChange: (roots: string[]) => void;
    },
  ) {}

  get(): string {
    return resolve(this.configDir, loadSettings(this.configDir).spacesRoot);
  }

  /** Makes `path` the spaces root: a folder agents on this machine may already work in. */
  set(path: string): string {
    const folder = this.opts.resolveFolder(path);
    editSettings(this.configDir, (raw) => {
      raw.spacesRoot = folder;
    });
    this.opts.onChange(this.all());
    return this.get();
  }

  /**
   * The spaces root and every folder that held the spaces root before and still has a space's
   * folder in it, so agents on this machine can keep working in folders made there.
   */
  all(): string[] {
    const made = this.spaces
      .list()
      .flatMap((space) => {
        const folder = madeFolder(space);
        return folder && isMeatspaceHost(folder.host) ? folder.path : [];
      })
      .map((path) => dirname(path));
    return [...new Set([this.get(), ...made])];
  }
}
