import type { DocFile, DocIndex, DocRef } from "@meatspace/shared";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { useVersionedFile } from "../ui/autosave";
import { ReloadButton, SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { getDoc, leaf, saveDoc } from "./docs";
import { LinkedFrom } from "./LinkedFrom";
import { MarkdownBody, MarkdownTools, useRawMarkdown } from "./MarkdownBody";
import { NameInput } from "./NameInput";
import { useWikiLinks } from "./useWikiLinks";

type Props = {
  space: string;
  name: string;
  /** The path above the title: the way back and the doc's folders. */
  crumbs: ReactNode;
  /** The ⋯ menu beside the title. */
  menu: ReactNode;
  /** Its title takes focus, ready to type over (a doc just made, or Rename in its menu). */
  editTitle?: boolean;
  /** Renames it (Enter in the title does too, then goes on to the body); whether it worked. */
  onRename: (to: string) => Promise<string | undefined>;
  /** The title lost focus. */
  onTitleDone: () => void;
  /** Every space's docs, which wiki links lead to. */
  index: DocIndex;
  /** A wiki link was clicked. */
  onFollow: (target: string) => void;
  /** A doc that links here was clicked. */
  onOpenLinking: (ref: DocRef) => void;
  /** Holds the way to save a waiting edit now, while the page is open, for before the doc is renamed or moved. */
  flushRef: RefObject<() => Promise<void>>;
};

/**
 * An open doc: its folders, its name as an editable title, and its Markdown in the WYSIWYG editor (or as its source, switched in the title bar and kept per browser),
 * saved as you type. Renaming it keeps it open as it is: the doc is loaded again only when it
 * changed (see below), not when its name does. Frontmatter is kept as it is, out of the editor. Coming back to the tab loads
 * the doc again if it changed meanwhile and nothing is waiting to be saved. `[[` opens a picker of docs to link to;
 * the docs that link here are listed under it.
 */
export function DocPage({
  space,
  name,
  crumbs,
  menu,
  editTitle,
  onRename,
  onTitleDone,
  index,
  onFollow,
  onOpenLinking,
  flushRef,
}: Props) {
  const wiki = useWikiLinks(space, index, onFollow);
  const page = useRef<HTMLElement>(null);
  // Enter in the title before the editor is there: it takes focus once it is.
  const [bodyNext, setBodyNext] = useState(false);
  const toBody = () => {
    const body = page.current?.querySelector<HTMLElement>(".ProseMirror");
    body ? body.focus() : setBodyNext(true);
  };
  const { draft, setDraft, loadError, state, loads, reload, flush } = useVersionedFile<DocFile, string>({
    load: () => getDoc(space, name),
    save: (text, f) => saveDoc(space, name, text, f.version),
    toDraft: (f) => f.text,
  });
  useEffect(() => {
    flushRef.current = flush;
    return () => {
      flushRef.current = async () => {};
    };
  });

  const [raw, setRaw] = useRawMarkdown();
  return (
    <article ref={page} className="ms-doc">
      <header className="ms-doc-head">
        {crumbs}
        <div className="ms-doc-titlebar">
          <NameInput
            name={leaf(name)}
            label="Doc name"
            className="ms-doc-title"
            autoFocus={editTitle}
            onRename={onRename}
            onDone={onTitleDone}
            onEnter={toBody}
          />
          {draft !== undefined && <MarkdownTools raw={raw} onRaw={setRaw} text={draft} />}
          {draft !== undefined && <SaveStatus state={state} action={<ReloadButton onClick={reload} />} />}
          {menu}
        </div>
      </header>
      {loadError ? (
        <ErrorState message={loadError} onRetry={reload} />
      ) : draft === undefined ? (
        <LoadingState />
      ) : (
        <MarkdownBody
          text={draft}
          raw={raw}
          loads={loads}
          label={leaf(name)}
          autoFocus={bodyNext}
          onChange={setDraft}
          wikiLinks={wiki.wikiLinks}
        />
      )}
      {wiki.picker}
      <LinkedFrom space={space} name={name} onOpen={onOpenLinking} />
    </article>
  );
}
