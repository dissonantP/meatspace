import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { CodexInfo, OwnFiles, OwnFilesRequest, SharedResult, SharedSet, SystemLoad } from "@meatspace/shared";
import { z } from "zod";
import { PROTOCOL } from "../machines/hello";
import { OPTIONS, Sent } from "../machines/holder-api";
import { Head, Said } from "../machines/holder-says";
import { LentLogin, LoginAnswer } from "../machines/login-api";
import { SiteMessages, SitesThere } from "../machines/sites-api";
import { MachineTerminal, MachineTerminalChange, MachineTerminalRequest } from "../machines/terminals-api";
import { Failure, FILES, RECORDS, WORK } from "../machines/work-api";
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
  system: SystemLoad,
  "shared instructions": SharedSet,
  "shared result": SharedResult,
  "own files request": OwnFilesRequest,
  "own files": OwnFiles,
  "claude login": LentLogin,
  "claude login answer": LoginAnswer,
  "to what runs the agents": Sent,
  "what runs the agents": Head,
  "from what runs the agents": Said,
  "terminal request": MachineTerminalRequest,
  "terminal change": MachineTerminalChange,
  terminal: MachineTerminal,
  sites: SitesThere,
  "site messages": SiteMessages,
  failure: Failure,
  ...calls("work", WORK),
  ...calls("files", FILES),
  ...calls("records", RECORDS),
});

/** What a release of the client says to the server and takes from it, kept in ./releases once machines may have it. */
export const releaseRecord = () => ({
  release: RELEASE,
  protocol: PROTOCOL,
  /** The rest of what passes between them, each by a name of its own. */
  exchanged: Object.fromEntries(Object.entries(exchanged()).map(([name, schema]) => [name, jsonSchema(schema)])),
  sessions: { claude: jsonSchema(ClaudeSession), codex: jsonSchema(CodexSession) },
});
/** `methods`: of one of release 8 or older, the ACP requests it takes (../machines/agents-api.ts). */
export type ReleaseRecord = ReturnType<typeof releaseRecord> & { methods?: string[] };

export const recordFile = (release: number) => new URL(`./releases/${release}.json`, import.meta.url);
