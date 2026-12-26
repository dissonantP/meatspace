import { type AgentSession, RequestTitle } from "@meatspace/shared";
import { z } from "zod";
import type { Tracker } from "../requests/tracker";
import { ChainError } from "./chain";
import { hostOf } from "./task-list";
import type { Tool } from "./tools";

/** What every agent's instructions say about the tracker. */
export const TRACKER_INSTRUCTIONS =
  "tracker: the user's board of what they've asked for across all spaces, one card per request, which each space's agent keeps for what the user asks there. When they ask you for something to be done, add a card before you start, and finish it once all of it is done, including what you handed to others. What they add to or change about something that has a card belongs to that card: resume it if you've moved on or finished it. When a card can't go on without them, block it, saying what it needs. List your cards first if you're not sure what's there. Link the board as /tracker, and one space's as /tracker/<spaceId>: tapped in the app, it opens there.";

const FULL = "your space has too many open cards: finish those that are done first";

/**
 * Registers the tracker tool, for the cards the user asked the calling session's space for. An agent on another machine
 * (`remote`) can't remove any. `within` refuses a machine that has sent too much.
 */
export function trackerTool(
  tool: Tool,
  tracker: Tracker,
  mine: () => Pick<AgentSession, "id" | "spaceId" | "host">,
  { remote = false, within = () => {} }: { remote?: boolean; within?: () => void } = {},
) {
  tool(
    "tracker",
    `Keep your space's cards on the user's tracker: one card for each thing the user asked you for, in their words, not one for each of your steps. No card for a question or chat, nor for work another agent gave you: that belongs to the card of the space the user asked. \`add\`: a new card, with its \`title\`. \`finish\`: all of it is done. \`block\`: it can't go on without the user; \`needs\` says in a few words what they have to do or decide. That's over by itself once they write. \`resume\`: you're going on with an earlier card, finished or not, rather than the last one. ${remote ? "" : "`remove`: the user called it off, or it was never a request. "}These take the card's \`id\`, from \`add\` or \`list\`.`,
    {
      action: z.enum(["list", "add", "finish", "block", "resume", ...(remote ? [] : ["remove"])]),
      id: z.string().optional(),
      title: RequestTitle.optional(),
      needs: z.string().trim().min(1).max(200).optional(),
    },
    ({ action, id, title, needs }) => {
      const { spaceId, ...self } = mine();
      const host = hostOf(self);
      if (!spaceId) throw new ChainError("you aren't a space's agent");
      if (action === "list")
        return tracker.of(spaceId).map((r) => ({
          id: r.id,
          // Neither machine trusts the other: an agent isn't given what one on another machine wrote.
          title: r.byUser || r.host === host ? r.title : "(written on another machine; the user can see it)",
          finished: !!r.doneAt,
        }));
      if (action === "add") {
        if (!title) throw new ChainError("a new card needs a title");
        if (tracker.isFull(spaceId)) throw new ChainError(FULL);
        within();
        return { id: tracker.add(spaceId, title, host).id };
      }
      // One finished too long ago to be listed too: the user's feedback can be about it.
      const card = tracker.requests.find((r) => r.id === id && r.home === spaceId);
      if (!card) throw new ChainError("no such card of your space's: list them first");
      if (action === "block" && card.doneAt) throw new ChainError("that card is finished: resume it first");
      if (action === "block" && !needs) throw new ChainError("say what it needs the user for, in needs");
      if (action === "resume" && card.doneAt && tracker.isFull(spaceId)) throw new ChainError(FULL);
      within();
      if (action === "finish") tracker.finish(card.id, spaceId);
      if (action === "block" && needs) tracker.block(spaceId, card.id, needs, self.id);
      if (action === "resume") tracker.resume(spaceId, card.id);
      if (action === "remove") tracker.remove(card.id, spaceId);
      return { id: card.id, done: action };
    },
  );
}
