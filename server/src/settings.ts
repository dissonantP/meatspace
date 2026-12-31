import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentsAcross,
  DayEnd,
  DEFAULT_HOST,
  EnvironmentKind,
  HostId,
  HttpsOrigin,
  KindName,
  Pin,
  PromptId,
  ReplySettings,
  RoleId,
  Shortcuts,
  SkillOverrides,
  SpaceDefaults,
  SpaceId,
} from "@meatspace/shared";
import { z } from "zod";
import { AnyHostSettings } from "./agents/hosts";
import { DEFAULT_MODE } from "./agents/modes";
import { CLAUDE_WRITER_COMMAND } from "./background/run";
import { writeJsonFile } from "./json-file";
import { CLAUDE_USAGE_COMMAND } from "./usage/claude-usage";

/** User settings, in `<config>/settings.json`. Every field is optional there; read at startup. */
export const Settings = z
  .object({
    /** An agent with no input for this long, and nothing running or waiting, is put to sleep. */
    sleepAfterMinutes: z.number().positive().default(30),
    /** Resume agents whose turn the usage limit cut off, once it resets (Admin › Accounts & defaults). */
    resumeAfterLimit: z.boolean().default(false),
    /**
     * Whether agents here may make spaces on other machines and start their agents (Admin › Ephemeral environments; see
     * spaces/across-machines.ts). What agents elsewhere may do is each machine's level now, not "from-anywhere".
     */
    agentsAcrossMachines: z.preprocess(
      (v) => (v === "from-anywhere" ? "from-here" : v),
      AgentsAcross.default("from-here"),
    ),
    /** The format agents are asked for, and the look of replies (Admin › Accounts & defaults and the bottom bar). */
    replies: ReplySettings.prefault({}),
    /** The hour the user's day ends at, for Daily goals (Admin › General): midnight unless set. */
    dayEndsAt: DayEnd.shape.hour.default(0),
    /** The spaces' tabs pinned to the row at the top, in its order (see spaces/pins.ts). */
    pins: z.array(Pin).default([]),
    /** The keyboard shortcuts the user changed (see shortcuts.ts). */
    shortcuts: Shortcuts.default({}),
    /** How often the sleep check runs (it also tries inbox deliveries to unreachable hosts again, and the hosts spaces are on); at most what setInterval can take (2^31 - 1 ms, about 24 days). */
    checkEveryMinutes: z
      .number()
      .positive()
      // Checked in ms, as setInterval gets it, so rounding at the limit can't slip past.
      .refine((m) => m * 60_000 <= 2 ** 31 - 1, "too long for a timer (about 24 days at most)")
      .default(5),
    /**
     * The id of the machine this server runs on, which may do everything here. Changed only by hand, and it moves nothing:
     * what's stored stays on the machine it names, and what names none on `local`.
     */
    runsOn: HostId.default(DEFAULT_HOST),
    /** Other machines agents can run on, by name (see agents/hosts.ts). */
    hosts: z.record(HostId, AnyHostSettings).default({}),
    /** Kinds of ephemeral environment, by the name the user gave each (see environments/). */
    environmentKinds: z.record(KindName, EnvironmentKind).default({}),
    /** The space whose agent agents are told to message about problems with the Meatspace tools. Left out, they aren't told to. */
    supportSpaceId: SpaceId.optional(),
    /** The default role's id; roles themselves are the user's Claude agents. */
    defaultRole: RoleId.optional(),
    /**
     * The spaces root, where Auto space folders are made (one flat folder per space); relative to
     * the config folder. Changing it doesn't move folders already made.
     */
    spacesRoot: z.string().min(1).default("spaces"),
    /** More folders agents on this machine may work in, besides the projects folder and the spaces roots (absolute paths). */
    allowedFolders: z.array(z.string().startsWith("/")).default([]),
    /** Other addresses whose pages may show Meatspace in a frame (Admin › General; see auth/embedding.ts). */
    mayEmbed: z.array(HttpsOrigin).default([]),
    /** Any website may, whatever `mayEmbed` lists. */
    anyMayEmbed: z.boolean().default(false),
    /**
     * Branch summaries and managers' briefings, written by a cheap model through the agent CLI the
     * user is logged into (never the API). The prompt goes on stdin; the reply on stdout is the text.
     */
    summaries: z
      .object({
        /** The command, run as `<command...> --model <model>`. */
        command: z.array(z.string()).min(1).default(CLAUDE_WRITER_COMMAND),
        /** The other machine that does this work (Admin › Summaries & background work, the user's choice); none is Meatspace's own. */
        host: z.string().optional(),
        model: z.string().min(1).default("haiku"),
        /** Which agent CLI writes them: Claude unless set; the other one if only that one is ready. */
        cli: z.enum(["claude", "codex"]).optional(),
        /** The model when Codex writes them. */
        codexModel: z.string().min(1).default("gpt-5.6-luna"),
        /** A run that takes longer is stopped and counts as failed (a briefing then goes with its facts only). */
        timeoutSeconds: z.number().positive().default(120),
        /** How many runs at once: each is a Claude process. */
        concurrency: z.number().int().positive().default(2),
        /**
         * The model's context window, in tokens (Haiku's by default). A summarizer prompt is kept to
         * this many characters, which fits for ordinary text (a token is a character or more of it);
         * a longer log is folded in in parts.
         */
        contextTokens: z.number().int().positive().default(200_000),
      })
      .prefault({}),
    /** The command the plan's usage limits are read with (see usage/claude-usage.ts). */
    usage: z.object({ command: z.array(z.string()).min(1).default(CLAUDE_USAGE_COMMAND) }).prefault({}),
    /**
     * Skill visibility for every session Meatspace starts, by skill name (Claude Code's `skillOverrides`,
     * passed as the session's flag settings, above ~/.claude). Set from Admin › Skills.
     */
    skillOverrides: SkillOverrides.default({}),
    /** The reporting prompts' editable parts, those edited in Admin (see chain/prompts.ts). */
    prompts: z.partialRecord(PromptId, z.string().min(1)).default({}),
    /** What a new space starts with (see SpaceDefaults); set from Admin. */
    spaceDefaults: SpaceDefaults.extend({
      agentCli: SpaceDefaults.shape.agentCli.default("claude"),
      permissionMode: SpaceDefaults.shape.permissionMode.default(DEFAULT_MODE),
      hearAboutSubspaces: SpaceDefaults.shape.hearAboutSubspaces.default({ mode: "with-next-message" }),
    }).prefault({}),
  })
  .refine(({ runsOn, hosts }) => !Object.hasOwn(hosts, runsOn), {
    path: ["hosts"],
    message: "this machine (`runsOn`) can't also be one of the other machines",
  });
export type Settings = z.infer<typeof Settings>;

export function loadSettings(configDir: string): Settings {
  return Settings.parse(readRaw(configDir));
}

/**
 * Changes `settings.json` in place with `edit`, keeping everything else in it as written (so
 * defaults aren't filled in); the result must still be valid settings.
 */
export function editSettings(configDir: string, edit: (raw: Record<string, unknown>) => void) {
  const raw = readRaw(configDir);
  edit(raw);
  Settings.parse(raw);
  writeJsonFile(join(configDir, "settings.json"), raw);
}

const readRaw = (configDir: string): Record<string, unknown> => {
  const file = join(configDir, "settings.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
};
