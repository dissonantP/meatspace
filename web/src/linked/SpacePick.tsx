import type { LinkGives } from "@meatspace/shared";
import { type CSSProperties, useRef } from "react";
import { type Spaces, spaceOptions } from "../spaces/spaces";
import { Switch } from "../ui/Field";
import "./linked.css";

type SpacePickProps = {
  data: Spaces;
  spaces: LinkGives["spaces"];
  onChange: (spaces: LinkGives["spaces"]) => void;
};

/** Picks which of this Meatspace's spaces the agents over a link can message: every one, unless limited. */
export function SpacePick({ data, spaces, onChange }: SpacePickProps) {
  const picked = new Set<string>(spaces === "all" ? [] : spaces);
  /** What was picked when the limit was last switched off, for switching it on again. */
  const last = useRef<LinkGives["spaces"]>([]);
  /** A space and everything under it. */
  const branch = (id: string): string[] => [id, ...data.childrenOf(id).flatMap((c) => branch(c.id))];
  const set = (id: string, on: boolean) => {
    const next = new Set(picked);
    for (const each of branch(id)) {
      if (on) next.add(each);
      else next.delete(each);
    }
    onChange([...next] as LinkGives["spaces"]);
  };
  return (
    <div className="ms-linked-pick">
      <Switch
        label="Limit to chosen spaces"
        checked={spaces !== "all"}
        onChange={(limit) => {
          if (!limit) last.current = spaces;
          onChange(limit ? last.current : "all");
        }}
      />
      {spaces !== "all" &&
        spaceOptions(data).map(({ value, label, depth }) => (
          <div key={value} style={{ "--depth": (depth ?? 0) + 1 } as CSSProperties}>
            <Switch label={label} checked={picked.has(value)} onChange={(on) => set(value, on)} />
          </div>
        ))}
    </div>
  );
}
