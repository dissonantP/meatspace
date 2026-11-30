import { type DocIndex, linkText, resolveLink } from "@meatspace/shared";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useAnchoredAt } from "../ui/anchor";
import { PickerList, usePicker } from "../ui/Picker";
import type { WikiLinks, WikiTyping } from "../wikiLinkPlugin";
import { docWhere, leaf } from "./docs";

/** A doc a link can be made to: where it is, and what the link says. */
export type LinkChoice = { space: string; spacePath: string; doc: string; text: string };

/** Every doc a doc in `from` can link to, its own space's first. */
export function linkChoices(index: DocIndex, from: string): LinkChoice[] {
  const own = index.filter((s) => s.id === from);
  return [...own, ...index.filter((s) => s.id !== from)].flatMap((s) =>
    s.docs.map((doc) => ({ space: s.id, spacePath: s.path, doc, text: linkText(s.id, doc, from, index) })),
  );
}

/**
 * The choices whose link has `query` in it, ignoring case, or (with a `:`) whose space's name has what's
 * before it and whose doc has what's after: those whose doc's own name starts with it first.
 */
export function matchDocs(choices: LinkChoice[], query: string): LinkChoice[] {
  const q = query.trim().toLowerCase();
  const colon = q.indexOf(":");
  const [space, doc] = colon < 0 ? [undefined, q] : [q.slice(0, colon), q.slice(colon + 1)];
  const has = (c: LinkChoice) =>
    c.text.toLowerCase().includes(q) ||
    (space !== undefined && c.spacePath.toLowerCase().includes(space) && c.doc.toLowerCase().includes(doc));
  const rank = (c: LinkChoice) => (leaf(c.doc).toLowerCase().startsWith(doc) ? 0 : 1);
  return choices.filter(has).sort((a, b) => rank(a) - rank(b));
}

/**
 * Wiki links in the editor of a doc in the space `from`, among every space's docs (`index`): whether
 * each leads to a doc, `follow` when one is clicked, and the picker of docs that typing `[[` opens
 * under the caret.
 */
export function useWikiLinks(from: string, index: DocIndex, follow: (target: string) => void) {
  const [typing, setTyping] = useState<WikiTyping>();
  const choices = useMemo(() => linkChoices(index, from), [index, from]);
  // Where the link starts too, so Esc on one `[[` doesn't close the picker for the next.
  const picker = usePicker(
    typing && `${typing.from}:${typing.query}`,
    typing ? matchDocs(choices, typing.query) : [],
    (c) => typing?.insert(c.text),
  );
  const keys = useRef(picker.onKeyDown);
  keys.current = picker.onKeyDown;
  const exists = useCallback((target: string) => !!resolveLink(target, from, index)?.exists, [from, index]);
  const wikiLinks: WikiLinks = useMemo(
    () => ({ exists, follow, typing: setTyping, key: (e) => keys.current(e) }),
    [exists, follow],
  );
  return {
    wikiLinks,
    picker: typing && <WikiPicker picker={picker} caret={typing.caret} from={from} />,
  };
}

/** The docs matching what's typed after `[[`, under the caret, each its name, then its folder and (if another) its space. */
function WikiPicker({
  picker,
  caret,
  from,
}: {
  picker: ReturnType<typeof usePicker<LinkChoice>>;
  caret: () => DOMRect;
  from: string;
}) {
  const listId = useId();
  const card = useRef<HTMLDivElement>(null);
  const open = picker.matches.length > 0;
  useEffect(() => {
    if (open) card.current?.showPopover();
    else card.current?.hidePopover();
  }, [open]);
  useAnchoredAt(open, card, caret);
  return (
    <div ref={card} popover="manual" className="ms-popover ms-wiki-picker">
      <PickerList
        picker={picker}
        listId={listId}
        label="Docs"
        keyOf={(c) => `${c.space}:${c.doc}`}
        render={(c) => {
          const where = docWhere(c.space, c.spacePath, c.doc, from);
          return {
            title: c.text,
            text: (
              <>
                <span className="ms-wiki-picker-name">{leaf(c.doc)}</span>
                {where && <span className="ms-wiki-picker-folder">{where}</span>}
              </>
            ),
          };
        }}
      />
    </div>
  );
}
