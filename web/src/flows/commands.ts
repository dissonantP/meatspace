import { type acp, FlowList, type FlowSummary } from "@meatspace/shared";
import { useEffect, useMemo } from "react";
import { useList } from "../useList";

/** The agent's commands, then the user's workflows; a skill or command with a workflow's name wins. */
export function withWorkflows(commands: acp.AvailableCommand[], flows: FlowSummary[]): acp.AvailableCommand[] {
  const taken = new Set(commands.map((c) => c.name));
  const added = flows
    // One from another machine isn't offered here until the user saves it.
    .filter((f) => !taken.has(f.name) && !f.fromHost)
    .map((f) => ({ name: f.name, description: f.description ?? "", _meta: { workflow: true } }));
  return [...commands, ...added];
}

const parseFlows = (body: unknown) => FlowList.parse(body);

/**
 * What `/` offers in a space's chat, the workflows read again each time a command is `typing`. None of
 * them for an agent on another machine, where they don't run.
 */
export function useWorkflowCommands(commands: acp.AvailableCommand[], remote: boolean, typing: boolean) {
  const { list, refresh } = useList("/api/flows", parseFlows);
  useEffect(() => {
    if (typing) void refresh();
  }, [typing, refresh]);
  return useMemo(() => (remote || !list ? commands : withWorkflows(commands, list)), [commands, list, remote]);
}
