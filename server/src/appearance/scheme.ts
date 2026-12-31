import { SchemeColors, SchemeRequest, TOKEN_GROUPS } from "@meatspace/shared";
import { Hono } from "hono";
import { HostError } from "../agents/host-error";
import { usersOnly } from "../auth/middleware";
import { type Summarizer, SummarizerError } from "../chain/summarizer";
import { withBody } from "../http";
import { errorResponses } from "../spaces/routes";

/** What an agent is asked for a color scheme. */
export function schemePrompt({ description, colors }: SchemeRequest): string {
  const tokens = TOKEN_GROUPS.map(
    (group) => `${group.name}: ${group.tokens.map(([token, label]) => `${token} (${label})`).join(", ")}`,
  );
  return [
    "You pick the colors of a color scheme, dark or light, for a web app that runs coding agents. The user says in their own words what look they want, or what to change.",
    `The user asks: ${JSON.stringify(description)}`,
    "The colors now:",
    JSON.stringify(colors),
    "What each key colors:",
    tokens.join("\n"),
    'Answer with one JSON object and nothing else, giving every one of those keys a color as "#rrggbb", or "#rrggbbaa" where the color now has opacity. A request for a whole look changes all of them; a request for a change keeps the rest as they are. Text must be easy to read. At least 4.5:1 contrast for fg on bg, panel, raised and sunk, and for hl-fg on hl, accent-fg on accent and danger-fg on danger; at least 3:1 for muted on bg and panel, and for link and danger on bg. "sheet" is the background of an agent\'s answer in chat, written on in near-black or near-white: make it clearly light or clearly dark. The state and space colors must be told apart from each other.',
  ].join("\n\n");
}

/** The colors in an agent's answer, and nothing else of it; undefined unless it has every one. */
export function colorsIn(answer: string) {
  try {
    const json = answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1);
    return SchemeColors.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}

/** POST /api/scheme: an agent's colors for a look described in words. The user's alone; nothing is kept here. */
export const schemeRoutes = (write?: Summarizer) =>
  new Hono().onError(errorResponses).post("/", usersOnly, withBody(SchemeRequest), async (c) => {
    if (!write) return c.json({ error: "no agent can pick colors here" }, 501);
    let answer: string;
    try {
      answer = await write(schemePrompt(c.var.body));
    } catch (e) {
      if (e instanceof SummarizerError || e instanceof HostError) return c.json({ error: e.message }, 502);
      throw e;
    }
    const colors = colorsIn(answer);
    if (!colors) return c.json({ error: "The agent didn't answer with a full set of colors. Ask again." }, 502);
    return c.json({ colors });
  });
