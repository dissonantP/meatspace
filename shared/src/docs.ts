import { z } from "zod";

/**
 * A doc's name: its path in the space's folder without `.md`, with `/` between folders
 * (`notes/2026/plan`). No backslashes, control characters, empty parts or parts starting with a
 * dot, nor what a wiki link gives meaning to (label, header, position, brackets), so every doc can
 * be linked to.
 */
export const DocName = z
  .string()
  .trim()
  .min(1, "a name is required")
  .regex(/^[^\\\p{Cc}|#@^[\]]+$/u, "names can't have backslashes, control characters or any of | # @ ^ [ ]")
  .refine(
    (n) => n.split("/").every((p) => p !== "" && !p.startsWith(".")),
    "no part of a name can be empty or start with a dot",
  )
  // `a.md` would be the file a.md.md, and a link to it would mean the doc `a`.
  .refine((n) => !n.toLowerCase().endsWith(".md"), "doc names can't end in .md");

/** Whether `name` is a doc name exactly, not one that's only valid once trimmed. */
export const isDocName = (name: string) => DocName.safeParse(name).data === name;

/** One doc as it is on disk, with its version: a save with an older one is refused, so a change made since isn't lost. */
export const DocFile = z.object({ name: z.string(), text: z.string(), version: z.string() });
export type DocFile = z.infer<typeof DocFile>;

/**
 * A space's docs and the folders the docs tree shows: each folder with docs somewhere under it, and
 * each empty one (just made, say), by name like a doc's.
 */
export const DocTree = z.object({ docs: z.array(z.string()), folders: z.array(z.string()) });
export type DocTree = z.infer<typeof DocTree>;

/** What deleting a docs folder takes with it: how many docs, and how many files of any kind. */
export const DocFolderContents = z.object({ docs: z.number().int(), files: z.number().int() });
export type DocFolderContents = z.infer<typeof DocFolderContents>;

/** Renames or moves a doc or a docs folder: `to` is its whole new name, which mustn't be taken. */
export const MoveDocRequest = z.object({ from: DocName, to: DocName });
export type MoveDocRequest = z.infer<typeof MoveDocRequest>;

export const CreateDocFolderRequest = z.object({ name: DocName });
export type CreateDocFolderRequest = z.infer<typeof CreateDocFolderRequest>;

/** One entry of a folder in the space's folder, for Files › All. */
export const FileEntry = z.object({ name: z.string(), folder: z.boolean() });
export type FileEntry = z.infer<typeof FileEntry>;

/** The images Files › All previews, by extension, with what they're served as; any other file is shown as text. */
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
};

/** The image type of the file at `path`, by its extension; undefined if it isn't an image. */
export const imageType = (path: string): string | undefined =>
  path.includes(".") ? IMAGE_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] : undefined;
