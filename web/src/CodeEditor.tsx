import { baseKeymap } from "@milkdown/kit/prose/commands";
import { history, redo, undo } from "@milkdown/kit/prose/history";
import { keymap } from "@milkdown/kit/prose/keymap";
import { Schema } from "@milkdown/kit/prose/model";
import { EditorState, Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, EditorView } from "@milkdown/kit/prose/view";
import { useEffect, useRef } from "react";
import { tokens } from "./codeHighlight";
import "@milkdown/kit/prose/view/style/prosemirror.css";

/** The whole file as one block of plain text, so the doc's text is the file's, character for character. */
const schema = new Schema({
  nodes: { doc: { content: "text*", code: true, marks: "" }, text: {} },
  marks: {},
});

const highlighted = new PluginKey<DecorationSet>("highlighted");

/** Marks the doc's tokens in `language` with their highlight.js classes, again on every edit. */
const highlighting = (language: string) => {
  const marked = (doc: EditorState["doc"]) =>
    DecorationSet.create(
      doc,
      tokens(doc.textContent, language).map((t) => Decoration.inline(t.from, t.to, { class: t.className })),
    );
  return new Plugin<DecorationSet>({
    key: highlighted,
    state: {
      init: (_, state) => marked(state.doc),
      apply: (tr, set) => (tr.docChanged ? marked(tr.doc) : set),
    },
    props: { decorations: (state) => highlighted.getState(state) },
  });
};

/**
 * A plain-text code editor, with syntax highlighting in `language` (see codeHighlight.ts) when given.
 * It's ProseMirror, as the doc editor is, with the file as one text block. Kept behind this component
 * so it can be swapped. `initial` and `language` are read once: give it a new `key` to load other
 * text. `onChange` gets the text after each edit, at once. `label` is its accessible name.
 */
export function CodeEditor({
  initial,
  language,
  onChange,
  label,
  className,
}: {
  initial: string;
  language?: string;
  onChange: (text: string) => void;
  label: string;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const changed = useRef(onChange);
  changed.current = onChange;
  const start = useRef({ initial, language, label });

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const { initial, language, label } = start.current;
    // The editor's lines end in \n: a file whose lines end in \r\n is edited that way and saved back with them.
    const crlf = initial.includes("\r\n");
    const view = new EditorView(el, {
      state: EditorState.create({
        doc: schema.node("doc", null, initial ? schema.text(crlf ? initial.replaceAll("\r\n", "\n") : initial) : []),
        plugins: [
          history(),
          keymap({ "Mod-z": undo, "Mod-y": redo, "Shift-Mod-z": redo }),
          keymap(baseKeymap),
          ...(language ? [highlighting(language)] : []),
        ],
      }),
      attributes: { "aria-label": label, "aria-multiline": "true", role: "textbox", spellcheck: "false" },
      dispatchTransaction(tr) {
        view.updateState(view.state.apply(tr));
        if (!tr.docChanged) return;
        const text = view.state.doc.textContent;
        changed.current(crlf ? text.replaceAll("\n", "\r\n") : text);
      },
    });
    return () => view.destroy();
  }, []);

  return <div ref={root} className={className ? `code-editor ${className}` : "code-editor"} />;
}
