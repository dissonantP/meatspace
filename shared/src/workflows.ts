import { z } from "zod";

/**
 * `done`; `running` (its transcript was written to lately); `waiting` (a workflow agent that's
 * quiet and unfinished while its run goes on); `stalled` (it never finished and has gone quiet, e.g. a restart killed
 * it); or `stopped` (a workflow that ended without completing: failed or killed).
 */
export const WorkStatus = z.enum(["running", "waiting", "done", "stalled", "stopped"]);
export type WorkStatus = z.infer<typeof WorkStatus>;

/** One agent of a workflow run: its label and phase, and once it's done a short summary of its result. */
export const WorkflowAgent = z.object({
  id: z.string(),
  label: z.string(),
  phase: z.string().optional(),
  status: WorkStatus,
  result: z.string().optional(),
});
export type WorkflowAgent = z.infer<typeof WorkflowAgent>;

/** A Workflow run of the session (the Workflow tool) that's going. */
export const WorkflowRun = z.object({
  id: z.string(),
  /** The summary the run was launched with, if the session's transcript has it. */
  name: z.string().optional(),
  /** The id of the background task that runs it, which the background-work list uses as its task id. */
  taskId: z.string().optional(),
  status: WorkStatus,
  /** The phase the run is in. */
  phase: z.string().optional(),
  /** The unfinished agents: running ones first, then the rest, each in the order they started. */
  agents: z.array(WorkflowAgent),
  /** How many agents have finished; they're read separately (`FinishedAgents`), so polls stay small. */
  done: z.number(),
});
export type WorkflowRun = z.infer<typeof WorkflowRun>;

/** A run's finished agents, in the order they started. */
export const FinishedAgents = z.array(WorkflowAgent);

/** A subagent the session started with the Agent tool (not in a workflow). */
export const SubagentRun = z.object({
  id: z.string(),
  description: z.string(),
  status: WorkStatus,
  /** The id of the Agent call that launched it, which the background-work list uses as its task id. */
  toolUseId: z.string().optional(),
});
export type SubagentRun = z.infer<typeof SubagentRun>;

/**
 * What a space's agent delegated in-session, from Claude Code's transcripts and still going, newest first.
 * `unavailable` says why there's
 * nothing to show when the transcripts aren't on this machine (the space's host is remote).
 */
export const SessionWork = z.object({
  workflows: z.array(WorkflowRun),
  subagents: z.array(SubagentRun),
  unavailable: z.string().optional(),
});
export type SessionWork = z.infer<typeof SessionWork>;
