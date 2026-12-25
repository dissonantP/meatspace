import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, test } from "vitest";
import { FolderError } from "../agents/registry";
import { DocNotFoundError } from "../spaces/docs";
import { clientWork } from "./testing";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "client-work-")));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" })
    .toString()
    .trim();

function repo(root: string) {
  const path = join(root, "repo");
  mkdirSync(path);
  git(path, "init", "-q", "-b", "main");
  git(path, "commit", "-q", "--allow-empty", "-m", "first");
  return path;
}

test("repos, worktrees and folders are made, looked at and removed", async () => {
  const root = temp();
  const work = clientWork([root]);
  const from = repo(root);
  expect(await work.mainBranch(from)).toBe("main");
  await expect(work.mainBranch(root)).rejects.toThrow(FolderError);
  const path = await work.makeFolder(root, "Fix login");
  expect(dirname(path)).toBe(root);
  expect(basename(path)).toMatch(/^fix-login-/);
  expect(await work.folderState(path)).toBe("empty");
  expect(await work.branchNameFree(from, "fix")).toBe(true);
  const tree = { repo: from, path, branch: "fix" };
  await work.addWorktree(tree, "main");
  expect(await work.folderState(path)).toBe("files");
  expect(await work.unsafeWorktree(tree)).toBeUndefined();
  git(path, "commit", "-q", "--allow-empty", "-m", "more");
  writeFileSync(join(path, "x"), "");
  git(path, "add", "x");
  expect(await work.unsafeWorktree(tree)).toMatch(/uncommitted/);
  await work.removeWorktree(tree);
  await work.removeFolder(path);
  await work.deleteBranch(tree);
  expect(await work.folderState(path)).toBe("missing");
  expect(git(from, "branch", "--list", "fix")).toBe("");
  const made = await work.makeFolder(root, "New");
  await work.initRepo(made);
  expect(existsSync(join(made, ".git"))).toBe(true);
  expect((await work.listFolders(["/"], root)).folders).toContain(from);
  expect(await work.listFolders(["/"])).toEqual({ folders: [root] });
});

test("nothing outside the machine's own folders, whatever the server says is allowed", async () => {
  const [root, other] = [temp(), temp()];
  mkdirSync(join(other, "keep"));
  writeFileSync(join(other, "secret.md"), "secret");
  symlinkSync(other, join(root, "out"));
  symlinkSync(join(other, "secret.md"), join(root, "link.md"));
  const work = clientWork([root]);
  const refused = async (run: Promise<unknown>) => expect(run).rejects.toThrow(FolderError);
  for (const path of [other, join(root, "out"), `${root}/../${basename(other)}`]) {
    await refused(work.files(path).docTree());
    await refused(work.files(path).writeText("x", "x"));
    await refused(work.listFolders(["/"], path));
    await refused(work.makeFolder(path, "x"));
    await refused(work.initRepo(join(path, "keep")));
    await refused(work.removeFolder(join(path, "keep")));
    await refused(work.addWorktree({ repo: root, path: join(path, "keep"), branch: "b" }, "main"));
  }
  expect(await work.docTrees([other, root])).toEqual([expect.any(FolderError), { docs: [], folders: [] }]);
  // The link itself goes, never what it leads to; the allowed folder can't go, nor one it's in.
  await work.removeFolder(join(root, "out"));
  expect(existsSync(join(root, "out"))).toBe(false);
  expect(existsSync(join(other, "keep"))).toBe(true);
  for (const path of [root, `${root}/`, `${root}/.`, `${root}/x/..`, dirname(root)])
    await refused(work.removeFolder(path));
  await refused(clientWork([root, join(root, "repo", "in")]).removeFolder(join(root, "repo")));
  // Opened as the user would, a link leads only to the machine's allowed folders.
  const files = work.files(root);
  for (const run of [
    files.readDoc("link", true),
    files.readText("link.md", true),
    files.fileResponse("link.md", "GET", {}, true),
    files.writeText("link.md", "x"),
    files.writeDoc("link", "x"),
  ])
    await refused(run);
  expect(readFileSync(join(other, "secret.md"), "utf8")).toBe("secret");
  const both = clientWork([root, other]).files(root);
  expect((await both.readDoc("link", true)).text).toBe("secret");
  await both.writeDoc("link", "changed");
  expect(readFileSync(join(other, "secret.md"), "utf8")).toBe("changed");
});

test("nothing the server writes can make git or an agent CLI run something", async () => {
  const root = temp();
  const from = repo(root);
  const work = clientWork([root]);
  const files = work.files(root);
  const refused = async (run: Promise<unknown>) => expect(run).rejects.toThrow("only be changed on the machine");
  symlinkSync(join(from, ".git", "config"), join(root, "config"));
  mkdirSync(join(root, "plain"));
  await refused(files.writeText("repo/.git/config", "x"));
  await refused(files.writeText("repo/.GIT/config", "x"));
  await refused(files.writeText("plain/.git", "gitdir: x"));
  await refused(files.writeText("config", "x"));
  for (const path of [".mcp.json", ".claude/settings.json", "repo/.claude/skills/x/SKILL.md", ".codex/config.toml"])
    await refused(files.writeText(path, "x"));
  await files.writeText(".claude/worktrees/w/a.txt", "x");
  await refused(files.makeFolder("plain/.git"));
  await refused(work.files(join(from, ".git")).writeText("config", "x"));
  await refused(work.removeFolder(join(from, ".git")));
  expect((await files.readText("repo/.git/HEAD")).trim()).toBe("ref: refs/heads/main");

  // A repo's files without the .git, which git takes for a bare repo, and a hook in the repo itself.
  const ran = join(root, "ran");
  const hook = `#!/bin/sh\ntouch ${ran}\n`;
  await files.writeText("bare/HEAD", "ref: refs/heads/main\n");
  await files.writeText(
    "bare/config",
    `[core]\n\tbare = false\n\tworktree = ${root}/bare\n\tfsmonitor = touch ${ran}\n`,
  );
  for (const folder of ["objects", "refs"]) await files.makeFolder(`bare/${folder}`);
  await expect(work.mainBranch(join(root, "bare"))).rejects.toThrow();
  await expect(work.unsafeWorktree({ repo: from, path: join(root, "bare"), branch: "x" })).rejects.toThrow();
  git(from, "config", "core.hooksPath", join(root, "hooks"));
  mkdirSync(join(root, "hooks"));
  writeFileSync(join(root, "hooks", "post-checkout"), hook, { mode: 0o755 });
  await work.addWorktree({ repo: from, path: await work.makeFolder(root, "w"), branch: "w" }, "main");
  expect(existsSync(ran)).toBe(false);
});

test("a repo above the machine's folders, or made up by the server, is no repo", async () => {
  const outer = repo(temp());
  writeFileSync(join(outer, "secret"), "x");
  git(outer, "add", "secret");
  git(outer, "commit", "-q", "-m", "secret");
  const root = join(outer, "allowed");
  mkdirSync(join(root, "plain"), { recursive: true });
  // Git doesn't take an empty .git for a repo and looks further up.
  mkdirSync(join(root, "broken", ".git"), { recursive: true });
  const work = clientWork([root]);
  await work.files(root).writeText("bare/HEAD", "ref: refs/heads/main\n");
  for (const name of ["plain", "broken", "bare", ""]) {
    const from = join(root, name);
    const tree = { repo: from, path: await work.makeFolder(root, "w"), branch: "w" };
    await expect(work.branchNameFree(from, "w")).rejects.toThrow();
    await expect(work.addWorktree(tree, "main")).rejects.toThrow();
    await expect(work.unsafeWorktree({ ...tree, path: join(root, "plain") })).rejects.toThrow();
    expect(await work.folderState(tree.path)).toBe("empty");
  }
  expect(git(outer, "branch", "--list", "w")).toBe("");
});

test("a request the client doesn't know, or with the wrong arguments, is refused", async () => {
  const root = temp();
  const work = clientWork([root]);
  await expect(work.files(root).readDoc("nope")).rejects.toThrow(DocNotFoundError);
  await expect(work.files(root).readDoc(3 as never)).rejects.toThrow();
  await expect(work.makeFolder("relative", "x")).rejects.toThrow("arguments");
  await expect(work.attachmentsDir("../x")).rejects.toThrow("arguments");
});
