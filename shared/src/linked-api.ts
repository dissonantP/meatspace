import { z } from "zod";
import { ActivityPage } from "./activity";
import { AgentSession, SessionEvent } from "./agents";
import { DocFile, DocFolderContents, DocTree, FileEntry } from "./docs";
import { LinkSite } from "./linked";
import { TrackerBoard } from "./requests";
import { SpaceTree } from "./space-state";
import { Attachment } from "./spaces";
import { TaskView, TaskViewList } from "./tasks";
import { Terminal, TerminalList } from "./terminals";
import { FinishedAgents, SessionWork } from "./workflows";

/**
 * The routes of a Meatspace's own API that the user of a linked one reaches, when it lets them operate its spaces. The
 * side asked refuses whatever isn't listed here, and the side asking checks every answer against the schema given here
 * before its own web app sees it. A route is added here and nowhere else.
 */

/** What a route answers with: JSON of a shape, a stream of session events or of a terminal, or nothing to read. */
export type LinkAnswer = z.ZodType | "events" | "terminal" | "nothing" | "bytes";

/**
 * What the side asked checks or keeps back on a route, beyond the link letting its user operate: the mode or the answer
 * against the loosest mode given, a queued message that's another link's (`entry`) or that this link didn't send
 * (`own`), and what a turn with another link shows (`tree`, `work`). Schedules, terminals and the tracker aren't under
 * their space's path, so which space each is of is looked up (see server/src/linked/operated-schedules.ts,
 * operated-terminals.ts and operated-tracker.ts). `typed`, what goes into a terminal, is of one the link has open.
 */
export type LinkGuard =
  | "mode"
  | "permission"
  | "entry"
  | "own"
  | "session"
  | "tree"
  | "work"
  | "runs"
  | "write"
  | "needs-you"
  | "site"
  | TerminalGuard
  | ScheduleGuard
  | TrackerGuard;

export const TERMINAL_GUARDS = ["terminals", "new-terminal", "terminal", "typed"] as const;
export type TerminalGuard = (typeof TERMINAL_GUARDS)[number];

export const SCHEDULE_GUARDS = [
  "schedules",
  "schedule",
  "new-schedule",
  "change-schedule",
  "run-schedule",
  "schedule-log",
] as const;
export type ScheduleGuard = (typeof SCHEDULE_GUARDS)[number];

export const TRACKER_GUARDS = ["board", "boards", "add-task", "change-task", "remove-task", "aside"] as const;
export type TrackerGuard = (typeof TRACKER_GUARDS)[number];

type Method = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

/** `query`: the parts of one that are passed on with it; the rest is left out. */
type Route = [method: Method, path: string, answer: LinkAnswer, guard?: LinkGuard | undefined, query?: string[]];

const AGENT = "spaces/:space/agent";

export const ROUTES: Route[] = [
  ["GET", "spaces", SpaceTree, "tree"],
  // Of a space's settings, only its "needs you" mark.
  ["PATCH", "spaces/:space", "nothing", "needs-you"],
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
  // Where the space's Site is served for this link: its pages never go over it (see server/src/linked/sites.ts).
  ["GET", "spaces/:space/site", LinkSite, "site"],
  ["GET", "spaces/:space/doc-tree", DocTree],
  ["GET", "spaces/:space/docs/*name", DocFile],
  ["PUT", "spaces/:space/docs/*name", DocFile, "write"],
  ["DELETE", "spaces/:space/docs/*name", "nothing", "write"],
  ["POST", "spaces/:space/move-doc", "nothing", "write"],
  ["POST", "spaces/:space/doc-folders", "nothing", "write"],
  ["GET", "spaces/:space/doc-folders/*name", DocFolderContents],
  ["DELETE", "spaces/:space/doc-folders/*name", "nothing", "write"],
  ["POST", "spaces/:space/move-doc-folder", "nothing", "write"],
  ["GET", "spaces/:space/files", z.array(FileEntry), undefined, ["dir"]],
  ["GET", "spaces/:space/text/*name", DocFile],
  ["PUT", "spaces/:space/text/*name", DocFile, "write"],
  ["GET", "spaces/:space/file/*name", "bytes", undefined, ["download"]],
  ["HEAD", "spaces/:space/file/*name", "bytes", undefined, ["download"]],
  ["GET", "spaces/:space/attachment/*name", "bytes", undefined, ["download"]],
  ["HEAD", "spaces/:space/attachment/*name", "bytes", undefined, ["download"]],
  ["GET", "requests", TrackerBoard, "board", ["space", "older"]],
  // All the shown spaces' at once. Its own path, so that a release from before says it needs an update.
  ["GET", "requests/all", TrackerBoard, "boards", ["older"]],
  ["POST", "requests", z.object({ id: z.string() }), "add-task"],
  ["POST", "requests/aside", "nothing", "aside"],
  ["PATCH", "requests/:request", "nothing", "change-task"],
  ["DELETE", "requests/:request", "nothing", "remove-task"],
  ["GET", "tasks", TaskViewList, "schedules", ["space"]],
  ["POST", "tasks", TaskView, "new-schedule"],
  ["GET", "tasks/:task", TaskView, "schedule"],
  ["PUT", "tasks/:task", TaskView, "change-schedule"],
  ["DELETE", "tasks/:task", "nothing", "schedule"],
  ["POST", "tasks/:task/run", "nothing", "run-schedule"],
  ["POST", "tasks/:task/stop", "nothing", "schedule"],
  ["GET", "activity/sessions/:log", ActivityPage, "schedule-log", ["latest"]],
  ["GET", "terminals", TerminalList, "terminals", ["space"]],
  ["POST", "terminals", Terminal, "new-terminal"],
  ["GET", "terminals/:terminal", Terminal, "terminal"],
  ["PATCH", "terminals/:terminal", Terminal, "terminal"],
  ["DELETE", "terminals/:terminal", "nothing", "terminal"],
  // Over a link the stream is these three, as only calls of the API go over one, not a WebSocket.
  ["GET", "terminals/:terminal/output", "terminal", "terminal"],
  ["POST", "terminals/:terminal/input", "nothing", "typed"],
  ["POST", "terminals/:terminal/size", "nothing", "typed"],
];

/** All that can be changed of a space over a link. */
export const LinkNeedsYou = z.strictObject({ settings: z.strictObject({ needsYou: z.boolean() }) });

/** A part of a path: an id, never one that would climb out of its place or start a query. */
const PART = "(?!\\.{1,2}(?:/|$))(?:[A-Za-z0-9._~:@!-]|%3A|%40|%20)+";

/** A path in a folder, each part of it as a URL has it. */
const REST = "[^?#]+";

const PATTERNS = ROUTES.map(([method, path, answer, guard, query = []]) => ({
  method,
  answer,
  guard,
  query,
  pattern: new RegExp(
    `^${path.replace(/([:*])([a-z]+)/g, (_, kind, name) => `(?<${name}>${kind === ":" ? PART : REST})`)}$`,
  ),
}));

/** The listed route that `method` and `path` (after `/api/`, without its query) ask for, if they're one. */
export const linkApiRoute = (method: string, path: string) => {
  for (const route of PATTERNS) {
    const found = route.method === method ? route.pattern.exec(path) : null;
    if (found) return { answer: route.answer, guard: route.guard, query: route.query, params: { ...found.groups } };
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
