import { segments } from "./blocks";
import { readParts } from "./read";
import type { Part } from "./schema";

const line = (s: string) => s.replace(/\s+/g, " ").trim();
const cell = (s: string) => line(s).replaceAll("|", "\\|");
const titled = (title: string | undefined, body: string) => (title ? `**${line(title)}**\n\n${body}` : body);
const table = (columns: string[], rows: string[][]) =>
  [columns, columns.map(() => "---"), ...rows]
    .map((r) => `| ${columns.map((_, i) => cell(r[i] ?? "")).join(" | ")} |`)
    .join("\n");
const PICKED = " (my pick)";

const rowText = ([label, detail, state]: [string, string?, string?]) =>
  `- ${line(label)}${detail ? `: ${line(detail)}` : ""}${state ? ` (${state === "ok" ? "OK" : state})` : ""}`;

/** One part as plain Markdown: what a summary, a notification or a voice gets. */
export function partText(p: Part): string {
  switch (p.part) {
    case "Figure":
      return [`**${line(p.value)}**`, p.note && line(p.note)].filter(Boolean).join(" ");
    case "Note":
      return p.text.trim();
    case "List":
      return titled(p.title, p.rows.map(rowText).join("\n"));
    case "Steps": {
      const done = p.rows.filter(([, , state]) => state === "done").length;
      return titled(p.title, `${done} of ${p.rows.length} done.\n\n${p.rows.map(rowText).join("\n")}`);
    }
    case "Table":
      return titled(
        p.title,
        table(
          p.columns,
          p.rows.map(([first = "", ...rest]) => [first === p.pick ? first + PICKED : first, ...rest]),
        ),
      );
    case "Chart":
      return titled(
        p.title,
        p.labels
          .flatMap((label, i) => {
            const value = p.values[i];
            const unit = p.unit ? ` ${p.unit}` : "";
            return value === undefined ? [] : [`- ${line(label)}: ${value}${unit}${label === p.pick ? PICKED : ""}`];
          })
          .join("\n"),
      );
    // The question last, so it reads as what the reply asks.
    case "Choice": {
      const options = p.options.map(([name = "", ...details]) => {
        const said = details.filter(Boolean);
        const more = said.length ? `: ${said.map(line).join(", ")}` : "";
        return `- ${line(name)}${name === p.pick ? PICKED : ""}${more}`;
      });
      return `${options.join("\n")}\n\n${line(p.question)}`;
    }
  }
}

/** A reply with each block of parts written out as plain Markdown. A block that can't be read stays as it is. */
export function partsAsText(reply: string): string {
  if (!reply.includes("openui")) return reply;
  return segments(reply)
    .map((s) => {
      if ("text" in s) return s.text;
      const parts = readParts(s.source);
      return parts ? parts.map(partText).join("\n\n") : s.fence;
    })
    .join("");
}
