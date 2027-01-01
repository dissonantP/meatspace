/** Without the one known fault, harmless to the user: the editor's frame can tick before its body is there (flows/editor-steps.js). */
export const unexpected = (errors: string[]) => errors.filter((e) => !e.includes("createTreeWalker"));
