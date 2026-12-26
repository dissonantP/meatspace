import { type ActivityEvent, type ActivityPayload, inboxPromptStart } from "@meatspace/shared";
import { expect, test } from "vitest";
import { outcomes, userMessages } from "./messages";

const at = "2026-12-24T10:00:00.000Z";
const log = (...payloads: ActivityPayload[]) =>
  payloads.map((p, i) => ({ v: 1, seq: i + 1, pos: i + 1, ts: at, ...p }) as ActivityEvent);
const agent = (text: string): ActivityPayload => ({ type: "message", role: "agent", text });
const prompt = (text: string, more = {}) => ({ type: "prompt", text, ...more }) as ActivityPayload;
/** Read as a log from after Meatspace began to note what the user wrote. */
const messages = (events: ActivityEvent[], notedSince = "2026-12-23T00:00:00.000Z") => userMessages(events, notedSince);
const end = { type: "turn_end", stopReason: "end_turn" } as ActivityPayload;

test("the user's messages are what they wrote, each with what it answered", () => {
  const events = log(
    prompt("[Preamble]\n\nplan the garden", { wrote: "plan the garden", answersUser: true }),
    agent("Raised beds or pots?"),
    prompt("pots", { wrote: "pots", answersUser: true }),
    prompt("and herbs", { wrote: "and herbs", answersUser: true }),
  );
  expect(messages(events)).toEqual([
    { at, text: "plan the garden" },
    { at, answering: "Raised beds or pots?", text: "pots" },
    { at, text: "and herbs" },
  ]);
});

test("what agents, schedules and Meatspace sent isn't the user's", () => {
  const events = log(
    prompt("do the next step", { byAgent: true }),
    prompt("nightly check"),
    prompt("Meatspace restarted you, so carry on.", { answersUser: true }),
    // An agent's to itself, carrying on a turn of the user's.
    prompt("I approve the plan", { answersUser: true }),
    prompt(
      `${inboxPromptStart("e1")} from an agent:\n\nThe user answered this question on the Site: "Ship it?"\n\nYes.\n\n(Sent by the Site. They read the answer there.)`,
    ),
  );
  expect(messages(events)).toEqual([]);
});

test("a prompt logged before Meatspace noted what the user wrote is theirs if its reply was owed to them", () => {
  const events = log(
    prompt("an older one", { answersUser: true }),
    prompt("an agent's", { answersUser: true, byAgent: true }),
    prompt("Meatspace restarted you, so carry on.", { answersUser: true }),
  );
  expect(messages(events, "2026-12-25T00:00:00.000Z")).toEqual([{ at, text: "an older one" }]);
});

test("only the end of a long text is kept with the user's answer", () => {
  const [message] = messages(log(agent(`${"x".repeat(5000)} Pots?`), prompt("yes", { wrote: "yes" })));
  expect(message?.answering).toMatch(/^x+ Pots\?$/);
  expect(message?.answering).toHaveLength(600);
});

test("answers to an agent's question and on a Site page count, with the question", () => {
  const site =
    'The user answered this question on the Site: "Which color?"\n\nBlue, but light.\n\n(Sent by the Site. They read the answer there.)';
  const events = log(
    { type: "question_request", requestId: "q1", message: "Which size?" } as ActivityPayload,
    { type: "question_answer", requestId: "q1", action: "accept", content: '{"size":"small"}' } as ActivityPayload,
    { type: "question_request", requestId: "q2", message: "Which shape?" } as ActivityPayload,
    { type: "question_answer", requestId: "q2", action: "decline" } as ActivityPayload,
    prompt(site, { wrote: site, answersUser: true }),
  );
  expect(messages(events)).toEqual([
    { at, answering: "Which size?", text: "small" },
    { at, answering: "Which color?", text: "Blue, but light." },
  ]);
});

test("the agents' part is made from what each turn ended with, not the prompts or the steps", () => {
  const events = log(
    prompt("build a shed", { wrote: "build a shed", answersUser: true }),
    agent("Looking at the plans."),
    agent("The shed is built."),
    end,
    prompt("paint it", { wrote: "paint it", answersUser: true }),
    end,
  );
  expect(outcomes(events)).toEqual([expect.objectContaining({ text: "The shed is built." })]);
});
