import { AGENT_CLIS, AgentCliStatus } from "@meatspace/shared";
import { useList } from "./useList";

const parseClis = (body: unknown) => AgentCliStatus.array().parse(body);
/** The last agent CLIs found, kept so a form that opens later can offer them at once (finding takes a moment). */
export let lastFound: AgentCliStatus[] | undefined;

/** This machine's agent CLIs, found when it loads; `refresh` finds them again. */
export function useAgentClis() {
  const found = useList("/api/agent-clis", parseClis);
  lastFound = found.list ?? lastFound;
  return found;
}

/** An agent CLI's name, e.g. Claude Code for `claude`; an id Meatspace doesn't know is its own name. */
export const cliName = (id: string) => AGENT_CLIS[id as keyof typeof AGENT_CLIS] ?? id;
