import "./appearance.css";
import { useState } from "react";
import { CODE_FONTS, STYLES, TEXT_FONTS } from "../appearance/fonts";
import { draftScheme, setLook, useLook } from "../appearance/look";
import { isPreset, PRESETS, type Scheme } from "../appearance/schemes";
import { DEFAULT_TEXT_SIZE, setTextSize, stepTextSize, useTextSize } from "../textSize";
import { Select } from "../ui/Field";
import { IconButton } from "../ui/Icon";
import { NewButton, Panel, Setting } from "./Panel";
import { SchemeCard } from "./SchemeCard";
import { SchemeEditor } from "./SchemeEditor";

/** Admin › Appearance: the text's size and fonts, and the color scheme, kept by this browser. */
export function AppearanceSection() {
  return (
    <>
      <TextPanel />
      <SchemePanel />
    </>
  );
}

/** A−, the size as a share of the default, A+ and reset: the same setting zooming changes. */
function TextSize() {
  const size = useTextSize();
  const smaller = stepTextSize(size, -1);
  const larger = stepTextSize(size, 1);
  const share = Math.round((size / DEFAULT_TEXT_SIZE) * 100);
  return (
    <Setting name="Size">
      <div className="ms-text-size">
        <button
          type="button"
          title="Smaller text (Ctrl −)"
          aria-label="Smaller text"
          disabled={smaller === size}
          onClick={() => setTextSize(smaller)}
        >
          A−
        </button>
        <output aria-label="Text size">{share}%</output>
        <button
          type="button"
          title="Larger text (Ctrl +)"
          aria-label="Larger text"
          disabled={larger === size}
          onClick={() => setTextSize(larger)}
        >
          A+
        </button>
        <IconButton
          name="reset"
          label="Reset to 100% (Ctrl 0)"
          className="ghost"
          disabled={size === DEFAULT_TEXT_SIZE}
          onClick={() => setTextSize(DEFAULT_TEXT_SIZE)}
        />
      </div>
    </Setting>
  );
}

const optionsOf = (choices: Record<string, { label: string }>) =>
  Object.entries(choices).map(([value, { label }]) => ({ value, label }));
const TEXT_OPTIONS = optionsOf(TEXT_FONTS);
const CODE_OPTIONS = optionsOf(CODE_FONTS);
const STYLE_OPTIONS = optionsOf(STYLES);

function TextPanel() {
  const look = useLook();
  return (
    <Panel title="Text">
      <TextSize />
      <div className="ms-fonts">
        <Select
          label="Font"
          options={TEXT_OPTIONS}
          value={look.font}
          onChange={(v) => setLook({ font: v as typeof look.font })}
        />
        <Select
          label="Code font"
          options={CODE_OPTIONS}
          value={look.mono}
          onChange={(v) => setLook({ mono: v as typeof look.mono })}
        />
        <Select
          label="Style"
          options={STYLE_OPTIONS}
          value={look.style}
          onChange={(v) => setLook({ style: v as typeof look.style })}
        />
      </div>
    </Panel>
  );
}

/** The presets then the custom schemes, one picked; Custom scheme starts one from the one in use. */
function SchemePanel() {
  const look = useLook();
  // What the editor is open on: a saved scheme, or one not saved yet. `key` starts it afresh for another.
  const [editing, setEditing] = useState<{ key: number; id?: string; from: Scheme; copy?: boolean }>();
  const edit = (from: Scheme, of: { id?: string; copy?: boolean } = {}) =>
    setEditing((now) => ({ key: (now?.key ?? 0) + 1, from, ...of }));
  const schemes = [...Object.entries(PRESETS), ...Object.entries(look.custom)];
  return (
    <>
      <Panel title="Color scheme" action={<NewButton label="Custom scheme" onClick={() => edit(draftScheme())} />}>
        <div className="ms-schemes" role="radiogroup" aria-label="Color scheme">
          {schemes.map(([id, scheme]) => (
            <SchemeCard
              key={id}
              scheme={scheme}
              checked={look.scheme === id}
              onPick={() => setLook({ scheme: id })}
              onEdit={isPreset(id) ? undefined : () => edit(scheme, { id })}
            />
          ))}
        </div>
      </Panel>
      {editing && (
        <SchemeEditor
          key={editing.key}
          id={editing.id}
          scheme={editing.from}
          copy={!!editing.copy}
          onDuplicate={(draft) => edit(draft, { copy: true })}
          onClose={() => setEditing(undefined)}
        />
      )}
    </>
  );
}
