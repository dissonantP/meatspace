import type { LinkOfferItem, SharedFile } from "@meatspace/shared";
import { sharedFiles } from "../instructions/shared-set";
import { hashOf, items } from "../instructions/sharing";

const UNREADABLE = "it can't be read";

/**
 * This Meatspace's own items, as the other end of a link may take them: those the link was given, one by one, as they
 * are now. Never one taken from another, as two would follow each other.
 */
export class Offering {
  constructor(
    private readonly claudeDir: string,
    /** The items that follow another Meatspace's. */
    private readonly taken: () => ReadonlySet<string>,
  ) {}

  /** All there is to give. */
  own() {
    const taken = this.taken();
    return [...this.look().found.values()]
      .filter(({ id }) => !taken.has(id))
      .map(({ id, type, name }) => ({ id, type, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  offer(ids: readonly string[]): LinkOfferItem[] {
    const { found, left } = this.look();
    const taken = this.taken();
    return ids.flatMap((id): LinkOfferItem[] => {
      const item = found.get(id);
      const missed = left.filter((l) => isOf(id, l.path));
      // One that can't be read just now isn't offered, nor said to be gone, which leaves it as it is there.
      if (taken.has(id) || missed.some((l) => !item || l.why === UNREADABLE)) return [];
      if (item) return [{ id, type: item.type, name: item.name, hash: hashOf(item) }];
      const [type, ...name] = id.split(":");
      return [{ id, type: type as LinkOfferItem["type"], name: name.join(":"), gone: true }];
    });
  }

  files(id: string): SharedFile[] | undefined {
    return this.taken().has(id) ? undefined : this.look().found.get(id)?.files;
  }

  private look() {
    const { files, left } = sharedFiles(this.claudeDir);
    return { found: items(files), left };
  }
}

/** Whether the path, which may be a folder, is of the item or holds it. */
export function isOf(id: string, path: string): boolean {
  const [type, ...rest] = id.split(":");
  const name = rest.join(":");
  const at = {
    instructions: name,
    skills: `skills/${name}`,
    hooks: `skills/${name}`,
    roles: `agents/${name}.md`,
    styles: `output-styles/${name}.md`,
    workflows: `workflows/${name}.js`,
  }[type ?? ""];
  return !!at && (path === at || path.startsWith(`${at}/`) || at.startsWith(`${path}/`));
}
