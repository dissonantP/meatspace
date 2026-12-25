import { statSync } from "node:fs";
import { join } from "node:path";
import type { AgentCliStatus } from "@meatspace/shared";

/** What Codex says when its login no longer works, asked for something or in the middle of it. */
const DEAD = /401 Unauthorized|could not be refreshed|authentication required/i;

/** How long an answer holds while the login file stays as it is. */
const HOLDS_MS = 10 * 60_000;

/**
 * Whether Codex's login on this machine works. `codex login status` only reads the login file, so it says
 * logged in while the token is dead; `probe` asks ChatGPT for something that costs no usage (the plan's limits).
 * Only a refusal of the login counts: any other failure, being offline say, leaves its word.
 */
export function codexLogin(home: string, probe: () => Promise<unknown>, now = Date.now) {
  // A login rewrites the file, which drops the answer.
  const written = () => statSync(join(home, "auth.json"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  let last: { written: number; at: number; works: Promise<boolean> } | undefined;
  const keep = (works: Promise<boolean>) => {
    last = { written: written(), at: now(), works };
    return works;
  };
  const works = () => {
    if (last && last.written === written() && now() - last.at < HOLDS_MS) return last.works;
    return keep(
      probe().then(
        () => true,
        (e) => !DEAD.test(String(e)),
      ),
    );
  };
  return {
    /** `clis` as detected on this machine, with Codex not logged in if its login doesn't work. */
    async checked(clis: AgentCliStatus[]): Promise<AgentCliStatus[]> {
      const codex = clis.find((c) => c.id === "codex" && c.status === "ready");
      // With no login file there's nothing to ask about: the CLI's own answer stands.
      if (!codex || !written() || (await works())) return clis;
      return clis.map((c) => (c === codex ? { ...c, status: "not-logged-in" as const } : c));
    },
    /** A session was refused for its login. */
    refused: () => void keep(Promise.resolve(false)),
    /** Something else failed: if it reads like the login, the next check asks again. */
    failed(error: unknown) {
      if (DEAD.test(String(error))) last = undefined;
    },
  };
}
