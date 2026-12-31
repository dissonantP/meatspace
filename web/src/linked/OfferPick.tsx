import { type OwnItem, SHARED_TYPES } from "@meatspace/shared";
import { CopyType } from "../admin/CopyType";

type Props = { own: OwnItem[]; picked: string[]; onChange: (picked: string[]) => void };

/** Which of this Meatspace's own items the other end may take. */
export function OfferPick({ own, picked, onChange }: Props) {
  const has = new Set(picked);
  const set = (ids: string[], on: boolean) =>
    onChange(on ? [...new Set([...picked, ...ids])] : picked.filter((id) => !ids.includes(id)));
  return SHARED_TYPES.map(({ id: type, label }) => {
    const items = own.filter((i) => i.type === type);
    if (!items.length) return null;
    const ids = items.map((i) => i.id);
    const count = ids.filter((id) => has.has(id)).length;
    return (
      <CopyType
        key={type}
        label={label}
        ticked={count}
        of={ids.length}
        count={`${count} of ${ids.length} allowed`}
        reveal
        onTick={(on) => set(ids, on)}
      >
        {items.map((item) => (
          <div key={item.id} className="ms-copy-item">
            <label>
              <input
                type="checkbox"
                checked={has.has(item.id)}
                onChange={(e) => set([item.id], e.currentTarget.checked)}
              />
              <span>{item.name}</span>
            </label>
          </div>
        ))}
      </CopyType>
    );
  });
}
