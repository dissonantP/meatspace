import { createHash } from "node:crypto";

/** A text file's version: a hash of its text, so a save can tell whether the file changed since it was loaded. */
export const versionOf = (text: string) => createHash("sha256").update(text).digest("base64url").slice(0, 16);
