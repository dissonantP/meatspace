/** A text's last paragraph, for the question it ends with. */
export const lastParagraph = (text: string) =>
  text
    .trim()
    .split(/\n\s*\n/)
    .at(-1) ?? "";

const CODE_BLOCK = /```[\s\S]*?(?:```|$)/g;
export const withoutCode = (text: string) => text.replace(CODE_BLOCK, "\n\n");
/** A question mark at the very end, give or take closing marks such as `**` and `)`. */
const QUESTION_END = /\?[\s*_)\]"'”’]*$/;

/** The last paragraph of a reply that ends by asking something, also if only the code it's about comes after. */
export function closingQuestion(reply: string): string | undefined {
  const last = lastParagraph(withoutCode(reply));
  return QUESTION_END.test(last) ? last : undefined;
}

/** What a reply asks for: its closing question, or else its last paragraph of words, never the code it ends on. */
export const askedIn = (reply: string) => closingQuestion(reply) ?? lastParagraph(withoutCode(reply));

/** A reply's last `max` characters. One cut inside a code block is reopened, so its code still reads as code. */
export function replyEnd(reply: string, max: number): string {
  const text = reply.trim();
  const fences = text.slice(0, -max).match(/```/g)?.length ?? 0;
  return `${fences % 2 ? "```\n" : ""}${text.slice(-max)}`;
}
