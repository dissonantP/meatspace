import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { CodexInfo } from "@meatspace/shared";
import { z } from "zod";
import { AgentState, Started } from "../machines/agents-api";
import { PROTOCOL } from "../machines/handshake";
import { HandlerAnswer, HandlerRequest, Runs } from "../machines/site-api";
import { MachineTerminal, MachineTerminalChange, MachineTerminalRequest } from "../machines/terminals-api";
import { Failure, FILES, RECORDS, WORK } from "../machines/work-api";
import { METHODS, OPTIONS } from "./agent-input";
import { ClaudeSession, CodexSession } from "./agent-rules";
import { RELEASE } from "./release";

// "any": a call that answers nothing.
const jsonSchema = (schema: z.ZodType) => z.toJSONSchema(schema, { unrepresentable: "any" });

const calls = (kind: string, api: Record<string, { args: z.ZodType; result: z.ZodType }>) =>
  Object.fromEntries(
    Object.entries(api).flatMap(([name, { args, result }]) => [
      [`${kind}.${name} args`, args],
      [`${kind}.${name} result`, result],
    ]),
  );

const exchanged = (): Record<string, z.ZodType> => ({
  "ACP version": z.literal(PROTOCOL_VERSION),
  "session options": z.enum(OPTIONS),
  codex: CodexInfo,
  "agent started": Started,
  "agent state": AgentState,
  "terminal request": MachineTerminalRequest,
  "terminal change": MachineTerminalChange,
  terminal: MachineTerminal,
  "site runs": Runs,
  "site handler request": HandlerRequest,
  "site handler answer": HandlerAnswer,
  failure: Failure,
  ...calls("work", WORK),
  ...calls("files", FILES),
  ...calls("records", RECORDS),
});

/** What a release of the client says to the server and takes from it, kept in ./releases once machines may have it. */
export const releaseRecord = () => ({
  release: RELEASE,
  protocol: PROTOCOL,
  methods: [...METHODS].sort(),
  /** The rest of what passes between them, each by a name of its own. */
  exchanged: Object.fromEntries(Object.entries(exchanged()).map(([name, schema]) => [name, jsonSchema(schema)])),
  sessions: { claude: jsonSchema(ClaudeSession), codex: jsonSchema(CodexSession) },
});
export type ReleaseRecord = ReturnType<typeof releaseRecord>;

export const recordFile = (release: number) => new URL(`./releases/${release}.json`, import.meta.url);
