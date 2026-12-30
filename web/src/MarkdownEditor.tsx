import {
  defaultValueCtx,
  Editor,
  editorViewCtx,
  editorViewOptionsCtx,
  remarkStringifyOptionsCtx,
  rootCtx,
  serializerCtx,
} from "@milkdown/kit/core";
import { history } from "@milkdown/kit/plugin/history";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { Plugin } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import { type MouseEvent, useContext, useEffect, useRef } from "react";
import { checkboxPlugin } from "./checkboxPlugin";
import { isPlainClick, keepingNav, navigate, siteRoute } from "./route";
import { ForeignText } from "./ui/Markdown";
import { redrawWikiLinks, type WikiLinks, wikiLinkPlugin } from "./wikiLinkPlugin";
import "@milkdown/kit/prose/view/style/prosemirror.css";

/** A click on a link to a Site page opens it in the App. */
function openSiteLink(e: MouseEvent, foreign: boolean) {
  const link = (e.target as Element).closest("a[href]");
  // Another Meatspace's doc: a link that isn't a web address would be read as a place in this one.
  if (foreign && link && !/^https?:\/\//i.test(link.getAttribute("href") ?? "")) return e.preventDefault();
  if (!isPlainClick(e)) return;
  const to = link && siteRoute(link.getAttribute("href") ?? "");
  if (!to) return;
  e.preventDefault();
  navigate(keepingNav(to));
}

/** An image shown by its name, the doc keeping it as it is. */
function imageAsText(node: { attrs: Record<string, unknown> }) {
  const dom = document.createElement("span");
  dom.textContent = String(node.attrs.alt || node.attrs.src);
  return { dom };
}

/**
 * A WYSIWYG markdown editor (Milkdown, which parses and writes markdown with remark, so docs
 * round-trip as markdown). Kept behind this component so it can be swapped. `initial` is read
 * once: give it a new `key` to load other markdown. `onChange` gets the markdown after each edit, at
 * once (not after a pause), so a save on the way out has the last keystroke.
 * `readOnly` shows it rendered without editing (read once, like `initial`). `label` is its accessible name.
 * `autoFocus` puts the cursor in it once it's made (or when it turns true). `className` styles its text (e.g. `ms-md`).
 * With `wikiLinks` (given from the start), `[[links]]` show as links and typing one is reported (see WikiLinks);
 * they're drawn again whenever its `exists` changes.
 */
export function MarkdownEditor({
  initial,
  onChange,
  readOnly = false,
  label,
  autoFocus = false,
  className,
  wikiLinks,
}: {
  initial: string;
  onChange: (markdown: string) => void;
  readOnly?: boolean;
  label?: string;
  autoFocus?: boolean;
  className?: string;
  wikiLinks?: WikiLinks;
}) {
  const foreign = useContext(ForeignText);
  const root = useRef<HTMLDivElement>(null);
  const changed = useRef(onChange);
  changed.current = onChange;
  const start = useRef({ initial, readOnly, label, wiki: !!wikiLinks, foreign });
  const links = useRef(wikiLinks as WikiLinks);
  if (wikiLinks) links.current = wikiLinks;
  const editor = useRef<Promise<Editor>>(undefined);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const made = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, el);
        ctx.set(defaultValueCtx, start.current.initial);
        const { label } = start.current;
        ctx.update(editorViewOptionsCtx, (options) => ({
          ...options,
          editable: () => !start.current.readOnly,
          ...(label && { attributes: { "aria-label": label } }),
          // Another Meatspace's images aren't fetched: from wherever they name, that would tell who's reading.
          ...(start.current.foreign && { nodeViews: { image: imageAsText } }),
        }));
        // "-" bullets, as most hand-written markdown has, rather than remark's "*".
        ctx.update(remarkStringifyOptionsCtx, (options) => ({ ...options, bullet: "-" as const }));
      })
      .use(commonmark)
      .use(gfm)
      .use(history)
      .use($prose(() => checkboxPlugin()))
      .use(
        $prose(
          (ctx) =>
            new Plugin({
              view: () => ({
                update: (view, prev) => {
                  if (!view.state.doc.eq(prev.doc)) changed.current(ctx.get(serializerCtx)(view.state.doc));
                },
              }),
            }),
        ),
      )
      .use(start.current.wiki ? [$prose(() => wikiLinkPlugin(links))] : [])
      .create();
    editor.current = made;
    return () => void made.then((editor) => editor.destroy());
  }, []);

  // Also when it's asked for after the editor was made, while Milkdown was still making it.
  useEffect(() => {
    if (autoFocus) void editor.current?.then((e) => e.action((ctx) => ctx.get(editorViewCtx).focus()));
  }, [autoFocus]);

  const exists = wikiLinks?.exists;
  useEffect(() => {
    if (exists) void editor.current?.then((e) => e.action((ctx) => redrawWikiLinks(ctx.get(editorViewCtx))));
  }, [exists]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a link's own click, Enter included
    <div
      ref={root}
      onClick={(e) => openSiteLink(e, foreign)}
      className={className ? `markdown-editor ${className}` : "markdown-editor"}
    />
  );
}
