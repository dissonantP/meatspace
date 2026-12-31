import { type OwnItem, SHARED_TYPES } from "@meatspace/shared";
import { CopyType } from "../admin/CopyType";

type Props = { own: OwnItem[]; picked: string[]; onChange: (picked: string[]) => void };

/** Which of this Meatspace's own items the other end may take. */
export function OfferPick({ own, picked, onChange }: Props) {
  const has = new Set(picked);
  /** Of `ids`, allows `next` only. */
  const set = (ids: string[], next: string[]) => onChange([...picked.filter((id) => !ids.includes(id)), ...next]);
  return SHARED_TYPES.map(({ id: type, label }) => {
    const items = own.filter((i) => i.type === type);
    if (!items.length) return null;
    const ids = items.map((i) => i.id);
    const allowed = ids.filter((id) => has.has(id));
    return (
      <CopyType
        key={type}
        label={label}
        all={ids}
        picked={allowed}
        count={`${allowed.length} of ${ids.length} allowed`}
        reveal
        onPick={(next) => set(ids, next)}
      >
        {items.map((item) => (
          <div key={item.id} className="ms-copy-item">
            <label>
              <input
                type="checkbox"
                checked={has.has(item.id)}
                onChange={(e) => set([item.id], e.currentTarget.checked ? [item.id] : [])}
              />
              <span>{item.name}</span>
            </label>
          </div>
        ))}
      </CopyType>
    );
  });
}
