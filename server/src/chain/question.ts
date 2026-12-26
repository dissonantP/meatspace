/** A text's last paragraph, for the question it ends with. */
export const lastParagraph = (text: string) =>
  text
    .trim()
    .split(/\n\s*\n/)
    .at(-1) ?? "";

const CODE_BLOCK = /```[\s\S]*?(?:```|$)/g;
/** A question mark at the very end, give or take closing marks such as `**` and `)`. */
const QUESTION_END = /\?[\s*_)\]"'”’]*$/;

/** The last paragraph of a reply that ends by asking something, also if only the code it's about comes after. */
export function closingQuestion(reply: string): string | undefined {
  const last = lastParagraph(reply.replace(CODE_BLOCK, "\n\n"));
  return QUESTION_END.test(last) ? last : undefined;
}
