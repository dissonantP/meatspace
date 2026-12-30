import { z } from "zod";
import { AgentSession, SessionEvent } from "./agents";
import { DocFile, DocFolderContents, DocTree, FileEntry } from "./docs";
import { SpaceTree } from "./space-state";
import { Attachment } from "./spaces";
import { FinishedAgents, SessionWork } from "./workflows";

/**
 * The routes of a Meatspace's own API that the user of a linked one reaches, when it lets them operate its spaces. The
 * side asked refuses whatever isn't listed here, and the side asking checks every answer against the schema given here
 * before its own web app sees it. A route is added here and nowhere else.
 */

/** What a route answers with: JSON of a shape, a stream of session events, or nothing to read. */
export type LinkAnswer = z.ZodType | "events" | "nothing" | "bytes";

/**
 * What the side asked checks or keeps back on a route, beyond the link letting its user operate: the mode or the answer
 * against the loosest mode given, a queued message that's another link's (`entry`) or that this link didn't send
 * (`own`), and what a turn with another link shows (`tree`, `work`).
 */
export type LinkGuard = "mode" | "permission" | "entry" | "own" | "session" | "tree" | "work" | "runs" | "write";

type Method = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

type Route = [method: Method, path: string, answer: LinkAnswer, guard?: LinkGuard];

const AGENT = "spaces/:space/agent";

const ROUTES: Route[] = [
  ["GET", "spaces", SpaceTree, "tree"],
  ["GET", AGENT, AgentSession.nullable(), "session"],
  ["GET", `${AGENT}/events`, "events"],
  ["GET", `${AGENT}/work`, SessionWork, "work"],
  ["GET", `${AGENT}/work/:run`, FinishedAgents, "runs"],
  ["POST", `${AGENT}/cancel`, "nothing"],
  ["POST", `${AGENT}/restart`, "nothing"],
  ["POST", `${AGENT}/new-conversation`, "nothing"],
  ["PUT", `${AGENT}/mode`, "nothing", "mode"],
  ["PUT", `${AGENT}/model`, "nothing"],
  ["PUT", `${AGENT}/effort`, "nothing"],
  ["PATCH", `${AGENT}/queue/:entry`, "nothing", "own"],
  ["POST", `${AGENT}/queue/:entry/send-now`, "nothing", "entry"],
  ["POST", `${AGENT}/queue/:entry/move`, "nothing", "entry"],
  ["DELETE", `${AGENT}/queue/:entry`, "nothing", "entry"],
  ["POST", `${AGENT}/permissions/:request`, "nothing", "permission"],
  ["POST", `${AGENT}/questions/:request`, "nothing"],
  ["POST", "spaces/:space/attachments", Attachment],
  ["GET", "spaces/:space/doc-tree", DocTree],
  ["GET", "spaces/:space/docs/*name", DocFile],
  ["PUT", "spaces/:space/docs/*name", DocFile, "write"],
  ["DELETE", "spaces/:space/docs/*name", "nothing", "write"],
  ["POST", "spaces/:space/move-doc", "nothing", "write"],
  ["POST", "spaces/:space/doc-folders", "nothing", "write"],
  ["GET", "spaces/:space/doc-folders/*name", DocFolderContents],
  ["DELETE", "spaces/:space/doc-folders/*name", "nothing", "write"],
  ["POST", "spaces/:space/move-doc-folder", "nothing", "write"],
  ["GET", "spaces/:space/files", z.array(FileEntry)],
  ["GET", "spaces/:space/text/*name", DocFile],
  ["PUT", "spaces/:space/text/*name", DocFile, "write"],
  ["GET", "spaces/:space/file/*name", "bytes"],
  ["HEAD", "spaces/:space/file/*name", "bytes"],
  ["GET", "spaces/:space/attachment/*name", "bytes"],
  ["HEAD", "spaces/:space/attachment/*name", "bytes"],
];

/** The only parts of a query that are passed on: which folder to list, and saving a file instead of showing it. */
export const LINK_QUERY = ["dir", "download"];

/** A part of a path: an id, never one that would climb out of its place or start a query. */
const PART = "(?!\\.{1,2}(?:/|$))(?:[A-Za-z0-9._~:@!-]|%3A|%40|%20)+";

/** A path in a folder, each part of it as a URL has it. */
const REST = "[^?#]+";

const PATTERNS = ROUTES.map(([method, path, answer, guard]) => ({
  method,
  answer,
  guard,
  pattern: new RegExp(
    `^${path.replace(/([:*])([a-z]+)/g, (_, kind, name) => `(?<${name}>${kind === ":" ? PART : REST})`)}$`,
  ),
}));

/** The listed route that `method` and `path` (after `/api/`, without its query) ask for, if they're one. */
export const linkApiRoute = (method: string, path: string) => {
  for (const route of PATTERNS) {
    const found = route.method === method ? route.pattern.exec(path) : null;
    if (found) return { answer: route.answer, guard: route.guard, params: { ...found.groups } };
  }
  return undefined;
};

/** The most a call's body may be: an attached file in base64. */
export const LINK_API_BODY = 41 * 1024 * 1024;

export const LinkApiCall = z.object({
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().max(4000),
  /** The version a save was made from. */
  ifMatch: z.string().max(200).optional(),
  body: z.string().max(LINK_API_BODY).optional(),
});
export type LinkApiCall = z.infer<typeof LinkApiCall>;

/** One event of a session's stream from another Meatspace, if it's one that's understood here. */
export const readLinkEvent = (data: string): SessionEvent | undefined => {
  try {
    return SessionEvent.safeParse(JSON.parse(data)).data;
  } catch {
    return undefined;
  }
};
