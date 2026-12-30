import { useId, useState } from "react";
import { deleteScheme, updateScheme } from "../appearance/look";
import { type ColorToken, HEX_COLOR, type Scheme, TOKEN_GROUPS } from "../appearance/schemes";
import { ConfirmDelete, DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { FieldError, TextField } from "../ui/Field";
import { StateIndicator } from "../ui/State";

/**
 * A custom scheme's editor: its name, a preview, and every color token with a picker and its hex.
 * The scheme is the one in use, so each change restyles the App at once, this dialog included.
 */
export function SchemeEditor({
  id,
  scheme,
  onDuplicate,
  onClose,
}: {
  id: string;
  scheme: Scheme;
  onDuplicate: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(scheme.name);
  const [deleting, setDeleting] = useState(false);
  const setColor = (token: ColorToken, color: string) =>
    updateScheme(id, { ...scheme, colors: { ...scheme.colors, [token]: color } });
  return (
    <>
      <Dialog
        title="Edit scheme"
        onClose={onClose}
        footer={
          <>
            <button type="button" onClick={onDuplicate}>
              Duplicate
            </button>
            <DeleteButton onClick={() => setDeleting(true)} />
          </>
        }
      >
        <TextField
          label="Name"
          value={name}
          required
          onChange={(e) => {
            setName(e.currentTarget.value);
            if (e.currentTarget.value.trim()) updateScheme(id, { ...scheme, name: e.currentTarget.value.trim() });
          }}
          error={name.trim() ? undefined : "Enter a name."}
        />
        <Preview />
        {TOKEN_GROUPS.map((group) => (
          <fieldset key={group.name} className="ms-tokens">
            <legend>{group.name}</legend>
            {group.tokens.map(([token, label]) => (
              <TokenRow
                key={token}
                label={label}
                color={scheme.colors[token]}
                onChange={(color) => setColor(token, color)}
              />
            ))}
          </fieldset>
        ))}
      </Dialog>
      {deleting && (
        <ConfirmDelete
          name={scheme.name}
          onDelete={async () => {
            deleteScheme(id);
            onClose();
          }}
          onClose={() => setDeleting(false)}
        />
      )}
    </>
  );
}

/** A few of the App's parts in the scheme's colors. */
function Preview() {
  return (
    <div className="ms-scheme-preview" aria-hidden="true">
      <span className="ms-scheme-preview-msg">Your message</span>
      <span className="ms-scheme-preview-answer ms-sheet">Answer</span>
      <button type="button" className="primary" tabIndex={-1}>
        Send
      </button>
      <span className="ms-scheme-preview-link">Link</span>
      <span className="ms-scheme-preview-states">
        <StateIndicator state="working" />
        <StateIndicator state="blocked" />
        <StateIndicator state="new" />
      </span>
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
