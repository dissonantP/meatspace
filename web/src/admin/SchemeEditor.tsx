import { SchemeAnswer } from "@meatspace/shared";
import { useEffect, useId, useState } from "react";
import { colorStyle, deleteScheme, previewColors, saveScheme, schemeOf, useLook } from "../appearance/look";
import {
  COLOR_TOKENS,
  type Colors,
  type ColorToken,
  HEX_COLOR,
  hardToRead,
  type Scheme,
  TOKEN_GROUPS,
} from "../appearance/schemes";
import { ConfirmDelete, DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { FieldError, TextArea, TextField } from "../ui/Field";
import { Glyph } from "../ui/Icon";
import { StateIndicator } from "../ui/State";
import { AskAgent } from "./AskAgent";

/**
 * A custom scheme's editor: a box to ask an agent for colors in words, a small picture of the App in them, the name, and
 * every color token with a picker and its hex, closed until asked for. The editor stays in the scheme in use, so it can
 * be read whatever the draft is; the picture and the App behind show the draft. Nothing is kept until Save.
 */
export function SchemeEditor({
  id,
  scheme,
  copy,
  onDuplicate,
  onClose,
}: {
  /** The saved scheme's; none for a new one. */
  id: string | undefined;
  scheme: Scheme;
  /** A duplicate, which already differs from what was open. */
  copy: boolean;
  onDuplicate: (draft: Scheme) => void;
  onClose: () => void;
}) {
  const inUse = schemeOf(useLook()).colors;
  const [name, setName] = useState(scheme.name);
  // `before`: what the last answer replaced, for Undo.
  const [{ colors, before }, setDraft] = useState<{ colors: Colors; before?: Colors }>({ colors: scheme.colors });
  const [description, setDescription] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const bad = hardToRead(colors);
  const changed = copy || name !== scheme.name || COLOR_TOKENS.some((t) => colors[t] !== scheme.colors[t]);

  useEffect(() => {
    previewColors(colors);
    return () => previewColors();
  }, [colors]);

  const setColor = (token: ColorToken, color: string) =>
    setDraft((d) => ({ ...d, colors: { ...d.colors, [token]: color } }));
  const save = () => {
    saveScheme(id, { name: name.trim(), colors });
    onClose();
  };
  return (
    <div className="ms-scheme-editor" style={colorStyle(inUse)}>
      <Dialog
        title={id ? "Edit scheme" : "New scheme"}
        docked
        keepOpen={changed}
        closeLabel={changed ? "Discard" : "Cancel"}
        primary="Save"
        onPrimary={() => (bad.includes("Text") ? setConfirming(true) : save())}
        primaryDisabled={!name.trim() || (!id && !changed)}
        onClose={onClose}
        footer={
          id && (
            <>
              <DeleteButton onClick={() => setDeleting(true)} />
              <button type="button" onClick={() => onDuplicate({ name: `${name.trim() || scheme.name} copy`, colors })}>
                Duplicate
              </button>
            </>
          )
        }
      >
        <TextArea
          label={before ? "Ask for changes" : id ? "Describe a change" : "Describe the look"}
          placeholder={before ? "Warmer, with a brighter accent" : "A forest at night: deep greens, warm text"}
          rows={2}
          // As tall as its text: on a phone a long text box would otherwise push the preview off the screen.
          className="ms-lines ms-scheme-words"
          maxLength={1000}
          value={description}
          onChange={(e) => setDescription(e.currentTarget.value)}
        />
        <div className="ms-scheme-ask">
          <AskAgent
            label="Ask an agent"
            busy="An agent is picking colors…"
            url="/api/scheme"
            body={{ description, colors }}
            disabled={!description.trim()}
            onAnswer={(answer) => {
              const theirs = SchemeAnswer.parse(answer).colors;
              // `colors` here are the ones asked about: a color changed by hand since then stays.
              setDraft((d) => ({
                before: d.colors,
                colors: Object.fromEntries(
                  COLOR_TOKENS.map((t) => [t, d.colors[t] === colors[t] ? theirs[t] : d.colors[t]]),
                ) as Colors,
              }));
            }}
          />
          {before && (
            <button type="button" onClick={() => setDraft({ colors: before })}>
              Undo
            </button>
          )}
        </div>
        <div className="ms-scheme-seen">
          <Preview colors={colors} />
          {bad.length > 0 && (
            <p className="ms-scheme-contrast" role="status">
              Low contrast, so hard to read: {bad.join(", ")}.
            </p>
          )}
        </div>
        <TextField
          label="Name"
          value={name}
          required
          onChange={(e) => setName(e.currentTarget.value)}
          error={name.trim() ? undefined : "Enter a name."}
        />
        <details className="ms-all-colors">
          <summary>
            <Glyph name="right" />
            All colors
          </summary>
          {TOKEN_GROUPS.map((group) => (
            <fieldset key={group.name} className="ms-tokens">
              <legend>{group.name}</legend>
              {group.tokens.map(([token, label]) => (
                <TokenRow
                  key={token}
                  label={label}
                  color={colors[token]}
                  onChange={(color) => setColor(token, color)}
                />
              ))}
            </fieldset>
          ))}
        </details>
      </Dialog>
      {confirming && (
        <Dialog
          title="Save hard-to-read text?"
          narrow
          primary="Save anyway"
          onPrimary={save}
          onClose={() => setConfirming(false)}
        >
          <p className="ms-dialog-text">In these colors the text is hard to read, everywhere in the App.</p>
        </Dialog>
      )}
      {deleting && id && (
        <ConfirmDelete
          name={scheme.name}
          onDelete={async () => {
            deleteScheme(id);
            onClose();
          }}
          onClose={() => setDeleting(false)}
        />
      )}
    </div>
  );
}

/** The App in miniature, in `colors`: two spaces in the sidebar, one selected, beside a chat. */
function Preview({ colors }: { colors: Colors }) {
  return (
    <div className="ms-mini" aria-hidden="true" style={colorStyle(colors)}>
      <div className="ms-mini-side">
        <span className="ms-mini-row selected">
          <i style={{ background: "var(--sc-blue)" }} />
          <span>Website</span>
          <StateIndicator state="working" dot />
        </span>
        <span className="ms-mini-row">
          <i style={{ background: "var(--sc-green)" }} />
          <span>Notes</span>
          <StateIndicator state="blocked" dot />
        </span>
      </div>
      <div className="ms-mini-chat">
        <span className="ms-mini-mine">Make the header smaller</span>
        <span className="ms-mini-answer ms-sheet">Done. The header is a third shorter now.</span>
        <span className="ms-mini-meta">2 min ago</span>
        <span className="ms-mini-end">
          <span className="ms-mini-link">See the change</span>
          <button type="button" className="primary" tabIndex={-1}>
            Send
          </button>
        </span>
      </div>
    </div>
  );
}

/**
 * One token: a picker for its color and its hex, which takes #rrggbb or #rrggbbaa. The picker has no
 * opacity, so it keeps the color's own.
 */
function TokenRow({ label, color, onChange }: { label: string; color: string; onChange: (color: string) => void }) {
  // What's typed in the hex field while it isn't a color yet.
  const [typed, setTyped] = useState<string>();
  const hex = typed ?? color;
  const bad = !HEX_COLOR.test(hex);
  const id = useId();
  return (
    <div className="ms-token">
      <span className="ms-token-pick">
        <input
          type="color"
          aria-label={label}
          value={color.slice(0, 7)}
          onChange={(e) => onChange(e.currentTarget.value + color.slice(7))}
        />
        <i style={{ background: color }} />
      </span>
      <span className="ms-token-name">{label}</span>
      <input
        className="ms-token-hex"
        aria-label={`${label} hex`}
        spellCheck={false}
        value={hex}
        aria-invalid={bad || undefined}
        aria-describedby={bad ? `${id}-error` : undefined}
        onChange={(e) => {
          const v = e.currentTarget.value.trim().toLowerCase();
          setTyped(e.currentTarget.value);
          if (HEX_COLOR.test(v)) onChange(v);
        }}
        onBlur={() => setTyped(undefined)}
      />
      {bad && (
        <div className="ms-token-error">
          <FieldError id={id} error="Enter a color as #rrggbb or #rrggbbaa." />
        </div>
      )}
    </div>
  );
}
