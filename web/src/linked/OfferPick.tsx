import { type OwnItem, SHARED_TYPES } from "@meatspace/shared";
import { TickAll } from "../ui/TickAll";

type Props = { own: OwnItem[]; picked: string[]; onChange: (picked: string[]) => void };

/** Which of this Meatspace's own items the other end may take. */
export function OfferPick({ own, picked, onChange }: Props) {
  const has = new Set(picked);
  const set = (ids: string[], on: boolean) =>
    onChange(on ? [...new Set([...picked, ...ids])] : picked.filter((id) => !ids.includes(id)));
  return SHARED_TYPES.map(({ id: type, label }) => {
    const ids = own.filter((i) => i.type === type).map((i) => i.id);
    if (!ids.length) return null;
    const count = ids.filter((id) => has.has(id)).length;
    return (
      <div key={type} className="ms-linked-kind">
        <TickAll label={`All ${label.toLowerCase()}`} ticked={count} of={ids.length} onChange={(on) => set(ids, on)} />
        <details className="ms-linked-offer">
          <summary>
            {label}{" "}
            <span className="ms-row-detail">
              {count} of {ids.length}
            </span>
          </summary>
          {own
            .filter((i) => i.type === type)
            .map((item) => (
              <label key={item.id}>
                <input
                  type="checkbox"
                  checked={has.has(item.id)}
                  onChange={(e) => set([item.id], e.currentTarget.checked)}
                />
                <span>{item.name}</span>
              </label>
            ))}
        </details>
      </div>
    );
  });
}
