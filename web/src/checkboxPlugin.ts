import type { Node } from "@milkdown/kit/prose/model";
import { type EditorState, Plugin } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";

/** `[ ]` or `[x]` as written in a table cell, which Markdown only makes a checkbox of in a list item. */
const CELL_BOX = /\[([ xX])\]/g;
const CELLS = new Set(["table_cell", "table_header"]);

/** A checkbox that `toggle`s on a click; the editor's selection and focus are left alone. */
function box(checked: boolean, toggle: () => void) {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.className = "ms-md-check";
  input.contentEditable = "false";
  input.addEventListener("mousedown", (e) => e.preventDefault());
  input.addEventListener("click", (e) => {
    e.preventDefault();
    toggle();
  });
  return input;
}

function decorate(state: EditorState, view: () => EditorView | undefined): Decoration[] {
  const out: Decoration[] = [];
  const toggled = (tr: (s: EditorState) => ReturnType<EditorState["tr"]["setMeta"]>) => () => {
    const v = view();
    if (v) v.dispatch(tr(v.state));
  };
  const scan = (doc: Node) =>
    doc.descendants((node, pos, parent) => {
      if (node.type.name === "list_item" && node.attrs.checked != null) {
        const checked = Boolean(node.attrs.checked);
        // Inside the item's first paragraph, so it sits on the text's line.
        out.push(
          Decoration.widget(
            pos + 2,
            () =>
              box(
                checked,
                toggled((s) => s.tr.setNodeAttribute(pos, "checked", !checked)),
              ),
            {
              side: -1,
              key: `li:${pos}:${checked}`,
            },
          ),
        );
      }
      if (!node.isTextblock) return true;
      if (parent && CELLS.has(parent.type.name)) {
        const text = node.textBetween(0, node.content.size, undefined, "￼");
        for (const m of text.matchAll(CELL_BOX)) {
          const from = pos + 1 + (m.index ?? 0);
          const to = from + m[0].length;
          const checked = m[1] !== " ";
          out.push(
            Decoration.inline(from, to, { class: "ms-md-check-text" }),
            Decoration.widget(
              from,
              () =>
                box(
                  checked,
                  toggled((s) => s.tr.insertText(checked ? "[ ]" : "[x]", from, to)),
                ),
              {
                side: -1,
                key: `cell:${from}:${checked}`,
              },
            ),
          );
        }
      }
      return false;
    });
  scan(state.doc);
  return out;
}

/**
 * Checkboxes you can tick: `[ ]` / `[x]` in table cells show as checkboxes (the text stays in the doc,
 * hidden), and so do task list items; a click changes the doc, so it's saved like any edit.
 */
export function checkboxPlugin() {
  let view: EditorView | undefined;
  return new Plugin({
    props: {
      decorations: (state) =>
        DecorationSet.create(
          state.doc,
          decorate(state, () => view),
        ),
    },
    view: (v) => {
      view = v;
      return {};
    },
  });
}
