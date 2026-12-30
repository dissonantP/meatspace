import type { LinkGives } from "@meatspace/shared";
import type { CSSProperties } from "react";
import { type Spaces, spaceOptions } from "../spaces/spaces";
import { Switch } from "../ui/Field";
import "./linked.css";

type SpacePickProps = {
  data: Spaces;
  spaces: LinkGives["spaces"];
  onChange: (spaces: LinkGives["spaces"]) => void;
};

/** Picks which of this Meatspace's spaces the agents over a link can message. */
export function SpacePick({ data, spaces, onChange }: SpacePickProps) {
  const options = spaceOptions(data);
  const picked = new Set(spaces === "all" ? options.map((o) => o.value) : spaces);
  const set = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    onChange([...next] as LinkGives["spaces"]);
  };
  return (
    <div className="ms-linked-pick">
      {options.map(({ value, label, depth }) => (
        <div key={value} style={{ "--depth": depth } as CSSProperties}>
          <Switch label={label} checked={picked.has(value)} onChange={(on) => set(value, on)} />
        </div>
      ))}
    </div>
  );
}
