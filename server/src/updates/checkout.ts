import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Version } from "@meatspace/shared";

const run = promisify(execFile);
/** A fetch that would ask for something fails instead, and one that hangs ends. */
const FETCH_MS = 120_000;
/** A file only the repo Meatspace is developed in has: the public snapshot leaves it out (scripts/publish.sh). */
export const DEVELOPMENT_ONLY = "scripts/publish.sh";

/** The git checkout the server runs from. */
export class Checkout {
  constructor(readonly root: string) {}

  private async git(args: string[], timeout = 30_000) {
    const { stdout } = await run("git", ["-C", this.root, ...args], {
      timeout,
      // Not GIT_SSH_COMMAND, which would override a key the checkout is set up with.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", SSH_ASKPASS_REQUIRE: "never" },
    });
    return stdout.trim();
  }

  private ok(args: string[]) {
    return this.git(args).then(
      () => true,
      () => false,
    );
  }

  /** The commit at `ref`, or undefined outside a git checkout. */
  async version(ref = "HEAD"): Promise<(Version & { sha: string }) | undefined> {
    try {
      const [sha = "", commit = "", date = ""] = (await this.git(["log", "-1", "--format=%H%n%h%n%cI", ref])).split(
        "\n",
      );
      return { sha, commit, date };
    } catch {
      return undefined;
    }
  }

  /** Throws if git can't say, so a checkout it's developed in is never taken for another. */
  async developedHere() {
    return (await this.git(["ls-files", "--", DEVELOPMENT_ONLY])) !== "";
  }

  /** The remote and branch this checkout's branch follows; throws, in words for the user, if it follows none. */
  private async upstream() {
    const branch = await this.git(["symbolic-ref", "-q", "--short", "HEAD"]).catch(() => {
      throw new Error("The checkout isn't on a branch.");
    });
    const config = (key: string) => this.git(["config", `branch.${branch}.${key}`]).catch(() => "");
    const [remote, merge] = await Promise.all([config("remote"), config("merge")]);
    if (!remote || remote === "." || remote.startsWith("-") || merge !== `refs/heads/${branch}`)
      throw new Error(`The branch ${branch} doesn't follow a branch of the same name where it was cloned from.`);
    return { remote, merge };
  }

  /** Fetches the branch from where it was cloned from, and returns the commit it's at there. */
  async fetch() {
    const { remote, merge } = await this.upstream();
    const args = ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", remote, merge];
    await this.git(args, FETCH_MS).catch((e: { stderr?: string; message: string }) => {
      throw new Error(`Couldn't fetch from ${remote}: ${(e.stderr || e.message).trim()}`);
    });
    return this.git(["rev-parse", "FETCH_HEAD"]);
  }

  /** Whether `target` has commits this checkout lacks. */
  async isBehind(target: string) {
    return (await this.git(["rev-list", "--count", `HEAD..${target}`]).catch(() => "0")) !== "0";
  }

  /** Why the checkout can't be moved to `target` as it is, if it can't. */
  async blocker(target?: string): Promise<string | undefined> {
    try {
      await this.upstream();
    } catch (e) {
      return (e as Error).message;
    }
    const changed = (await this.git(["status", "--porcelain"])).split("\n").filter(Boolean);
    if (changed.length) {
      const files = changed.slice(0, 5).map((line) => line.replace(/^\s*\S+\s+/, ""));
      const more = changed.length > files.length ? ` and ${changed.length - files.length} more` : "";
      return `The checkout has local changes: ${files.join(", ")}${more}.`;
    }
    if (target && !(await this.ok(["merge-base", "--is-ancestor", "HEAD", target])))
      return "The checkout has commits of its own, so it has diverged from where it was cloned from.";
    return undefined;
  }

  /** Whether `target` changes what the server and what runs the agents say to each other. */
  async changesAgents(target: string) {
    return !(await this.ok(["diff", "--quiet", "HEAD", target, "--", "server/src/agents/holder/versions.ts"]));
  }
}
