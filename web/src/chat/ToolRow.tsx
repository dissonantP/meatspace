import type { acp, ChatItem } from "@meatspace/shared";
import { memo } from "react";
import { IconButton } from "../ui/Icon";
import type { IconName } from "../ui/icons";
import { useImageLinks } from "../ui/imageLinks";
import { Markdown } from "../ui/Markdown";
import { ExpandRow } from "./ExpandRow";
import "./tool-row.css";

/** A word after the argument; `bad` marks it in the danger color. */
export type ToolMark = { text: string; bad?: boolean };

export type ToolCallItem = Extract<ChatItem, { kind: "tool_call" }>;

const KIND_ICONS: Partial<Record<acp.ToolKind, IconName>> = {
  read: "eye",
  edit: "edit",
  delete: "trash",
  move: "move",
  search: "search",
  execute: "term",
  fetch: "globe",
};

/**
 * A tool call as one row: its icon, the tool's name and its argument. A chevron shows its output under it.
 * `mark` goes after the argument, e.g. how its permission request was answered; a failed call also says so,
 * unless its mark already explains why (e.g. denied).
 */
export const ToolRow = memo(function ToolRow({ item, mark }: { item: ToolCallItem; mark?: ToolMark }) {
  const output = item.toolCall.content ?? [];
  // A read of an image can be opened.
  const links = useImageLinks();
  const image = item.toolCall.kind === "read" ? links?.pathOf(labelOf(item).argument) : undefined;
  return (
    <ExpandRow
      className="ms-tool"
      icon={toolIcon(item)}
      title={item.toolCall.title ?? undefined}
      actions={
        <>
          {image && (
            <IconButton
              name="image"
              label={`Open ${image.split("/").at(-1)}`}
              className="ghost"
              onClick={() => links?.open(image, pictureIn(output))}
            />
          )}
          <ToolMarks item={item} mark={mark} />
        </>
      }
      body={output.length > 0 ? <ToolOutput content={output} /> : undefined}
      label={<ToolLabel item={item} />}
    />
  );
});

/**
 * The picture a read's output holds, as a data URL: what the agent was given, there even once the file is gone.
 * A chat shown from the activity log, which cuts outputs short, has none.
 */
function pictureIn(content: acp.ToolCallContent[]): string | undefined {
  for (const c of content)
    if (c.type === "content" && c.content.type === "image" && c.content.data)
      return `data:${c.content.mimeType};base64,${c.content.data}`;
  return undefined;
}

/** The words after a call's row: `mark`, and that it failed. */
export function ToolMarks({ item, mark }: { item: ToolCallItem; mark?: ToolMark }) {
  const failed = item.toolCall.status === "failed" && !mark?.bad;
  return [mark, failed && { text: "failed", bad: true }]
    .filter((m): m is ToolMark => !!m)
    .map((m) => (
      <span key={m.text} className={m.bad ? "ms-tool-mark bad" : "ms-tool-mark"}>
        {m.text}
      </span>
    ));
}

/** The icon for the kind of tool. */
export const toolIcon = ({ toolCall }: ToolCallItem): IconName =>
  (toolCall.kind && KIND_ICONS[toolCall.kind]) || "tool";

/** The tool's name, in bold, and its argument. */
export function ToolLabel({ item }: { item: ToolCallItem }) {
  const { name, argument } = labelOf(item);
  return (
    <>
      <b className="ms-xrow-name">{name}</b>
      {argument && (
        <>
          {" "}
          <code className="ms-tool-arg">{argument}</code>
        </>
      )}
    </>
  );
}

/** A tool call's output, or what it will change. */
export function ToolOutput({ content }: { content: acp.ToolCallContent[] }) {
  return content.map((c, i) => (
    // The output is replaced as a whole, so the position is a stable key.
    // biome-ignore lint/suspicious/noArrayIndexKey: see above.
    <Output key={i} content={c} />
  ));
}

/**
 * The tool's name and the rest of the call's title as its argument. Agents title a call with the tool's name
 * and argument (`Read src/a.ts`) or with just the argument (Bash's command); without a name, the title is it.
 */
function labelOf({ name, toolCall }: ToolCallItem): { name: string; argument: string } {
  const title = toolCall.title ?? "";
  if (!name) return { name: title, argument: "" };
  if (title === name) return { name, argument: "" };
  return { name, argument: title.startsWith(`${name} `) ? title.slice(name.length + 1) : title };
}

/** Text output is Markdown (agents fence code in it); a diff shows its old lines, then its new ones. */
function Output({ content }: { content: acp.ToolCallContent }) {
  if (content.type === "diff")
    return (
      <pre className="ms-tool-diff">
        {content.oldText != null && <span className="ms-tool-del">{lines(content.oldText, "-")}</span>}
        <span className="ms-tool-ins">{lines(content.newText, "+")}</span>
      </pre>
    );
  if (content.type === "content")
    return <Markdown text={content.content.type === "text" ? content.content.text : `[${content.content.type}]`} />;
  return null;
}

const lines = (text: string, mark: string) =>
  text
    .split("\n")
    .map((line) => `${mark} ${line}\n`)
    .join("");
