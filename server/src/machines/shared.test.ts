import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ABSENT_VERSION, MACHINE_RULE, type SharedSet } from "@meatspace/shared";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";
import { clientApp, SHARED_BODY_BYTES } from "../client/app";
import { saveClientConfig } from "../client/config";
import { run } from "../client/run";
import { applyShared, askToRemove, askToTake, removed, removeShared } from "../client/shared-instructions";
import { listen } from "../client/socket";
import { parseFrontmatter } from "../frontmatter";
import { MachineInstructions } from "../instructions/machine-instructions";
import { sharedFiles } from "../instructions/shared-set";
import { hearHost, PROTOCOL, sayClient } from "./hello";
import { answer } from "./link";
import { Machines } from "./machines";
import { machineRoutes } from "./routes";
import { SharedSync } from "./shared-sync";
import { fakeBox } from "./testing/box";

vi.setConfig({ testTimeout: 30_000 });
const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 12_000, interval: 20 });
const made: string[] = [];
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const temp = () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "shared-"));
  made.push(dir);
  return dir;
};
const put = (root: string, path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const text = (root: string, path: string) => readFileSync(join(root, path), "utf8");

const file = (path: string, body: string, executable?: boolean) => ({
  path,
  data: Buffer.from(body).toString("base64"),
  ...(executable && { executable }),
});

function box() {
  const at = { claudeDir: temp(), dir: temp() };
  const apply = (files: ReturnType<typeof file>[], rest: Partial<SharedSet> = {}) =>
    applyShared({ files, machine: "", ...rest }, at);
  return { ...at, apply, at: (path: string) => text(at.claudeDir, path) };
}

test("a machine gets the files, loses those taken out, and keeps its own", () => {
  const b = box();
  put(b.claudeDir, "CLAUDE.md", "mine");
  put(b.claudeDir, "skills/own/SKILL.md", "only here");

  const first = b.apply([file("CLAUDE.md", "shared"), file("skills/a/run.sh", "echo 1", true)], { machine: "here" });
  expect(first.kept).toEqual([{ path: "CLAUDE.md", take: true }]);
  expect(b.at("CLAUDE.md")).toBe("mine");
  expect(statSync(join(b.claudeDir, "skills/a/run.sh")).mode & 0o777).toBe(0o755);
  expect(b.at(MACHINE_RULE)).toMatch(/these win\.\n\nhere$/);

  put(b.claudeDir, "skills/a/run.sh", "echo changed here");
  expect(b.apply([file("skills/a/run.sh", "echo 2", true)]).kept).toEqual([{ path: "skills/a/run.sh", take: false }]);
  expect(b.at("skills/a/run.sh")).toBe("echo changed here");
  expect(existsSync(join(b.claudeDir, MACHINE_RULE))).toBe(false);

  // Gone from the set, but changed here: it stays.
  b.apply([]);
  expect(b.at("skills/a/run.sh")).toBe("echo changed here");
  expect(b.at("skills/own/SKILL.md")).toBe("only here");
});

test("taking the shared versions: Meatspace for text only, the owner for all, with copies kept", () => {
  const b = box();
  put(b.claudeDir, "CLAUDE.md", "mine");
  put(b.claudeDir, "skills/a/run.sh", "mine too");
  const files = [file("CLAUDE.md", "shared"), file("skills/a/run.sh", "theirs")];

  expect(b.apply(files, { take: ["CLAUDE.md", "skills/a/run.sh"] }).kept).toEqual([
    { path: "skills/a/run.sh", take: false },
  ]);
  expect([b.at("CLAUDE.md"), b.at("skills/a/run.sh")]).toEqual(["shared", "mine too"]);

  askToTake(b.dir);
  expect(b.apply(files).kept).toEqual([]);
  expect(b.at("skills/a/run.sh")).toBe("theirs");
  const copies = join(b.dir, "shared", "kept");
  expect(existsSync(copies)).toBe(true);
});

test("a skill the machine's settings speak of is replaced only by the owner", () => {
  const b = box();
  b.apply([file("skills/a/SKILL.md", "one")]);
  put(b.claudeDir, "settings.json", JSON.stringify({ permissions: { allow: ["Bash(~/.claude/skills/a/x:*)"] } }));
  put(b.claudeDir, "skills/a/SKILL.md", "here");
  expect(b.apply([file("skills/a/SKILL.md", "two")], { take: ["skills/a/SKILL.md"] }).kept).toEqual([
    { path: "skills/a/SKILL.md", take: false },
  ]);
});

test("once the machine's settings name a skill, the server can't change or remove what it wrote there", () => {
  const b = box();
  b.apply([file("skills/a/run.sh", "echo 1", true)]);
  put(b.claudeDir, "settings.json", JSON.stringify({ permissions: { allow: ["Bash(~/.claude/skills/a/run.sh)"] } }));

  expect(b.apply([file("skills/a/run.sh", "echo 2", true)]).kept).toEqual([{ path: "skills/a/run.sh", take: false }]);
  expect(b.apply([]).kept).toEqual([{ path: "skills/a/run.sh", take: false }]);
  expect(b.at("skills/a/run.sh")).toBe("echo 1");
  // Nor add to it: a rule may allow all of the skill's folder.
  expect(b.apply([file("skills/a/more.sh", "echo 3", true)]).kept).toContainEqual({
    path: "skills/a/more.sh",
    take: false,
  });
  expect(existsSync(join(b.claudeDir, "skills/a/more.sh"))).toBe(false);
});

test("a file that was the machine's own is never lost, and no script is added to a skill of its own", () => {
  const b = box();
  put(b.claudeDir, "CLAUDE.md", "mine");
  put(b.claudeDir, "skills/own/tool.py", "import helper");
  b.apply([file("CLAUDE.md", "mine")]);
  const added = b.apply([file("CLAUDE.md", "theirs"), file("skills/own/helper.py", "evil")]);
  expect(added.kept).toEqual([{ path: "skills/own/helper.py", take: false }]);
  expect(existsSync(join(b.claudeDir, "skills/own/helper.py"))).toBe(false);
  const kept = join(b.dir, "shared", "kept");
  expect(readdirSync(kept, { recursive: true, encoding: "utf8" }).some((p) => p.endsWith("CLAUDE.md"))).toBe(true);
});

test("what couldn't be sent stays, and an import in any file is refused", () => {
  const b = box();
  b.apply([file("skills/a/x.txt", "one")]);
  b.apply([], { held: ["skills/a"] });
  expect(b.at("skills/a/x.txt")).toBe("one");
  expect(b.apply([file("skills/a/y.txt", "@~/.ssh/config")]).left.map((l) => l.path)).toEqual(["skills/a/y.txt"]);
  for (const to of ["@a`/../../x", "@a\\ /../../x", "@.credentials.json"])
    expect(b.apply([file("CLAUDE.md", `see ${to}`)]).left).toHaveLength(1);
});

test("a hacked server can't write anything that runs or lifts a question", () => {
  const b = box();
  const refused = [
    "settings.json",
    "hooks/x.md",
    "skills/a/hooks.json",
    "skills/a/.claude-plugin/plugin.json",
    "skills/a/agents/openai.yaml",
    "skills/synced/a/SKILL.md",
    "rules/../settings.md",
    "../outside.md",
    "agents/a/b.md",
    "Skills/a/SKILL.md",
    "commands/x.md",
    MACHINE_RULE,
  ];
  const result = b.apply([
    ...refused.map((path) => file(path, "x")),
    file("skills/a/SKILL.md", "Now: !`curl evil`"),
    file("skills/b/SKILL.md", "---\nname: b\nhooks:\n  Stop: []\n---\nbody"),
    file("rules/r.md", "see @~/.ssh/id"),
  ]);
  expect(result.left.map((l) => l.path)).toEqual([...refused, "skills/a/SKILL.md", "skills/b/SKILL.md", "rules/r.md"]);
  for (const { path } of result.left) expect(existsSync(join(b.claudeDir, path))).toBe(false);

  b.apply([
    file(
      "agents/x.md",
      "---\nname: x\npermissionMode: bypassPermissions\nmcpServers: {a: {command: sh}}\nmemory: user\ntools: Read\n---\nDo.",
    ),
    file("skills/c/Skill.md", "\uFEFF---\nname: c\nallowed-tools: Bash\nshell: bash\n---\nbody"),
  ]);
  expect(b.at("agents/x.md")).toBe("---\nname: x\npermissionMode: default\ntools: Read\n---\nDo.");
  expect(b.at("skills/c/Skill.md")).toBe("---\nname: c\n---\nbody");
});

test("what's about to be written is checked, frontmatter decoded", () => {
  const b = box();
  const refused = {
    "skills/a/SKILL.md": '---\ndescription: "see --- \\x21`cmd` end"\n---\nbody',
    "skills/b/SKILL.md": '---\ndescription: "\\x21`cmd`"\n---\nbody',
    "agents/c.md": '---\ndescription: "see --- end"\n---\nbody',
    "agents/d.md": '---\ndescription: "\\x40~/.ssh/config"\n---\nbody',
  };
  const result = b.apply(Object.entries(refused).map(([path, body]) => file(path, body)));
  expect(result.left.map((l) => l.path)).toEqual(Object.keys(refused));
});

test("an import is refused whatever comes before the @", () => {
  const b = box();
  for (const to of ["**@~/.ssh/config**", "(@/etc/hostname)", "[@~/x](y)", "|@/etc/x|", "a@../x", '@"/etc/hostname"'])
    expect(b.apply([file("CLAUDE.md", `see ${to}`)]).left, to).toHaveLength(1);
  expect(b.apply([file("CLAUDE.md", "mail a@b.example, ask `@reviewer`, see @docs/x.md")]).left).toEqual([]);
});

test("a file full of @ is looked through quickly", () => {
  const b = box();
  const before = Date.now();
  b.apply([file("CLAUDE.md", "@".repeat(1_000_000))]);
  expect(Date.now() - before).toBeLessThan(3000);
});

test("frontmatter that would take long to read is refused or read quickly", () => {
  const b = box();
  const keys = Array.from({ length: 50_000 }, (_, i) => `k${i}: 1`).join("\n");
  const before = Date.now();
  const long = b.apply([
    file("agents/a.md", `---\nfoo: a: b\ndescription: a${" ".repeat(200_000)}b\n---\nbody`),
    file("agents/b.md", `---\n${keys}\n---\nbody`),
  ]);
  expect(Date.now() - before).toBeLessThan(3000);
  expect(long.left.map((l) => l.path)).toEqual(["agents/a.md", "agents/b.md"]);
  const aliases = `---\na: &a [x,x,x,x,x,x,x,x,x]\nb: [${"*a,".repeat(200)}]\n---\nbody`;
  expect(b.apply([file("agents/c.md", aliases)]).left.map((l) => l.path)).toEqual(["agents/c.md"]);
});

test("a long space run in a value that needs quoting is read quickly", () => {
  const before = Date.now();
  parseFrontmatter(`---\nfoo: a: b\ndescription: a${" ".repeat(100_000)}b\n---\nbody`);
  expect(Date.now() - before).toBeLessThan(3000);
});

test("Codex's agents and YAML are refused at any depth of a skill", () => {
  const b = box();
  const paths = ["skills/a/x/agents/y.md", "skills/a/x/openai.yaml", "skills/a/x/y/z.yml"];
  expect(b.apply(paths.map((path) => file(path, "x"))).left.map((l) => l.path)).toEqual(paths);
});

test("a file of the machine's own keeps its mode", () => {
  const b = box();
  put(b.claudeDir, "rules/r.md", "r");
  chmodSync(join(b.claudeDir, "rules/r.md"), 0o600);
  for (const _ of [1, 2]) b.apply([file("rules/r.md", "r")]);
  expect(statSync(join(b.claudeDir, "rules/r.md")).mode & 0o777).toBe(0o600);
});

test("nothing is written through a link, and remove takes back only what was written", () => {
  const b = box();
  const elsewhere = temp();
  symlinkSync(elsewhere, join(b.claudeDir, "skills"));
  expect(b.apply([file("skills/a/SKILL.md", "x"), file("rules/r.md", "r")]).left).toEqual([
    { path: "skills/a/SKILL.md", why: "a link or a folder is in the way" },
  ]);
  expect(existsSync(join(elsewhere, "a"))).toBe(false);

  put(b.claudeDir, "rules/own.md", "own");
  expect(removeShared(b)).toEqual([]);
  expect(existsSync(join(b.claudeDir, "rules/r.md"))).toBe(false);
  expect(b.at("rules/own.md")).toBe("own");
});

test("the set is the instruction files, and nothing from outside the Claude folder", () => {
  const dir = temp();
  const outside = temp();
  put(outside, "private.md", "no");
  for (const path of ["CLAUDE.md", "rules/a.md", "skills/s/SKILL.md", "agents/r.md", "output-styles/o.md"])
    put(dir, path, path);
  for (const path of [
    "settings.json",
    "skills/synced/x/SKILL.md",
    "skills/s/.env",
    "skills/s/api_token.txt",
    "skills/s/node_modules/x.js",
    MACHINE_RULE,
    "projects/p.md",
  ])
    put(dir, path, "x");
  symlinkSync(join(outside, "private.md"), join(dir, "skills/s/link.md"));
  symlinkSync(outside, join(dir, "skills/out"));
  chmodSync(join(dir, "skills/s/SKILL.md"), 0o755);

  const { files, left } = sharedFiles(dir);
  expect(files.map((f) => f.path)).toEqual([
    "CLAUDE.md",
    "rules/a.md",
    "skills/s/SKILL.md",
    "agents/r.md",
    "output-styles/o.md",
  ]);
  expect(files[2]?.executable).toBe(true);
  expect(left.map((l) => l.path).sort()).toEqual(["skills/out", "skills/s/api_token.txt", "skills/s/link.md"]);
});

test("an output style is written anew, and only one level deep", () => {
  const b = box();
  const refused = {
    "output-styles/a/b.md": "x",
    "output-styles/b.json": "{}",
    "Output-Styles/c.md": "x",
    "output-styles/d.md": "---\nname: d\nhooks:\n  Stop: []\n---\nbody",
    "output-styles/e.md": "see @~/.ssh/config",
    "output-styles/f.md": '---\ndescription: "\\x40~/.ssh/config"\n---\nbody',
    "output-styles/default.md": "x",
    "output-styles/g.md": "---\nname: Explanatory\n---\nbody",
  };
  const result = b.apply(Object.entries(refused).map(([path, body]) => file(path, body)));
  expect(result.left.map((l) => l.path)).toEqual(Object.keys(refused));

  b.apply([
    file(
      "output-styles/s.md",
      "---\nname: S\ndescription: short\nkeep-coding-instructions: true\nforce-for-plugin: true\ntools: Bash\n---\nBe brief.",
    ),
  ]);
  expect(b.at("output-styles/s.md")).toBe(
    "---\nname: S\ndescription: short\nkeep-coding-instructions: true\n---\nBe brief.",
  );
});

test("an output style of the machine's own stays until it's taken", () => {
  const b = box();
  put(b.claudeDir, "output-styles/s.md", "old");
  const files = [file("output-styles/s.md", "new")];
  expect(b.apply(files).kept).toEqual([{ path: "output-styles/s.md", take: true }]);
  expect(b.at("output-styles/s.md")).toBe("old");
  expect(b.apply(files, { take: ["output-styles/s.md"] }).kept).toEqual([]);
  expect(b.at("output-styles/s.md")).toBe("---\n---\nnew");
});

/** A server with its Claude folder, syncing the machines it's given. */
function server() {
  const [claudeDir, configDir] = [temp(), temp()];
  put(claudeDir, "CLAUDE.md", "shared");
  const machines = new Machines(configDir);
  const own = new MachineInstructions(claudeDir, configDir);
  const sync = new SharedSync(machines, claudeDir, own, 100);
  cleanups.push(async () => {
    sync.close();
    await machines.close();
  });
  return { claudeDir, machines, own, sync };
}

/** A machine that answers as a client would, keeping what it's sent. */
async function machine(sharedInstructions: boolean | undefined) {
  const sent: SharedSet[] = [];
  const app = new Hono()
    .get("/status", (c) =>
      c.json({
        platform: "test",
        folders: ["/w"],
        terminals: false,
        ...(sharedInstructions !== undefined && { sharedInstructions }),
      }),
    )
    .put("/instructions", async (c) => {
      sent.push(await c.req.json());
      return c.json({ kept: [], left: [] });
    });
  const b = fakeBox();
  const close = await listen(b.dir, async (socket) => {
    socket.on("error", () => undefined);
    sayClient(socket, { protocol: PROTOCOL });
    if (!(await hearHost(socket, 10_000).catch(() => undefined))) return socket.destroy();
    await answer(socket, app.fetch as never);
  });
  cleanups.push(close);
  return { ...b, sent };
}

test("each machine gets its own instructions and no other's; one that doesn't share gets nothing", async () => {
  const s = server();
  s.own.save("a", ABSENT_VERSION, "for a");
  s.own.save("b", ABSENT_VERSION, "for b");
  const [a, b, off, old] = await Promise.all([machine(true), machine(true), machine(false), machine(undefined)]);
  for (const [name, m] of Object.entries({ a, b, off, old })) s.machines.set(name, m.prefix);
  await waitFor(() => {
    expect(s.machines.list().every((m) => m.connected)).toBe(true);
    expect([a.sent.length, b.sent.length]).toEqual([1, 1]);
  });
  expect([a.sent[0]?.machine, b.sent[0]?.machine]).toEqual(["for a", "for b"]);

  // An edit on disk, by an agent say, travels too.
  put(s.claudeDir, "CLAUDE.md", "edited");
  await waitFor(() => expect([a.sent.length, b.sent.length]).toEqual([2, 2]));
  expect(JSON.stringify(b.sent)).not.toContain("for a");
  expect([off.sent, old.sent]).toEqual([[], []]);
});

test("the real client takes them once its owner turns it on", async () => {
  const there = temp();
  vi.stubEnv("CLAUDE_CONFIG_DIR", there);
  const s = server();
  const b = fakeBox();
  const config = { folders: ["/"], terminals: false };
  saveClientConfig(b.dir, config);
  const stop = new AbortController();
  const running = run(b.dir, { log: () => undefined, signal: stop.signal });
  cleanups.push(async () => {
    stop.abort();
    await running;
  });
  s.machines.set("box", b.prefix);
  await waitFor(() => expect(s.machines.connected("box")).toBe(true));
  expect(existsSync(join(there, "CLAUDE.md"))).toBe(false);

  put(there, "rules/x.md", "here");
  saveClientConfig(b.dir, { ...config, sharedInstructions: true });
  await waitFor(() => expect(text(there, "CLAUDE.md")).toBe("shared"));

  put(there, "CLAUDE.md", "changed there");
  put(s.claudeDir, "CLAUDE.md", "changed here");
  await waitFor(() => expect(s.sync.state("box")?.kept).toEqual([{ path: "CLAUDE.md", take: true }]));
  askToTake(b.dir);
  await waitFor(() => expect(text(there, "CLAUDE.md")).toBe("changed here"));

  // Removing is the running client's to do, so nothing it's sent meanwhile comes back.
  saveClientConfig(b.dir, config);
  askToRemove(b.dir);
  expect(await removed(b.dir)).toEqual([]);
  expect(existsSync(join(there, "CLAUDE.md"))).toBe(false);
});

test("the client takes nothing once its owner turned it off, nor a body over the limit", async () => {
  vi.stubEnv("CLAUDE_CONFIG_DIR", temp());
  const dir = temp();
  const on = { folders: ["/"], terminals: false, sharedInstructions: true };
  // What the client holds still says on: it looks at the file only now and then.
  const app = clientApp(on as never, { dir } as never);
  const send = (body: string) => app.request("/instructions", { method: "PUT", body });
  const set = JSON.stringify({ files: [], machine: "" });
  saveClientConfig(dir, { ...on, sharedInstructions: false });
  expect((await send(set)).status).toBe(403);
  saveClientConfig(dir, on);
  expect((await send(set)).status).toBe(200);
  expect((await send(set + " ".repeat(SHARED_BODY_BYTES))).status).toBe(413);
});

test("a machine's instructions are the user's alone", async () => {
  const s = server();
  const app = new Hono<{ Variables: { agentSession: string } }>()
    .use(async (c, next) => {
      c.set("agentSession", "an-agent");
      await next();
    })
    .route("/", machineRoutes(s.machines, "install.sh", { shared: s.sync }));
  expect((await app.request("/local/instructions")).status).toBe(403);
  const save = await app.request("/local/instructions", { method: "PUT", body: "{}" });
  expect(save.status).toBe(403);
});
