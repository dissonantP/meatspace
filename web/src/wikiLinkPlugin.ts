import { wikiLinksInText } from "@meatspace/shared";
import type { Node } from "@milkdown/kit/prose/model";
import { type EditorState, Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";

/** What MarkdownEditor needs to know about wiki links, and tells about them. */
export type WikiLinks = {
  /** Whether a link's target is a doc; one that isn't shows dimmed. */
  exists: (target: string) => boolean;
  /** A link was clicked. */
  follow: (target: string) => void;
  /** The link being typed after `[[`: what's typed, where the caret is, and how to put in the picked link; undefined when none is. */
  typing: (typed: WikiTyping | undefined) => void;
  /** A key pressed while a link is being typed; true if it was taken. */
  key: (e: KeyboardEvent) => boolean;
};

/** `from` is where its `[[` is in the doc, `caret` where the caret is on screen now. */
export type WikiTyping = { from: number; query: string; caret: () => DOMRect; insert: (target: string) => void };

const key = new PluginKey("wiki-links");
/** Tells the plugin the links' targets may lead elsewhere now, so they're drawn again. */
export const redrawWikiLinks = (view: EditorView) => view.dispatch(view.state.tr.setMeta(key, true));

/**
 * Wiki links in the editor, left as the text they are in the Markdown: each shows as a link (dimmed if
 * it leads to no doc) with its brackets (and target, if it has a label) hidden unless the caret is in it.
 * A click or tap follows it, but a tap on the link the caret is at moves the caret, to edit it. Typing
 * `[[` reports what follows it, for a picker.
 */
export function wikiLinkPlugin(links: { current: WikiLinks }) {
  let typed: string | undefined;
  let touch = false;
  let tapped: Found | undefined;
  return new Plugin({
    key,
    props: {
      decorations: (state) => DecorationSet.create(state.doc, decorate(state, links.current)),
      handleClick: (view, pos) => {
        const link = linkAt(view.state.doc, pos);
        if (!link) return false;
        links.current.follow(link.target);
        return true;
      },
      // ProseMirror leaves a touch to the browser, which would put the caret in the link: handleClick never hears of it.
      handleDOMEvents: {
        pointerdown: (_, e) => {
          touch = e.pointerType !== "mouse";
          tapped = undefined;
          return false;
        },
        // A tap's mousedown: stopping it keeps the caret where it was.
        mousedown: (view, e) => {
          tapped = touch ? tappedLink(view, e) : undefined;
          if (tapped) e.preventDefault();
          return !!tapped;
        },
        // Followed only now, so the click doesn't land on whatever following shows.
        click: () => {
          if (!tapped) return false;
          links.current.follow(tapped.target);
          return true;
        },
      },
      handleKeyDown: (_, e) => typed !== undefined && links.current.key(e),
    },
    view: () => ({
      update: (view) => {
        const at = typingAt(view.state);
        const now = at && `${at.from}:${at.query}`;
        if (now === typed) return;
        typed = now;
        links.current.typing(
          at && {
            from: at.from,
            query: at.query,
            caret: () => rect(view.coordsAtPos(view.state.selection.head)),
            insert: (target) => {
              const end =
                view.state.doc.textBetween(at.to, Math.min(at.to + 2, at.blockEnd)) === "]]" ? at.to + 2 : at.to;
              view.dispatch(view.state.tr.insertText(`[[${target}]]`, at.from, end));
              view.focus();
            },
          },
        );
      },
      destroy: () => links.current.typing(undefined),
    }),
  });
}

type Found = { from: number; to: number; inner: string; target: string };

/** Each wiki link in the doc's text, outside code, by its position in the doc. */
function linksIn(doc: Node): Found[] {
  const found: Found[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false;
    if (!node.isTextblock) return true;
    // One character for each inline node that isn't text, so offsets in the text are offsets in the block.
    const text = node.textBetween(0, node.content.size, undefined, "￼");
    for (const l of wikiLinksInText(text)) found.push({ ...l, from: pos + 1 + l.start, to: pos + 1 + l.end });
    return false;
  });
  return found;
}

const linkAt = (doc: Node, pos: number) => linksIn(doc).find((l) => pos > l.from && pos < l.to);

/** The link a tap is on, unless the caret is already at it: then it's being edited. */
function tappedLink(view: EditorView, e: MouseEvent): Found | undefined {
  if (!(e.target as Element).closest(".ms-wiki")) return undefined;
  const at = view.posAtCoords({ left: e.clientX, top: e.clientY });
  const link = at && linkAt(view.state.doc, at.pos);
  if (!link || (view.hasFocus() && touches(view.state.selection, link))) return undefined;
  return link;
}

const touches = ({ from, to }: { from: number; to: number }, l: Found) => to >= l.from && from <= l.to;

function decorate(state: EditorState, links: WikiLinks): Decoration[] {
  return linksIn(state.doc).flatMap((l) => {
    const missing = !links.exists(l.target);
    const decos = [
      Decoration.inline(l.from, l.to, {
        class: missing ? "ms-wiki missing" : "ms-wiki",
        title: missing ? `Create ${l.target}` : l.target,
      }),
    ];
    if (touches(state.selection, l)) return decos;
    // Away from the caret: just the label, or the target.
    const bar = l.inner.indexOf("|");
    const lead = l.from + 2 + (bar < 0 ? 0 : bar + 1);
    return [
      ...decos,
      Decoration.inline(l.from, lead, { class: "ms-wiki-hidden" }),
      Decoration.inline(l.to - 2, l.to, { class: "ms-wiki-hidden" }),
    ];
  });
}

/** The `[[` the caret is typing a link after, in the same block with no `]` between: where it starts and what's typed. */
function typingAt(state: EditorState) {
  const { selection } = state;
  if (!selection.empty) return undefined;
  const $at = selection.$head;
  if ($at.parent.type.spec.code) return undefined;
  const before = $at.parent.textBetween(0, $at.parentOffset, undefined, "￼");
  const m = /\[\[([^\][\n￼]*)$/.exec(before);
  if (!m) return undefined;
  const to = selection.head;
  return { from: to - m[0].length, to, query: m[1] as string, blockEnd: $at.end() };
}

const rect = ({ left, right, top, bottom }: { left: number; right: number; top: number; bottom: number }) =>
  new DOMRect(left, top, right - left, bottom - top);
