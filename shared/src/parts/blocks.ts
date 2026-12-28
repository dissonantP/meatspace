/** A reply cut at its `openui` blocks: the Markdown around them, and each block's source. */
export type Segment = { text: string } | { source: string; fence: string; closed: boolean };

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\s]*)(?:\s[^`]*)?$/;
/** More blocks than this stay as they are. */
const MAX_BLOCKS = 8;

/** Only blocks of their own count: one quoted inside another code fence is that fence's text. */
export function segments(reply: string): Segment[] {
  const out: Segment[] = [];
  let text = "";
  let open: { marks: string; parts: boolean } | undefined;
  let source = "";
  let fence = "";
  let found = 0;
  const lines = reply.split(/(?<=\n)/);
  for (const line of lines) {
    const bare = line.replace(/\r?\n$/, "");
    if (!open) {
      const [, marks, info] = FENCE.exec(bare) ?? [];
      if (!marks) {
        text += line;
        continue;
      }
      const parts = info === "openui" && found < MAX_BLOCKS;
      open = { marks, parts };
      if (!parts) text += line;
      else {
        found++;
        fence = line;
        source = "";
      }
      continue;
    }
    const closes = bare.trim().startsWith(open.marks) && new RegExp(`^ {0,3}\\${open.marks[0]}+[ \\t]*$`).test(bare);
    if (!open.parts) text += line;
    else if (!closes) source += line;
    else {
      if (text) out.push({ text });
      text = "";
      out.push({ source, fence: fence + source + bare, closed: true });
      if (line !== bare) text = line.slice(bare.length);
    }
    if (closes) open = undefined;
  }
  if (open?.parts) {
    if (text) out.push({ text });
    out.push({ source, fence: fence + source, closed: false });
  } else if (text) out.push({ text });
  return out;
}
