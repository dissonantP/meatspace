import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  HOOK_CONFIG,
  type HookCheck,
  type HookHandler,
  hookConfig,
  hookFolders,
  type SharedResult,
  type SharedSet,
} from "@meatspace/shared";
import { writeJsonFile } from "../json-file";

// Whether a shared hook can run on this machine, without running it; and, for one that comes with a test of its own,
// what that says. A hook that can't run doesn't block in Claude Code, so it has to be seen.

const TEST = "scripts/test";
const TEST_MS = 10_000;
const INTERPRETERS = /^(sh|bash|zsh|dash|python3?|node|ruby|perl)$/;

/** Runs a program with nothing of this client's environment; what it said, and whether it ended well. */
const run = (program: string, args: string[], env: Record<string, string> = {}) =>
  new Promise<{ ok: boolean; said: string }>((done) => {
    execFile(
      program,
      args,
      {
        env: { PATH: process.env.PATH ?? "", HOME: homedir(), ...env },
        cwd: homedir(),
        timeout: TEST_MS,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024,
      },
      (error, out, err) => done({ ok: !error, said: `${out}${err}`.trim().split("\n").at(-1) ?? "" }),
    );
  });

/** Whether a shell would find something to run by this name, one of its own words included. */
const found = async (word: string) => (await run("sh", ["-c", 'command -v -- "$1"', "sh", word])).ok;

/** The word as the shell would have it, as far as that can be told without running anything. */
const expanded = (word: string, root: string) =>
  word
    .replace(/["']/g, "")
    .replace(/\$\{CLAUDE_PLUGIN_ROOT\}|\$CLAUDE_PLUGIN_ROOT/g, root)
    .replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());

function interpreterOf(file: string): string | undefined {
  const head = Buffer.alloc(256);
  const at = openSync(file, "r");
  try {
    readSync(at, head, 0, head.length, 0);
  } finally {
    closeSync(at);
  }
  const line = /^#!\s*(.*)/.exec(head.toString("utf8"))?.[1]?.trim().split(/\s+/);
  if (!line) return undefined;
  return line[0]?.endsWith("/env") ? line.find((word, i) => i > 0 && !word.startsWith("-")) : line[0];
}

/** Why the handler's program can't run here; nothing if it looks as if it can. */
async function handlerFault({ command, args }: HookHandler, root: string): Promise<string | undefined> {
  // With `args` there's no shell: the command is the program.
  if (!args && !(await run("sh", ["-n", "-c", command])).ok) return "a command doesn't parse here";
  for (const [named] of [command, ...(args ?? [])].join(" ").matchAll(/\$\{?CLAUDE_PLUGIN_ROOT\}?[^\s"';|&)]*/g))
    if (!existsSync(expanded(named, root))) return `${named} isn't there`;
  const words = args ? [command, ...args] : command.trim().split(/\s+/);
  while (!args && /^\w+=/.test(words[0] ?? "")) words.shift();
  const program = expanded(words[0] ?? "", root);
  // What a variable or a substitution makes of it can't be told.
  if (!program || /[$`(]/.test(program)) return undefined;
  if (!program.includes("/")) {
    if (!(await found(program))) return `${program} isn't installed`;
  } else {
    if (!existsSync(program)) return `${program} isn't there`;
    try {
      accessSync(program, constants.X_OK);
    } catch {
      return `${program} can't be run: it isn't executable`;
    }
    const interpreter = interpreterOf(program);
    if (interpreter && !(await found(interpreter))) return `${interpreter} isn't installed`;
  }
  if (!INTERPRETERS.test(program.slice(program.lastIndexOf("/") + 1))) return undefined;
  const script = words.slice(1).find((word) => !word.startsWith("-"));
  // Only for a script that's named by where it is: the word after -c is code.
  if (!script || words[1] === "-c" || words[1] === "-e") return undefined;
  const at = expanded(script, root);
  return at.startsWith("/") && !existsSync(at) ? `${at} isn't there` : undefined;
}

function switchedOff(claudeDir: string): boolean {
  try {
    return JSON.parse(readFileSync(join(claudeDir, "settings.json"), "utf8")).disableAllHooks === true;
  } catch {
    return false;
  }
}

/** What each hook's test said, and of which files. */
type Results = Record<string, { of: string; found: HookCheck }>;
type Test = { results: Results; of: string };

/** Checks the hook in `claudeDir/folder`; with `test`, its own test is run, which its approval covered. */
export async function checkHook(claudeDir: string, folder: string, test?: Test): Promise<HookCheck> {
  const name = folder.slice(folder.lastIndexOf("/") + 1);
  const root = join(claudeDir, folder);
  if (switchedOff(claudeDir)) return { name, broken: "hooks are switched off in this machine's settings.json" };
  let config: ReturnType<typeof hookConfig>;
  try {
    config = hookConfig(readFileSync(join(root, HOOK_CONFIG), "utf8"));
  } catch {
    return { name, broken: "its hooks.json isn't there" };
  }
  if ("why" in config) return { name, broken: config.why };
  for (const handler of config.handlers) {
    const broken = await handlerFault(handler, root);
    if (broken) return { name, broken: broken.slice(0, 500) };
  }
  const own = join(root, TEST);
  if (!test || !existsSync(own)) return { name };
  const before = test.results[folder];
  if (before?.of === test.of) return before.found;
  const { ok, said } = await run(own, [], { CLAUDE_PLUGIN_ROOT: root });
  const found = { name, tested: true, ...(!ok && { broken: `its test fails: ${said}`.slice(0, 500) }) };
  test.results[folder] = { of: test.of, found };
  return found;
}

/**
 * Checks each hook of the set as this machine now has it. A test is run only where all of the hook is as it was sent,
 * and again only once that changes; `dir`, the client's own folder, keeps what it said.
 */
export async function checkHooks(
  claudeDir: string,
  dir: string,
  set: SharedSet,
  { kept, left }: SharedResult,
): Promise<HookCheck[]> {
  const file = join(dir, "shared", "tests.json");
  const results: Results = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Results) : {};
  const folders = [...hookFolders(set.files.map((f) => f.path))];
  const has = (items: { path: string }[], folder: string) => items.some((i) => i.path.startsWith(`${folder}/`));
  const sentAs = (folder: string) =>
    createHash("sha256")
      .update(JSON.stringify(set.files.filter((f) => f.path.startsWith(`${folder}/`))))
      .digest("hex");
  const found = await Promise.all(
    folders
      .filter((folder) => !has(left, folder))
      .map((folder) => checkHook(claudeDir, folder, has(kept, folder) ? undefined : { results, of: sentAs(folder) })),
  );
  if (Object.keys(results).length) {
    mkdirSync(join(dir, "shared"), { recursive: true, mode: 0o700 });
    writeJsonFile(file, results);
  }
  return found;
}
