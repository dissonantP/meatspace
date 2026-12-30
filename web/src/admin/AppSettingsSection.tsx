import "./appearance.css";
import { useState } from "react";
import { CODE_FONTS, STYLES, TEXT_FONTS } from "../appearance/fonts";
import { copyScheme, setLook, useLook } from "../appearance/look";
import { isPreset, PRESETS } from "../appearance/schemes";
import { DEFAULT_TEXT_SIZE, setTextSize, stepTextSize, useTextSize } from "../textSize";
import { Select } from "../ui/Field";
import { IconButton } from "../ui/Icon";
import { DayEndPanel } from "./DayEndPanel";
import { EmbeddingPanel } from "./EmbeddingPanel";
import { OtherMachinesPanel } from "./OtherMachinesPanel";
import { NewButton, Panel, Setting } from "./Panel";
import { RepliesPanel } from "./RepliesPanel";
import { SchemeCard } from "./SchemeCard";
import { SchemeEditor } from "./SchemeEditor";
import { UsageLimitPanel } from "./UsageLimitPanel";

/** Admin › App settings: text size, fonts and color scheme (kept per device), resuming after the usage limit, whether agents may create agents on other machines, when a day ends, and who may embed Meatspace. */
export function AppSettingsSection() {
  return (
    <>
      <TextSizePanel />
      <FontPanel />
      <SchemePanel />
      <RepliesPanel />
      <UsageLimitPanel />
      <OtherMachinesPanel />
      <DayEndPanel />
      <EmbeddingPanel />
    </>
  );
}

/** A−, the size as a share of the default, A+ and reset: the same setting zooming changes. */
function TextSizePanel() {
  const size = useTextSize();
  const smaller = stepTextSize(size, -1);
  const larger = stepTextSize(size, 1);
  const share = Math.round((size / DEFAULT_TEXT_SIZE) * 100);
  return (
    <Panel title="Text size">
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
    </Panel>
  );
}

const optionsOf = (choices: Record<string, { label: string }>) =>
  Object.entries(choices).map(([value, { label }]) => ({ value, label }));
const TEXT_OPTIONS = optionsOf(TEXT_FONTS);
const CODE_OPTIONS = optionsOf(CODE_FONTS);
const STYLE_OPTIONS = optionsOf(STYLES);

function FontPanel() {
  const look = useLook();
  return (
    <Panel title="Font">
      <div className="ms-fonts">
        <Select
          label="Text"
          options={TEXT_OPTIONS}
          value={look.font}
          onChange={(v) => setLook({ font: v as typeof look.font })}
        />
        <Select
          label="Code"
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

/** The presets then the custom schemes, one picked; Custom scheme copies the one in use and opens it. */
function SchemePanel() {
  const look = useLook();
  const [editing, setEditing] = useState<string>();
  const schemes = [...Object.entries(PRESETS), ...Object.entries(look.custom)];
  return (
    <>
      <Panel title="Color scheme" action={<NewButton label="Custom scheme" onClick={() => setEditing(copyScheme())} />}>
        <div className="ms-schemes" role="radiogroup" aria-label="Color scheme">
          {schemes.map(([id, scheme]) => (
            <SchemeCard
              key={id}
              scheme={scheme}
              checked={look.scheme === id}
              onPick={() => setLook({ scheme: id })}
              onEdit={
                isPreset(id)
                  ? undefined
                  : () => {
                      setLook({ scheme: id });
                      setEditing(id);
                    }
              }
            />
          ))}
        </div>
      </Panel>
      {editing && look.custom[editing] && (
        <SchemeEditor
          key={editing}
          id={editing}
          scheme={look.custom[editing]}
          onDuplicate={() => setEditing(copyScheme(editing))}
          onClose={() => setEditing(undefined)}
        />
      )}
    </>
  );
}
