import { useState } from "react";
import { CodeEditor } from "../CodeEditor";
import { MarkdownEditor } from "../MarkdownEditor";
import { IconButton } from "../ui/Icon";
import { Segmented } from "../ui/Segmented";
import { useStoredFlag } from "../ui/storedFlag";
import type { WikiLinks } from "../wikiLinkPlugin";
import { keepCheckboxes, keepWikiLinks, splitFrontmatter } from "./docText";

/** Whether Markdown shows as its source rather than rendered; kept per browser, for every Markdown file. */
export const useRawMarkdown = () => useStoredFlag("ms-markdown-raw");

/** The Rendered/Markdown switch and the Copy Markdown button, for the title bar of a Markdown file. */
export function MarkdownTools({
  raw,
  onRaw,
  text,
}: {
  raw: boolean;
  onRaw: (raw: boolean) => void;
  /** The file's contents as they are now, edits not yet saved included. */
  text: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Segmented
        label="Markdown view"
        segments={[
          { value: "rendered", label: "Rendered" },
          { value: "raw", label: "Markdown" },
        ]}
        value={raw ? "raw" : "rendered"}
        onChange={(v) => onRaw(v === "raw")}
        small
      />
      <IconButton
        name={copied ? "check" : "copy"}
        label={copied ? "Copied" : "Copy Markdown"}
        className="ghost"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      />
    </>
  );
}

/**
 * A Markdown file's text, rendered in the WYSIWYG editor (frontmatter kept out of it, as it is) or as
 * its source in the code editor; both write the whole file's text to `onChange`. `loads` and the view
 * key it, so switching or reloading shows the current text.
 */
export function MarkdownBody({
  text,
  raw,
  loads,
  label,
  onChange,
  autoFocus,
  wikiLinks,
}: {
  text: string;
  raw: boolean;
  loads: number;
  label: string;
  onChange: (text: string) => void;
  autoFocus?: boolean;
  wikiLinks?: WikiLinks;
}) {
  if (raw)
    return (
      <CodeEditor
        key={`${loads}-raw`}
        initial={text}
        language="markdown"
        label={label}
        className="ms-code"
        onChange={onChange}
      />
    );
  const { front, body } = splitFrontmatter(text);
  return (
    <MarkdownEditor
      key={`${loads}-md`}
      initial={body}
      label={label}
      className="ms-md"
      autoFocus={autoFocus}
      onChange={(markdown) => onChange(front + keepCheckboxes(keepWikiLinks(markdown)))}
      wikiLinks={wikiLinks}
    />
  );
}
