import type { AgentCliId } from "@meatspace/shared";
import { z } from "zod";

// How a client of release 8 or older is asked for agent processes; since then what runs them is attached to
// (holder-api.ts). The server is the ACP client then. An agent's input and output are one request that streams both ways; when
// the connection drops the process goes on, and the next such request takes up both streams where they were.
//
//   POST   /agents/<cli>?run=…          starts it; `run` is this run of the server, whose earlier runs' agents end
//   POST   /agents/<cli>/<id>/io?received=…   body: its input; answer: its output from `received` on
//   POST   /agents/<cli>/<id>/ack?received=…  what the server has of its output
//   GET    /agents/<cli>/<id>           how it is
//   DELETE /agents/<cli>/<id>           ends it
//   DELETE /agents                      ends all, as the server lets the machine go

export const AGENTS = "/agents";

export const agentPath = (cli: AgentCliId, id?: string, action?: "io" | "ack") =>
  [AGENTS, cli, id, action].filter(Boolean).join("/");

/** The requests and notifications of ACP that the server makes of one. `mcp/message` carries its tools' own. */
export const METHODS = new Set([
  "initialize",
  "session/new",
  "session/load",
  "session/close",
  "session/prompt",
  "session/cancel",
  "session/set_mode",
  "session/set_config_option",
  "_session/steering",
  "mcp/message",
  "auth/status",
  "$/cancel_request",
]);

export const Started = z.object({ id: z.string() });
export type Started = z.infer<typeof Started>;
/** How much of its input the client has, on the answers to `io` and `ack`. */
export const TAKEN_HEADER = "x-taken";

export const AgentState = z.object({
  /** How much output it has given in all. */
  sent: z.number().int(),
  exit: z
    .object({
      code: z.number().nullable(),
      signal: z.string().nullable(),
      /** The last line of its stderr, or why it couldn't be started. */
      error: z.string().optional(),
    })
    .optional(),
});
export type AgentState = z.infer<typeof AgentState>;
