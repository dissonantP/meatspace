import { type ActivityEvent, inboxEntryOf, isQuiet, plainReply, splitBriefings } from "@meatspace/shared";

/** Something the user wrote, and what it answered, if an agent had said or asked something. */
export type UserMessage = { at: string; answering?: string; text: string };

/** What a Site's question sends its space's agent when the user answers it (ask.js, from the site-pages skill). */
const SITE_ANSWER = /^.* answered this question on the Site: "(.*)"\n\n([\s\S]+?)\n\n\(Sent by the Site\./;

/** How much of the end of what an agent said is kept with the user's answer: enough to tell what they answered. */
const ANSWERED = 600;

const siteAnswer = (text: string) => {
  const [, answering, answer] = SITE_ANSWER.exec(text) ?? [];
  return answering && answer ? { answering, text: answer } : undefined;
};

/** An answered form as text: the answer alone, or each with its field when there are several. */
function formAnswer(content = ""): string {
  try {
    const fields = Object.entries(JSON.parse(content) as Record<string, unknown>);
    const value = (v: unknown) => [v].flat().join(", ");
    return fields.map(([k, v]) => (fields.length > 1 ? `${k}: ${value(v)}` : value(v))).join("; ");
  } catch {
    return content; // Cut short in the log.
  }
}

/**
 * The messages the user wrote themselves, in one session's `events`: their prompts (without what Meatspace put on top),
 * and their answers to agents' questions and on Site pages. Never what an agent, a schedule or a script sent. An answer
 * on another machine's Site is left out: it comes by the inbox, where an agent's message could pose as one.
 * `notedSince` is when Meatspace began to note what the user wrote.
 */
export function userMessages(events: ActivityEvent[], notedSince: string): UserMessage[] {
  /** What the agent said last, until something is sent to it. */
  let said: string | undefined;
  const questions = new Map<string, string>();
  return events.flatMap((e): UserMessage[] => {
    if (e.type === "message" && e.role === "agent")
      said = isQuiet(e.text) ? undefined : plainReply(e.text).slice(-ANSWERED);
    if (e.type === "question_request") questions.set(e.requestId, e.message.slice(-ANSWERED));
    if (e.type === "question_answer" && e.action === "accept") {
      const answering = questions.get(e.requestId);
      return [{ at: e.ts, ...(answering && { answering }), text: formAnswer(e.content) }];
    }
    if (e.type !== "prompt") return [];
    const answering = said;
    said = undefined;
    const text = e.ts < notedSince ? wroteBefore(e) : e.wrote;
    return text ? [{ at: e.ts, ...(siteAnswer(text) ?? { ...(answering && { answering }), text }) }] : [];
  });
}

/** What Meatspace itself sent in a turn whose reply is the user's: after a restart, or once the usage limit reset. */
const FROM_MEATSPACE =
  /^(\[Meatspace, not the user\]|Meatspace restarted you|Your turn was cut off|A Meatspace restart)/;

/**
 * What the user wrote in a prompt logged before Meatspace noted that: it's theirs if its reply was owed to them, so an
 * agent's through the App's API is taken for theirs. This can go once the days up to then are written.
 */
function wroteBefore(e: ActivityEvent & { type: "prompt" }): string | undefined {
  if (!e.answersUser || e.byAgent) return undefined;
  const { text } = splitBriefings(e.text);
  return inboxEntryOf(text) || FROM_MEATSPACE.test(text) ? undefined : text;
}

/**
 * Of an agent's `events`, what tells what came of its work: the last thing it said in each turn, and what went wrong.
 * Not the prompts, which are others' words, nor each step, which would take many times what the summarizer reads.
 */
export function outcomes(events: ActivityEvent[]): ActivityEvent[] {
  let said: ActivityEvent | undefined;
  return events.flatMap((e) => {
    if (e.type === "message" && e.role === "agent") said = isQuiet(e.text) ? undefined : e;
    if (e.type === "session_crashed" || e.type === "error") return [e];
    if (e.type !== "turn_end" || !said) return [];
    const last = said;
    said = undefined;
    return [last];
  });
}
