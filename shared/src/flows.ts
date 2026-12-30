import { z } from "zod";
import { SpaceId } from "./spaces";

/**
 * The workflows the user draws in Admin › Workflows. "Flow" in the code, so they aren't mixed up with
 * the runs of Claude Code's Workflow tool (workflows.ts). A flow is what the editor (CC Workflow
 * Studio) saves; only what Meatspace reads is checked, and the rest is kept as it is.
 */

export const FlowId = z
  .string()
  .max(80)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "ids are lowercase letters, digits, dashes and underscores");

/** The editor's own rule for a name. */
export const FlowName = z
  .string()
  .min(1, "a name is required")
  .max(64)
  .regex(/^[a-z0-9_-]+$/, "names are lowercase letters, digits, dashes and underscores");

const NodeId = z
  .string()
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/);
const Text = z.string().max(20_000);
const Branches = z.array(z.looseObject({ label: Text, condition: Text.optional() })).max(20);

const node = <T extends string, D extends z.ZodType>(type: T, data: D) =>
  z.looseObject({
    id: NodeId,
    type: z.literal(type),
    name: Text.optional(),
    position: z.looseObject({ x: z.number(), y: z.number() }),
    data,
  });
const branching = <T extends string>(type: T) => node(type, z.looseObject({ branches: Branches }));
const plain = <T extends string>(type: T) => node(type, z.looseObject({ label: Text.optional() }));

/** The steps a flow can have: the ones the editor offers here (see the bridge's palette). */
export const FlowNode = z.discriminatedUnion("type", [
  plain("start"),
  plain("end"),
  plain("group"),
  node("prompt", z.looseObject({ prompt: Text })),
  node(
    "subAgent",
    z.looseObject({
      description: Text.optional(),
      agentDefinition: Text.optional(),
      prompt: Text,
      model: z.string().max(100).optional(),
      builtInType: z
        .string()
        .max(100)
        .regex(/^[A-Za-z0-9_-]+$/)
        .optional(),
      /** `role:<id>` for a step run by one of the user's roles. */
      commandFilePath: z.string().max(300).optional(),
    }),
  ),
  node(
    "askUserQuestion",
    z.looseObject({
      questionText: Text,
      options: z.array(z.looseObject({ label: Text, description: Text.optional() })).max(20),
    }),
  ),
  branching("ifElse"),
  branching("switch"),
  branching("branch"),
]);
export type FlowNode = z.infer<typeof FlowNode>;

export const FlowDefinition = z.looseObject({
  id: z.string(),
  name: FlowName,
  description: Text.optional(),
  /** False: sessions aren't told of it, so none starts it unasked. Left out, it's on, like a skill. */
  autoStart: z.boolean().optional(),
  /**
   * Who on another machine, without full access, last made or changed it (`host/space`); none once the user saves it.
   * Only agents there are given it.
   */
  fromHost: z.string().max(200).optional(),
  version: z.string().max(20),
  nodes: z.array(FlowNode).max(200),
  connections: z
    .array(
      z.looseObject({
        id: z.string().max(300),
        from: NodeId,
        to: NodeId,
        fromPort: z.string().max(100).optional(),
        toPort: z.string().max(100).optional(),
      }),
    )
    .max(600),
});
export type FlowDefinition = z.infer<typeof FlowDefinition>;

export const FlowSummary = z.object({
  id: FlowId,
  name: z.string(),
  description: z.string().optional(),
  autoStart: z.boolean().optional(),
  /** The other machine it's from, until the user saves it. */
  fromHost: z.string().optional(),
  /** A hash of the file. Saves, renames and deletes send it as If-Match. */
  version: z.string(),
});
export type FlowSummary = z.infer<typeof FlowSummary>;

export const FlowList = z.array(FlowSummary);

export const Flow = z.object({ id: FlowId, version: z.string(), definition: FlowDefinition });
export type Flow = z.infer<typeof Flow>;

/** A new flow, empty or with `from`'s steps. */
export const CreateFlowRequest = z.object({
  name: FlowName,
  from: FlowId.optional(),
  /** The space it's being made in, which then counts as using it; an agent's own space if left out. */
  space: SpaceId.optional(),
});
/** What changes about a workflow without its steps; what's left out stays. */
export const ChangeFlowRequest = z.object({
  name: FlowName.optional(),
  description: Text.optional(),
  autoStart: z.boolean().optional(),
});
export type ChangeFlowRequest = z.infer<typeof ChangeFlowRequest>;

/** What changes in one step: what's left out stays, and a null in `data` removes that field. */
export const ChangeFlowStepRequest = z.strictObject({
  name: Text.optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});
export type ChangeFlowStepRequest = z.infer<typeof ChangeFlowStepRequest>;

/** The reply to a change of part of a flow: the new version and the fields that differ now. */
export const FlowChange = z.object({ id: FlowId, version: z.string(), changed: z.array(z.string()) });
export type FlowChange = z.infer<typeof FlowChange>;

/** What a session is sent, or reads, to follow a flow. */
export const FlowPrompt = z.object({ id: FlowId, name: z.string(), prompt: z.string() });
export type FlowPrompt = z.infer<typeof FlowPrompt>;

/** The workflows a space uses: those it has run, fetched or made, and those its schedules run. */
export const SpaceWorkflows = z.array(z.object({ id: FlowId, scheduled: z.boolean() }));
export type SpaceWorkflows = z.infer<typeof SpaceWorkflows>;
