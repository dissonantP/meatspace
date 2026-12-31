import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  ABSENT_VERSION,
  DescribedFile,
  InstructionFile,
  OutputStyleList,
  SkillFiles,
  SkillSummary,
} from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { expect, test } from "vitest";
import { makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { SkillOverridesSetting } from "./overrides";
import { BadPathError } from "./store";

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);

function makeServer() {
  const deps = makeTestAgents();
  const app = createApp({ auth, ...deps, terminals: new FakeTerminalBackend() });
  const call = (path: string, init: Omit<RequestInit, "body"> & { body?: unknown } = {}) =>
    app.request(`/api${path}`, {
      ...init,
      headers: { cookie, "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const file = async (path: string) => InstructionFile.parse(await (await call(path)).json());
  const save = (path: string, version: string, body: string) =>
    call(path, { method: "PUT", body: { body }, headers: { "if-match": version } });
  const claude = deps.instructions.claudeDir;
  const skills = deps.instructions.skillsDir;
  return { ...deps, app, call, file, save, claude, skills };
}

/** A skill folder written straight to disk. */
function writeSkill(skills: string, name: string, files: Record<string, string | Buffer>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(skills, name, path, ".."), { recursive: true });
    writeFileSync(join(skills, name, path), text);
  }
}

test("needs a session cookie", async () => {
  const { app } = makeServer();
  for (const path of ["/global", "/skills"]) expect((await app.request(`/api/instructions${path}`)).status).toBe(401);
});

test("the global CLAUDE.md: absent, created, saved, and a stale save refused", async () => {
  const { file, save, claude } = makeServer();
  const absent = await file("/instructions/global");
  expect(absent).toEqual({ path: join(claude, "CLAUDE.md"), body: "", version: ABSENT_VERSION });

  mkdirSync(claude, { recursive: true });
  const created = await save("/instructions/global", ABSENT_VERSION, "# Rules\n");
  expect(created.status).toBe(200);
  const v1 = InstructionFile.parse(await created.json()).version;
  expect(readFileSync(join(claude, "CLAUDE.md"), "utf8")).toBe("# Rules\n");
  // Creating again is stale: the file exists now.
  expect((await save("/instructions/global", ABSENT_VERSION, "x")).status).toBe(412);

  const saved = await save("/instructions/global", `"${v1}"`, "# Rules\n- one\n");
  expect(saved.status).toBe(200);
  expect((await file("/instructions/global")).body).toBe("# Rules\n- one\n");

  // Edited on disk since loading: the save is refused and the disk text kept.
  writeFileSync(join(claude, "CLAUDE.md"), "agent edit\n");
  const v2 = InstructionFile.parse(await saved.json()).version;
  expect((await save("/instructions/global", v2, "mine")).status).toBe(412);
  expect(readFileSync(join(claude, "CLAUDE.md"), "utf8")).toBe("agent edit\n");
  expect((await save("/instructions/global", "", "x")).status).toBe(428);
});

test("a save keeps the file's mode", async () => {
  const { file, save, claude } = makeServer();
  mkdirSync(claude, { recursive: true });
  for (const mode of [0o600, 0o664]) {
    writeFileSync(join(claude, "CLAUDE.md"), "x");
    chmodSync(join(claude, "CLAUDE.md"), mode);
    const { version } = await file("/instructions/global");
    expect((await save("/instructions/global", version, "y")).status).toBe(200);
    expect(statSync(join(claude, "CLAUDE.md")).mode & 0o777).toBe(mode);
  }
});

test("a global CLAUDE.md linked outside the Claude folder is refused", async () => {
  const { call, save, claude } = makeServer();
  const outside = join(mkdtempSync(join(tmpdir(), "meatspace-outside-")), "secret.md");
  writeFileSync(outside, "outside");
  mkdirSync(claude, { recursive: true });
  symlinkSync(outside, join(claude, "CLAUDE.md"));
  expect((await call("/instructions/global")).status).toBe(400);
  expect((await save("/instructions/global", ABSENT_VERSION, "x")).status).toBe(400);
  expect(readFileSync(outside, "utf8")).toBe("outside");
});

test("skills: create, list, read and save files, delete", async () => {
  const { call, file, save, skills } = makeServer();
  expect(await (await call("/instructions/skills")).json()).toEqual([]);
  const created = await call("/instructions/skills", {
    method: "POST",
    body: { name: "deploy-site", description: 'Deploys: the "site"' },
  });
  expect(created.status).toBe(201);
  const md = readFileSync(join(skills, "deploy-site", "SKILL.md"), "utf8");
  expect(md).toMatch(/^---\nname: deploy-site\ndescription: .*\n---\n/);
  expect(
    (await call("/instructions/skills", { method: "POST", body: { name: "deploy-site", description: "x" } })).status,
  ).toBe(409);
  for (const name of ["Bad", "../x", "a_b", "", "-x"])
    expect((await call("/instructions/skills", { method: "POST", body: { name, description: "x" } })).status).toBe(400);
  expect((await call("/instructions/skills", { method: "POST", body: { name: "x", description: "" } })).status).toBe(
    400,
  );

  writeSkill(skills, "deploy-site", { "scripts/run.py": "print(1)\n", "notes.txt": "n" });
  expect(SkillSummary.array().parse(await (await call("/instructions/skills")).json())).toEqual([
    { name: "deploy-site", description: 'Deploys: the "site"' },
  ]);
  expect(SkillFiles.parse(await (await call("/instructions/skills/deploy-site/files")).json())).toEqual([
    "SKILL.md",
    "notes.txt",
    "scripts/run.py",
  ]);

  const url = "/instructions/skills/deploy-site/file?path=scripts/run.py";
  const py = await file(url);
  expect(py.body).toBe("print(1)\n");
  expect((await save(url, py.version, "print(2)\n")).status).toBe(200);
  expect(readFileSync(join(skills, "deploy-site/scripts/run.py"), "utf8")).toBe("print(2)\n");
  expect((await save(url, py.version, "print(3)\n")).status).toBe(412);
  // Only existing files are saved.
  expect((await save("/instructions/skills/deploy-site/file?path=new.md", ABSENT_VERSION, "x")).status).toBe(404);

  expect((await call("/instructions/skills/deploy-site", { method: "DELETE" })).status).toBe(204);
  expect((await call("/instructions/skills/deploy-site/files")).status).toBe(404);
  expect((await call("/instructions/skills/deploy-site", { method: "DELETE" })).status).toBe(404);
});

test("secrets, hidden and binary files are never listed or read", async () => {
  const { call, skills } = makeServer();
  writeSkill(skills, "s", {
    "SKILL.md": "---\nname: s\n---\n",
    ".env": "A=1",
    ".env.local": "A=1",
    "api.key": "k",
    id_rsa: "k",
    "server.pem": "k",
    "credentials.json": "{}",
    "my-token.txt": "t",
    "secrets/x.md": "x",
    ".git/config": "x",
    "image.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]),
    "keybindings.md": "fine",
  });
  expect(await (await call("/instructions/skills/s/files")).json()).toEqual(["SKILL.md", "keybindings.md"]);
  for (const path of [".env", ".env.local", "api.key", "id_rsa", "server.pem", "credentials.json", "my-token.txt"]) {
    expect((await call(`/instructions/skills/s/file?path=${encodeURIComponent(path)}`)).status).toBe(400);
    const put = await call(`/instructions/skills/s/file?path=${encodeURIComponent(path)}`, {
      method: "PUT",
      body: { body: "x" },
      headers: { "if-match": "v" },
    });
    expect(put.status).toBe(400);
  }
  expect((await call("/instructions/skills/s/file?path=image.png")).status).toBe(400);
});

test("path escapes are refused: .., absolute paths and symlinks out", async () => {
  const { call, claude, skills, instructions } = makeServer();
  const outside = mkdtempSync(join(tmpdir(), "meatspace-outside-"));
  writeFileSync(join(outside, "x.md"), "outside");
  writeSkill(skills, "s", { "SKILL.md": "---\nname: s\n---\n", "in.md": "in" });
  writeFileSync(join(claude, "CLAUDE.md"), "global");
  symlinkSync(join(outside, "x.md"), join(skills, "s", "out.md"));
  symlinkSync(outside, join(skills, "s", "outdir"));
  symlinkSync(join(skills, "s", "in.md"), join(skills, "s", "alias.md"));
  symlinkSync(outside, join(skills, "linked"));

  // A link to a file inside the skill is fine; links out aren't listed.
  expect(await (await call("/instructions/skills/s/files")).json()).toEqual(["SKILL.md", "alias.md", "in.md"]);
  for (const path of ["../../CLAUDE.md", "/etc/hostname", "out.md", "outdir/x.md", "./in.md", "a//b", "in.md\0"])
    expect((await call(`/instructions/skills/s/file?path=${encodeURIComponent(path)}`)).status).toBe(400);
  expect((await call("/instructions/skills/s/file")).status).toBe(400);
  // A linked skill folder isn't a skill: not listed, read or deleted.
  expect(
    SkillSummary.array()
      .parse(await (await call("/instructions/skills")).json())
      .map((s) => s.name),
  ).toEqual(["s"]);
  expect((await call("/instructions/skills/linked/files")).status).toBe(404);
  expect((await call("/instructions/skills/linked", { method: "DELETE" })).status).toBe(404);
  expect((await call("/instructions/skills/..", { method: "DELETE" })).status).toBe(404);
  expect((await call("/instructions/skills/%2e%2e", { method: "DELETE" })).status).toBe(404);
  expect(() => instructions.deleteSkill("..")).toThrow(BadPathError);
  expect(readdirSync(skills).sort()).toEqual(["linked", "s"]);
  expect(readFileSync(join(outside, "x.md"), "utf8")).toBe("outside");
});

test("a link inside the root can't lead to a hidden or secret file", async () => {
  const { call, claude, skills } = makeServer();
  writeSkill(skills, "s", { "SKILL.md": "---\nname: s\n---\n", ".env": "A=1", "secrets/t.md": "t", ".hid/x.md": "x" });
  symlinkSync(join(skills, "s", ".env"), join(skills, "s", "notes.md"));
  symlinkSync(join(skills, "s", "secrets/t.md"), join(skills, "s", "x.md"));
  symlinkSync(join(skills, "s", ".hid"), join(skills, "s", "vis"));
  writeFileSync(join(claude, ".credentials.json"), "{}");
  symlinkSync(join(claude, ".credentials.json"), join(claude, "CLAUDE.md"));

  expect(await (await call("/instructions/skills/s/files")).json()).toEqual(["SKILL.md"]);
  for (const path of ["notes.md", "x.md", "vis/x.md"]) {
    const url = `/instructions/skills/s/file?path=${encodeURIComponent(path)}`;
    expect((await call(url)).status).toBe(400);
    expect((await call(url, { method: "PUT", body: { body: "x" }, headers: { "if-match": "v" } })).status).toBe(400);
  }
  expect((await call("/instructions/global")).status).toBe(400);
  expect(readFileSync(join(skills, "s", ".env"), "utf8")).toBe("A=1");
});

test("a skill's description comes only from a SKILL.md file inside it", async () => {
  const { call, skills } = makeServer();
  const outside = join(mkdtempSync(join(tmpdir(), "meatspace-outside-")), "x.md");
  writeFileSync(outside, "---\ndescription: leaked\n---\n");
  mkdirSync(join(skills, "linked"), { recursive: true });
  symlinkSync(outside, join(skills, "linked", "SKILL.md"));
  mkdirSync(join(skills, "fifo"));
  execFileSync("mkfifo", [join(skills, "fifo", "SKILL.md")]);
  // Neither leaks the outside file nor blocks on the FIFO.
  expect(await (await call("/instructions/skills")).json()).toEqual([{ name: "fifo" }, { name: "linked" }]);
});

test("a hook's folder is listed as one, with its manifest's description, read only from inside it", async () => {
  const { call, skills } = makeServer();
  const manifest = JSON.stringify({ description: "Stops a force push" });
  writeSkill(skills, "guard", { ".claude-plugin/plugin.json": manifest, "hooks/hooks.json": "{}" });
  const outside = join(skills, "..", "outside.json");
  writeFileSync(outside, manifest);
  writeSkill(skills, "linked", { "hooks/hooks.json": "{}" });
  mkdirSync(join(skills, "linked", ".claude-plugin"));
  symlinkSync(outside, join(skills, "linked", ".claude-plugin", "plugin.json"));
  expect(await (await call("/instructions/skills")).json()).toEqual([
    { name: "guard", hook: true, description: "Stops a force push" },
    { name: "linked", hook: true },
  ]);
  const taken = await call("/instructions/skills", { method: "POST", body: { name: "guard", description: "x" } });
  expect(await taken.text()).toContain("There's already a skill or hook named guard");
});

test("a skill named like a secret word can be made", async () => {
  const { call, skills } = makeServer();
  const res = await call("/instructions/skills", { method: "POST", body: { name: "api-keys", description: "x" } });
  expect(res.status).toBe(201);
  expect(await (await call("/instructions/skills/api-keys/files")).json()).toEqual(["SKILL.md"]);
  expect(readdirSync(skills)).toEqual(["api-keys"]);
});

test("a skill as its description and instructions: read, saved keeping its other frontmatter, stale refused", async () => {
  const { call, skills } = makeServer();
  writeSkill(skills, "printing", {
    "SKILL.md": "---\nname: printing\n# kept\ndescription: Print things\nallowed-tools: Bash\n---\n\nUse lp.\n",
  });
  const skill = DescribedFile.parse(await (await call("/instructions/skills/printing")).json());
  expect(skill).toMatchObject({ name: "printing", description: "Print things", body: "Use lp.\n" });

  const res = await call("/instructions/skills/printing", {
    method: "PUT",
    body: { description: "Print on the receipt printer", body: "Use lp -d receipt." },
    headers: { "if-match": skill.version },
  });
  expect(res.status).toBe(200);
  expect(readFileSync(join(skills, "printing", "SKILL.md"), "utf8")).toBe(
    "---\nname: printing\n# kept\ndescription: Print on the receipt printer\nallowed-tools: Bash\n---\n\nUse lp -d receipt.\n",
  );
  const stale = await call("/instructions/skills/printing", {
    method: "PUT",
    body: { description: "x", body: "" },
    headers: { "if-match": skill.version },
  });
  expect(stale.status).toBe(412);
});

test("a new skill can start with its instructions", async () => {
  const { call, skills } = makeServer();
  const res = await call("/instructions/skills", {
    method: "POST",
    body: { name: "deploy", description: "Deploy the app", body: "Run deploy.sh." },
  });
  expect(res.status).toBe(201);
  expect(readFileSync(join(skills, "deploy", "SKILL.md"), "utf8")).toBe(
    "---\nname: deploy\ndescription: Deploy the app\n---\n\nRun deploy.sh.\n",
  );
});

test("output styles: the built-in ones, then files; create, edit, delete", async () => {
  const { call, claude } = makeServer();
  const list = async () => OutputStyleList.parse(await (await call("/instructions/styles")).json());
  expect(await list()).toEqual({
    styles: ["Default", "Explanatory", "Learning"].map((name) => ({
      id: name.toLowerCase(),
      name,
      description: expect.any(String),
      builtin: true,
    })),
    active: "Default",
  });

  const created = await call("/instructions/styles", {
    method: "POST",
    body: { id: "terse", name: "Terse", description: "Short replies", body: "Keep it short." },
  });
  expect(created.status).toBe(201);
  const file = join(claude, "output-styles", "terse.md");
  expect(readFileSync(file, "utf8")).toBe("---\nname: Terse\ndescription: Short replies\n---\n\nKeep it short.\n");
  expect((await list()).styles.at(-1)).toEqual({ id: "terse", name: "Terse", description: "Short replies" });
  const again = await call("/instructions/styles", { method: "POST", body: { id: "terse", name: "Terse" } });
  expect(again.status).toBe(409);

  const style = DescribedFile.parse(await (await call("/instructions/styles/terse")).json());
  await call("/instructions/styles/terse", {
    method: "PUT",
    body: { description: "", body: "Shorter." },
    headers: { "if-match": style.version },
  });
  expect(readFileSync(file, "utf8")).toBe("---\nname: Terse\n---\n\nShorter.\n");

  expect((await call("/instructions/styles/terse", { method: "DELETE" })).status).toBe(204);
  expect((await call("/instructions/styles/terse")).status).toBe(404);
  expect((await call("/instructions/styles/..%2Fsettings")).status).toBe(400);
});

test("the active output style is outputStyle in the Claude folder's settings, which keep everything else", async () => {
  const { call, claude } = makeServer();
  const settings = join(claude, "settings.json");
  mkdirSync(claude, { recursive: true });
  writeFileSync(settings, JSON.stringify({ model: "opus", env: { A: "1" } }));
  chmodSync(settings, 0o600);
  await call("/instructions/styles", { method: "POST", body: { id: "terse", name: "Terse" } });
  const active = (name: string) => call("/instructions/styles/active", { method: "PUT", body: { name } });

  expect((await active("terse")).status).toBe(204);
  expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ model: "opus", env: { A: "1" }, outputStyle: "Terse" });
  expect(statSync(settings).mode & 0o777).toBe(0o600);
  expect(OutputStyleList.parse(await (await call("/instructions/styles")).json()).active).toBe("Terse");

  await active("Explanatory");
  expect(JSON.parse(readFileSync(settings, "utf8")).outputStyle).toBe("Explanatory");
  // Default is no setting at all.
  await active("Default");
  expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ model: "opus", env: { A: "1" } });
  expect((await active("nope")).status).toBe(404);

  writeFileSync(settings, "{ not json");
  expect((await active("Terse")).status).toBe(409);
  expect(readFileSync(settings, "utf8")).toBe("{ not json");
});

test("the Claude folder is shown with ~ for the home folder", async () => {
  const { call, claude } = makeServer();
  const { path } = (await (await call("/instructions/folder")).json()) as { path: string };
  expect(path).toBe(claude.startsWith(homedir()) ? `~${claude.slice(homedir().length)}` : claude);
});

test("an output style whose frontmatter doesn't parse is listed with its error, and can be deleted", async () => {
  const { call, claude } = makeServer();
  mkdirSync(join(claude, "output-styles"), { recursive: true });
  writeFileSync(join(claude, "output-styles", "broken.md"), "---\nname: [unclosed\n---\nx\n");
  const { styles } = OutputStyleList.parse(await (await call("/instructions/styles")).json());
  expect(styles.at(-1)).toMatchObject({ id: "broken", name: "broken", error: expect.stringContaining("frontmatter") });
  expect((await call("/instructions/styles/broken")).status).toBe(422);
  expect((await call("/instructions/styles/broken", { method: "DELETE" })).status).toBe(204);
});

test("a style can't take another's name, and deleting the active one makes Default active", async () => {
  const { call, claude } = makeServer();
  const create = (id: string, name: string) => call("/instructions/styles", { method: "POST", body: { id, name } });
  expect((await create("explanatory-2", "explanatory")).status).toBe(409);
  expect((await create("terse", "Terse")).status).toBe(201);
  expect((await create("terse-2", "TERSE")).status).toBe(409);
  await call("/instructions/styles/active", { method: "PUT", body: { name: "Terse" } });
  await call("/instructions/styles/terse", { method: "DELETE" });
  expect(OutputStyleList.parse(await (await call("/instructions/styles")).json()).active).toBe("Default");
  expect(JSON.parse(readFileSync(join(claude, "settings.json"), "utf8")).outputStyle).toBeUndefined();
});

test("skill overrides: set, changed and removed, kept in settings.json", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-overrides-"));
  const setting = new SkillOverridesSetting(dir);
  const app = createApp({ auth, ...makeTestAgents(), terminals: new FakeTerminalBackend(), skillOverrides: setting });
  const call = (path: string, init: RequestInit = {}) =>
    app.request(`/api/settings/skill-overrides${path}`, {
      ...init,
      headers: { cookie, "content-type": "application/json" },
    });
  const put = (name: string, visibility: string | null) =>
    call(`/${name}`, { method: "PUT", body: JSON.stringify({ visibility }) });

  expect(await (await call("")).json()).toEqual({});
  expect(await (await put("hc-sessions", "off")).json()).toEqual({ "hc-sessions": "off" });
  expect(await (await put("meatspace", "on")).json()).toEqual({ "hc-sessions": "off", meatspace: "on" });
  expect(await (await put("hc-sessions", "name-only")).json()).toEqual({
    "hc-sessions": "name-only",
    meatspace: "on",
  });
  expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).skillOverrides).toEqual({
    "hc-sessions": "name-only",
    meatspace: "on",
  });
  expect(await (await put("hc-sessions", null)).json()).toEqual({ meatspace: "on" });
  expect((await put("hc-sessions", "hidden")).status).toBe(400);
  expect((await put("Bad Name", "off")).status).toBe(400);
});
