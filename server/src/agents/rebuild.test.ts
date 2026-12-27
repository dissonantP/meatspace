import { ACTIVITY_VERSION, type ActivityEvent, type ActivityPayload } from "@meatspace/shared";
import { expect, test } from "vitest";
import { rebuild } from "./rebuild";

const replyAfter = (...payloads: ActivityPayload[]) =>
  rebuild(
    payloads.map(
      (p, i): ActivityEvent => ({ v: ACTIVITY_VERSION, sessionId: "s", seq: i + 1, pos: i + 1, ts: "", ...p }),
    ),
  ).turn.reply;

test("the log gives whom the running turn's reply is for, and whether it asked anything", () => {
  const agents: ActivityPayload = { type: "prompt", text: "hi", byAgent: true };
  const steered: ActivityPayload = { type: "prompt", text: "wait", steering: true, answersUser: true };
  const nobody = { answersUser: false, byAgent: false, asked: false };

  expect(replyAfter(agents)).toEqual({ ...nobody, byAgent: true });
  expect(replyAfter(agents, steered)).toEqual({ ...nobody, byAgent: true, answersUser: true });
  expect(replyAfter(agents, { type: "needs_you" })).toEqual({ ...nobody, byAgent: true, asked: true });
  expect(replyAfter(agents, { type: "question_request", requestId: "q", message: "?" })).toMatchObject({ asked: true });
  expect(replyAfter(agents, steered, { type: "turn_end", stopReason: "end_turn" })).toEqual(nobody);
  // A turn that's run again after a login answers whoever it did the first time.
  expect(
    replyAfter(agents, steered, { type: "turn_over" }, { type: "turn_retry", fromUser: false, update: false }),
  ).toEqual({ ...nobody, byAgent: true, answersUser: true });
});
