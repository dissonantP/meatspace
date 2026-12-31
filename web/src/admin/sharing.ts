import {
  HIDDEN_NAME,
  SECRET_NAME,
  SECRET_NAMED,
  SHARED_TYPES,
  type SharedItem,
  type SharedState,
  type SharedType,
  Sharing,
} from "@meatspace/shared";
import { usePolled } from "../usePolled";

/** How often what waits and how the machines stand is read again on its page. */
export const SHARING_POLL_MS = { page: 5000 };

const parse = (body: unknown) => Sharing.parse(body);

/** What's shared with the other machines, kept up to date; undefined until it loads. */
export const useSharing = (everyMs: number) => usePolled("/api/sharing", parse, everyMs);

export type Machine = Sharing["machines"][number];

const SINGULAR: Record<SharedType, string> = {
  instructions: "Instructions",
  skills: "Skill",
  roles: "Role",
  styles: "Output style",
  workflows: "Workflow",
  hooks: "Hook",
};

export const typeName = (type: SharedType) => SINGULAR[type];

/** What the one setting for "needs your OK" can be: the types each of its choices has wait. */
export const OK_CHOICES = [
  { value: "code", label: "Hooks and workflows", types: SHARED_TYPES.filter((t) => t.runsCode).map((t) => t.id) },
  { value: "all", label: "Everything", types: SHARED_TYPES.map((t) => t.id) },
  { value: "none", label: "Nothing", types: [] },
] as const satisfies readonly { value: string; label: string; types: readonly SharedType[] }[];

/** The types that wait for the user's OK, and the choice that is exactly those, if one is. */
export function okChoice(reviewed: Sharing["reviewed"]) {
  const types = SHARED_TYPES.filter((t) => reviewed[t.id] ?? t.runsCode);
  const ids: SharedType[] = types.map((t) => t.id);
  const match = OK_CHOICES.find(
    (c) => c.types.length === ids.length && ids.every((id) => (c.types as readonly SharedType[]).includes(id)),
  );
  return { ids, value: match?.value ?? "some", some: `Some types: ${types.map((t) => t.label).join(", ")}` };
}

/** Where an item's files are, to match what a machine says of a path. */
export function pathsOf({ type, name }: SharedItem): (path: string) => boolean {
  if (type === "skills" || type === "hooks") return (path) => path.startsWith(`skills/${name}/`);
  const file = {
    instructions: name,
    roles: `agents/${name}.md`,
    styles: `output-styles/${name}.md`,
    workflows: `workflows/${name}.js`,
  }[type];
  return (path) => path === file;
}

/** Which file of an item wasn't sent, and why. */
function notCopied({ path, why }: { path: string; why: string }): string {
  const parts = path.split("/");
  const hidden = why === HIDDEN_NAME && parts.find((p) => p.startsWith("."));
  if (hidden) return `Not copied: ${hidden} is a hidden file`;
  if (why !== SECRET_NAMED) return `Not copied: ${parts.at(-1)}: ${why}`;
  const part = parts.find((p) => SECRET_NAME.test(p)) ?? path;
  return `Not copied: ${part}: its name suggests it holds a secret`;
}

/** How an item ticked for a machine is there, where that isn't simply "copied": a few words, and why. */
export function onMachine(
  item: SharedItem,
  machine: Machine,
): { word: string; why?: string; bad?: boolean; there?: boolean } | undefined {
  if (item.off.includes(machine.name)) return undefined;
  const runs = SHARED_TYPES.some((t) => t.id === item.type && t.runsCode);
  if (
    machine.sharedInstructions === false ||
    (runs && (machine.sharedCode === false || (machine.connected && machine.sharedCode !== true)))
  )
    return { word: "copying is off" };
  const state: SharedState | undefined = machine.state;
  const here = pathsOf(item);
  const hook = item.type === "hooks" ? state?.hooks?.find((h) => h.name === item.name) : undefined;
  const left = state?.left?.find((l) => here(l.path));
  const own = item.own.includes(machine.name) || state?.kept?.some((k) => here(k.path));
  if (hook?.broken) {
    // One that's broken may not have got there at all.
    const there = !!state?.at && item.waiting !== "new" && !left && !own && !hook.broken.endsWith("isn't there");
    const why = `${there ? "Copied, but can't run there" : "Not copied"}: ${hook.broken}`;
    return { word: "broken", why, bad: true, there };
  }
  if (left) return { word: "held back", why: notCopied(left), bad: true };
  if (own) return { word: "keeps its own", why: "It has its own version, kept as it is." };
  if (hook) return { word: hook.tested ? "tested" : "checked", why: hook.tested ? undefined : "Checked, not run." };
  return undefined;
}
