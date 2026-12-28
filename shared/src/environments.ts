import { z } from "zod";
import { HostId, MachineLevel } from "./agents";
import { CreateSpaceRequest } from "./spaces";

/** What a kind's commands have replaced by the name Meatspace picked. */
export const NAME_PLACEHOLDER = "{name}";

const Words = z.array(z.string().min(1)).min(1);
/** A command that has to say which environment it's about. */
const Named = Words.refine((words) => words.some((w) => w.includes(NAME_PLACEHOLDER)), {
  message: `use ${NAME_PLACEHOLDER} where the environment's name goes`,
});

export const KindName = z
  .string()
  .trim()
  .min(1, "a name is required")
  .max(60)
  .regex(/^[^/\\]+$/, "no slashes");

/**
 * A kind of ephemeral environment, set up by the user: the commands that make, reach and remove one, run on Meatspace's
 * machine without a shell, and what each one gets.
 */
export const EnvironmentKind = z.object({
  /** How one is reached, as a host's command prefix. */
  prefix: Named,
  createCommand: Named,
  deleteCommand: Named,
  /** The folders its spaces may use, made there at install; none is the client's own default. */
  folders: z
    .array(
      z
        .string()
        .regex(/^(~\/|\/)/, "a full path, or one starting with ~/")
        .max(4096),
    )
    .max(100)
    .default([]),
  level: MachineLevel.default("replies-only"),
  /** Whether it uses the Claude account of Meatspace's machine. */
  claudeAccount: z.boolean().default(false),
  maySleep: z.boolean().optional(),
  wakeCommand: Words.optional(),
  sleepCommand: Words.optional(),
});
export type EnvironmentKind = z.infer<typeof EnvironmentKind>;

export const EnvironmentState = z.enum(["creating", "installing", "connecting", "ready", "failed", "deleting"]);
export type EnvironmentState = z.infer<typeof EnvironmentState>;

/** An environment Meatspace made, as it stands. */
export const Environment = z.object({
  name: HostId,
  kind: KindName,
  state: EnvironmentState,
  /** The last lines its commands said. */
  said: z.string(),
  /** Why it failed. */
  error: z.string().optional(),
  /** It was deleting it that failed. */
  deleteFailed: z.boolean().optional(),
  spaces: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type Environment = z.infer<typeof Environment>;

export const EnvironmentList = z.object({
  kinds: z.array(EnvironmentKind.extend({ name: KindName })),
  environments: z.array(Environment),
});
export type EnvironmentList = z.infer<typeof EnvironmentList>;

/** A new space on a new environment of a kind; its host and folder are the environment's. */
export const NewEnvironmentRequest = z.object({ kind: KindName, space: CreateSpaceRequest });
export type NewEnvironmentRequest = z.input<typeof NewEnvironmentRequest>;

/** What deleting an environment would lose that can be told: repos with work that's nowhere else. */
export const EnvironmentLosses = z.object({ repos: z.array(z.string()).optional(), error: z.string().optional() });
export type EnvironmentLosses = z.infer<typeof EnvironmentLosses>;
