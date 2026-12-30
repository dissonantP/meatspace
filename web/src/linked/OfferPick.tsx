import { type OwnItem, SHARED_TYPES } from "@meatspace/shared";

type Props = { own: OwnItem[]; picked: string[]; onChange: (picked: string[]) => void };

/** Which of this Meatspace's own items the other end may take. */
export function OfferPick({ own, picked, onChange }: Props) {
  const has = new Set(picked);
  const set = (ids: string[], on: boolean) =>
    onChange(on ? [...new Set([...picked, ...ids])] : picked.filter((id) => !ids.includes(id)));
  const box = (label: string, ids: string[]) => (
    <label key={ids.join()}>
      <input
        type="checkbox"
        checked={ids.every((id) => has.has(id))}
        onChange={(e) => set(ids, e.currentTarget.checked)}
      />
      <span>{label}</span>
    </label>
  );
  return SHARED_TYPES.map(({ id: type, label }) => {
    const items = own.filter((i) => i.type === type);
    if (!items.length) return null;
    const count = items.filter((i) => has.has(i.id)).length;
    return (
      <details key={type} className="ms-linked-offer">
        <summary>
          {label}{" "}
          <span className="ms-row-detail">
            {count} of {items.length}
          </span>
        </summary>
        {items.length > 1 &&
          box(
            "All of these",
            items.map((i) => i.id),
          )}
        {items.map((item) => box(item.name, [item.id]))}
      </details>
    );
  });
}
