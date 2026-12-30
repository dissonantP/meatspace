import { createHash } from "node:crypto";
import { hookFolders, itemOf, SHARED_TYPES, type SharedType } from "@meatspace/shared";

const ONE: Record<SharedType, string> = {
  instructions: "instructions file",
  skills: "skill",
  roles: "role",
  styles: "output style",
  workflows: "workflow",
  hooks: "hook",
};

export const kind = (type: SharedType) => ONE[type];

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "a", "a and b", "a, b and c". */
export const listed = (all: string[]) =>
  all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The plural names of the types, as said in a sentence. */
export const typeNames = (types: Iterable<SharedType>) =>
  listed([...new Set(types)].map((type) => SHARED_TYPES.find((t) => t.id === type)?.label.toLowerCase() ?? type));

/** The items the paths belong to, each once. */
export function itemsAt(paths: readonly string[], sent: ReadonlySet<string>) {
  const hooks = hookFolders(sent);
  return [...new Map(paths.map((path) => itemOf(path, hooks)).map((item) => [item.id, item])).values()];
}

/** The output style “brief”. */
export const named = ({ type, name }: { type: SharedType; name: string }) =>
  type === "instructions" ? name : `the ${ONE[type]} “${name}”`;

export const versionOf = (...what: unknown[]) =>
  createHash("sha256").update(JSON.stringify(what)).digest("hex").slice(0, 12);
