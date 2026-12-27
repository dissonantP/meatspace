import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { type CodexInfo, MACHINE_RULE, SkillOverrides, type SkillSummary } from "@meatspace/shared";
import { z } from "zod";
import { InstructionsStore } from "../../instructions/store";
import { syncAgents } from "./codex-agents";
import { ASK_PROFILE, distrust, refuseHomeInReach } from "./codex-home";
import { linkedSkills, linkSkills } from "./codex-skills";

/** What a Codex session is told and given, before the machine it runs on adds its own. */
export const CodexSetup = z.strictObject({
  /** About Meatspace (Codex shows an MCP server's instructions only in part). */
  instructions: z.string(),
  role: z.string().optional(),
  skillOverrides: SkillOverrides,
});
export type CodexSetup = z.infer<typeof CodexSetup>;

/** The machine Codex runs on: its Ask profile, its skills, and a session's parameters there. */
export type CodexMachine = {
  askProfile: string;
  /** For a session in `cwd`. */
  session(cwd: string, setup: CodexSetup): { params: Record<string, unknown>; skills: readonly SkillSummary[] };
};

type Folders = {
  /** Claude Code's folder, whose CLAUDE.md, skills and active output style Codex follows too. */
  claudeDir: string;
  /** Meatspace's Codex folder (see ./codex-home.ts). */
  home: string;
  /** Where the links to the skills are kept. */
  dir: string;
};

/** The machine this runs on. */
export const thisMachine = ({ claudeDir, home, dir }: Folders): CodexMachine => ({
  askProfile: ASK_PROFILE,
  session: (cwd, { instructions, role, skillOverrides }) => {
    refuseHomeInReach(home, cwd);
    distrust(home, cwd);
    const file = join(claudeDir, "CLAUDE.md");
    const own = existsSync(file) ? readFileSync(file, "utf8") : "";
    const rules = rulesText(join(claudeDir, "rules"));
    const style = new InstructionsStore(claudeDir).activeStyleText();
    const agents = syncAgents(claudeDir, home);
    const text = [instructions, own, ...rules, style, agents, role].filter(Boolean).join("\n\n");
    // A folder of links for each set of switches, so one space's don't turn another's skills back on.
    const set = createHash("sha256")
      .update(JSON.stringify(Object.entries(skillOverrides).sort()))
      .digest("hex");
    const linked = linkSkills(join(claudeDir, "skills"), join(dir, set.slice(0, 8)), skillOverrides);
    // codex-acp would trust an added folder too, and Auto can write in it (but not in its .agents).
    if (linked) distrust(home, linked.dir);
    return {
      // The attachments aren't passed: Codex reads anywhere as it is, and would let an added folder be written.
      params: {
        systemPrompt: { mode: "append", content: [{ type: "text", text }] },
        ...(linked && { additionalDirectories: [linked.dir] }),
      },
      skills: linked?.skills ?? [],
    };
  },
});

/** The rules that hold everywhere (those with `paths:` don't), a machine's own last, as it wins. */
function rulesText(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const own = basename(MACHINE_RULE);
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md") && statSync(join(folder, path), { throwIfNoEntry: false })?.isFile())
    .sort((a, b) => Number(a === own) - Number(b === own) || a.localeCompare(b))
    .map((path) => readFileSync(join(folder, path), "utf8"))
    .filter((text) => !/^---\r?\n((?!---)[^\n]*\n)*?paths:/.test(text));
}

/** What a machine's client tells the server of Codex there. */
export const codexInfo = (claudeDir: string): CodexInfo => ({
  askProfile: ASK_PROFILE,
  skills: linkedSkills(join(claudeDir, "skills")).map(({ name, description }) => ({
    name,
    description: description.slice(0, 500),
  })),
});

/** A machine with a client, which makes the session's parameters itself, by `thisMachine` there. */
export const clientMachine = ({ askProfile, skills }: CodexInfo): CodexMachine => ({
  askProfile,
  session: (_, setup) => ({
    params: { _meta: { meatspace: setup } },
    skills: skills.filter(({ name }) => setup.skillOverrides[name] !== "off"),
  }),
});
