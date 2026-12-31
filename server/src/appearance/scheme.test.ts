import { COLOR_TOKENS } from "@meatspace/shared";
import { Hono } from "hono";
import { expect, test } from "vitest";
import { colorsIn, schemePrompt, schemeRoutes } from "./scheme";

const colors = Object.fromEntries(COLOR_TOKENS.map((token) => [token, "#112233"]));
const ask = (app: Hono, body: unknown) =>
  app.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("only the colors are read from an answer, and only a full set of hex ones", () => {
  const answer = `Here you go:\n\`\`\`json\n${JSON.stringify({ ...colors, bg: "#AABBCC", note: "run this" })}\n\`\`\``;
  expect(colorsIn(answer)).toEqual({ ...colors, bg: "#aabbcc" });
  const { bg: _, ...rest } = colors;
  expect(colorsIn(JSON.stringify(rest))).toBeUndefined();
  expect(colorsIn(JSON.stringify({ ...colors, bg: "red; } body { display: none" }))).toBeUndefined();
  expect(colorsIn("I can't do that.")).toBeUndefined();
});

test("the agent is given the words and the colors now, and answers with colors", async () => {
  const prompts: string[] = [];
  const app = schemeRoutes(async (prompt) => {
    prompts.push(prompt);
    return JSON.stringify({ ...colors, extra: "no" });
  });
  const res = await ask(app, { description: "a forest at night", colors });
  expect(await res.json()).toEqual({ colors });
  expect(prompts[0]).toBe(schemePrompt({ description: "a forest at night", colors: colors as never }));
  expect(prompts[0]).toContain('"a forest at night"');
});

test("an answer without colors is an error, an agent's token is refused, and nothing but the two fields is taken", async () => {
  const app = schemeRoutes(async () => "no");
  expect((await ask(app, { description: "dark", colors })).status).toBe(502);
  expect((await ask(app, { description: "  ", colors })).status).toBe(400);
  expect((await ask(app, { description: "dark", colors, model: "x" })).status).toBe(400);
  const asAgent = new Hono<{ Variables: { agentSession: string } }>()
    .use(async (c, next) => {
      c.set("agentSession", "a");
      await next();
    })
    .route("/", app);
  expect((await ask(asAgent as never, { description: "dark", colors })).status).toBe(403);
});
