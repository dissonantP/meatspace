import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import {
  ABSENT_VERSION,
  HOOK_CONFIG,
  HOOK_MANIFEST,
  hookConfig,
  notShared,
  plainPath,
  type SettingsHook,
} from "@meatspace/shared";
import { BadSettingsError, ExistsError, NotFoundError, read, save } from "./store";

// The hooks in Meatspace's own settings.json, which aren't shared: listed, and moved into a folder that is on the
// user's word.

const SETTINGS = "settings.json";

type Handler = { type?: string; command?: string; args?: string[] } & Record<string, unknown>;
type Group = { matcher?: string; hooks?: Handler[] };
type Settings = { hooks?: Record<string, Group[]> } & Record<string, unknown>;

function settings(claudeDir: string): { version: string; data: Settings } {
  const file = read(claudeDir, SETTINGS, { mayBeAbsent: true });
  if (file.version === ABSENT_VERSION) return { version: file.version, data: {} };
  try {
    const data: unknown = JSON.parse(file.body);
    if (data && typeof data === "object") return { version: file.version, data: data as Settings };
  } catch {
    // Said below.
  }
  throw new BadSettingsError(`${SETTINGS} isn't a JSON object`);
}

/** The same program is one hook, wherever it's registered. */
const idOf = ({ type, command, args }: Handler) =>
  createHash("sha256")
    .update(JSON.stringify([type, command, args]))
    .digest("hex")
    .slice(0, 16);

type Found = { handler: Handler; registered: { event: string; matcher?: string | undefined; handler: Handler }[] };

function handlers(data: Settings): Map<string, Found> {
  const found = new Map<string, Found>();
  for (const [event, groups] of Object.entries(data.hooks ?? {}))
    for (const { matcher, hooks } of Array.isArray(groups) ? groups.filter(Boolean) : [])
      for (const handler of Array.isArray(hooks) ? hooks : []) {
        const id = idOf(handler);
        const hook = found.get(id) ?? { handler, registered: [] };
        hook.registered.push({ event, matcher, handler });
        found.set(id, hook);
      }
  return found;
}

/** A path into the Claude folder, however a command writes it. */
const inClaude = (claudeDir: string) => {
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const roots = [
    "~/\\.claude",
    "\\$HOME/\\.claude",
    "\\$\\{HOME\\}/\\.claude",
    "\\$CLAUDE_CONFIG_DIR",
    "\\$\\{CLAUDE_CONFIG_DIR\\}",
    escaped(join(homedir(), ".claude")),
    escaped(claudeDir),
  ];
  return new RegExp(`(?:${roots.join("|")})/([\\w./-]+)`, "g");
};

const SCRIPT = /\.(sh|bash|py|js|mjs|cjs|ts|rb|pl)$/;

/** The command as it'd be in a folder of its own, and the files it'd take along; or why it can't be moved. */
function moved(claudeDir: string, { type, command, args }: Handler) {
  if (type !== "command" || !command) return { why: "only command hooks can be shared" };
  /** Where each file goes, by where it is. */
  const files = new Map<string, string>();
  let why: string | undefined;
  const root = realpathSync(claudeDir);
  const rewritten = [command, ...(args ?? [])].map((word) =>
    word.replace(inClaude(claudeDir), (all, path: string, at: number) => {
      // In single quotes the variable that replaces it wouldn't be read.
      if (!args && word.slice(0, at).split("'").length % 2 === 0) why = `${all} is in single quotes`;
      try {
        const real = realpathSync(join(claudeDir, path));
        const inside = relative(root, real);
        const stat = statSync(real);
        // Only a script goes along: a log or the settings a command also names would be sent to every machine.
        if (inside.startsWith("..") || !plainPath(inside.split(sep).join("/")))
          why = `${all} isn't a file that's shared`;
        else if (!stat.isFile()) why = `${all} is a folder`;
        else if (!SCRIPT.test(path) && !(stat.mode & 0o111)) why = `${all} isn't a script`;
        else if (/>\s*["']?$/.test(word.slice(0, at))) why = `the command writes to ${all}`;
        const to = `scripts/${basename(path)}`;
        if ([...files].some(([from, taken]) => taken === to && from !== real))
          why = `two of its files are named ${basename(path)}`;
        files.set(real, to);
        return `\${CLAUDE_PLUGIN_ROOT}/${to}`;
      } catch {
        why = `${all} isn't there`;
        return all;
      }
    }),
  );
  const [first = "", ...rest] = rewritten;
  if (!why && /\.claude\b|CLAUDE_CONFIG_DIR/.test(rewritten.join(" ")))
    why = "it names the Claude folder in a way that can't be moved";
  return why ? { why } : { command: first, ...(args && { args: rest }), files };
}

/** What a hook would be called: by its script, if it has one. */
const nameFor = (command: string) =>
  /([\w-]+)\.(?:sh|py|js|mjs|ts|rb)\b/.exec(command)?.[1]?.toLowerCase().replaceAll("_", "-") ?? "";

export function settingsHooks(claudeDir: string): SettingsHook[] {
  return [...handlers(settings(claudeDir).data)].map(([id, { handler, registered }]) => {
    const command = [handler.command ?? String(handler.type), ...(handler.args ?? [])].join(" ");
    const { why } = moved(claudeDir, handler);
    return {
      id,
      command,
      name: nameFor(command),
      events: [...new Set(registered.map((r) => (r.matcher ? `${r.event} (${r.matcher})` : r.event)))],
      ...(why && { why }),
    };
  });
}

/**
 * Moves a hook out of settings.json into `skills/<name>/`, where it's shared: the same events and command, with the
 * files of the Claude folder it names copied along. It's in one place or the other, never both, so it can't run twice.
 */
export function moveHook(claudeDir: string, id: string, name: string) {
  const { version, data } = settings(claudeDir);
  const hook = handlers(data).get(id);
  if (!hook) throw new NotFoundError("that hook isn't in settings.json any more");
  const result = moved(claudeDir, hook.handler);
  if ("why" in result) throw new BadSettingsError(`it can't be moved: ${result.why}`);
  const refused = notShared(`skills/${name}/${HOOK_MANIFEST}`, new Set([`skills/${name}`]));
  if (refused) throw new BadSettingsError(`it can't be named ${name}: ${refused}`);
  const folder = join(claudeDir, "skills", name);
  if (existsSync(folder)) throw new ExistsError(`There's already a skill or hook named ${name}`);

  const config: Record<string, unknown[]> = {};
  for (const { event, matcher, handler } of hook.registered) {
    config[event] ??= [];
    const { command, args } = result;
    config[event].push({
      ...(matcher !== undefined && { matcher }),
      hooks: [{ ...handler, command, ...(args && { args }) }],
    });
  }
  // Kept whole here, keys unknown to Meatspace too; another machine's client passes on what it knows.
  const text = `${JSON.stringify({ hooks: config }, null, 2)}\n`;
  const written = hookConfig(text);
  if ("why" in written) throw new BadSettingsError(`it can't be moved: ${written.why}`);
  try {
    const put = (path: string, body: string | Buffer, mode = 0o644) => {
      mkdirSync(join(folder, path, ".."), { recursive: true });
      writeFileSync(join(folder, path), body);
      chmodSync(join(folder, path), mode);
    };
    put(HOOK_MANIFEST, `${JSON.stringify({ name }, null, 2)}\n`);
    put(HOOK_CONFIG, text);
    for (const [from, to] of result.files) put(to, readFileSync(from), statSync(from).mode & 0o777);

    const moving = new Set(hook.registered.map((r) => r.handler));
    for (const [event, groups] of Object.entries(data.hooks ?? {})) {
      if (!Array.isArray(groups)) continue;
      const left = groups
        .filter(Boolean)
        .map((group) => ({ ...group, hooks: group.hooks?.filter((h) => !moving.has(h)) }))
        .filter((group) => group.hooks?.length);
      if (left.length) (data.hooks as Record<string, Group[]>)[event] = left;
      else delete data.hooks?.[event];
    }
    save(claudeDir, SETTINGS, version, `${JSON.stringify(data, null, 2)}\n`);
  } catch (e) {
    // Still in settings.json, so not here as well.
    rmSync(folder, { recursive: true, force: true });
    throw e;
  }
}
