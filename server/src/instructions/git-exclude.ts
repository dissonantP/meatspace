import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Keeps `path` out of `repo`'s commits, if it's a git repo: a machine's own instructions don't travel with it. */
export function excludeFromGit(repo: string, path: string) {
  const git = join(repo, ".git");
  if (!existsSync(git) || !statSync(git).isDirectory()) return;
  const file = join(git, "info", "exclude");
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const line = `/${path}`;
  if (before.split("\n").includes(line)) return;
  mkdirSync(join(git, "info"), { recursive: true });
  appendFileSync(file, `${before && !before.endsWith("\n") ? "\n" : ""}${line}\n`);
}
