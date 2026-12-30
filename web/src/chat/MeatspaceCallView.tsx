import { createContext, useContext, useEffect, useRef, useState } from "react";
import { machineOf } from "../spaces/machine";
import { SubspaceNames } from "../spaces/SubspaceNames";
import type { Space } from "../spaces/spaces";
import { addresseeName, type MeatspaceCall, phraseOf, sayCall, valueText, visible } from "./meatspaceCall";

/** The space an id names, for cards that say which space a call acts on. */
export const SpaceOf = createContext<(id: string) => Space | undefined>(() => undefined);

/** Longer than this, or more than a line, and a value gets its own block. */
const INLINE = 60;

/** A space's ancestors and itself, from the top down. */
function pathOf(space: Space, spaceOf: (id: string) => Space | undefined): Space[] {
  const parent = space.parent ? spaceOf(space.parent) : undefined;
  return parent ? [...pathOf(parent, spaceOf), space] : [space];
}

/** What a call does, in a line. */
export function useSayCall() {
  const spaceOf = useContext(SpaceOf);
  return (call: MeatspaceCall) => sayCall(call, (id) => spaceOf(id)?.name);
}

/**
 * A Meatspace tool's call as the thing being allowed: what it does and to which space, then every other argument as
 * plain text. Never as Markdown, which can leave words out of what shows.
 */
export function MeatspaceCallView({ call }: { call: MeatspaceCall }) {
  const spaceOf = useContext(SpaceOf);
  const { does, id, own, rest } = phraseOf(call);
  const space = id === undefined ? undefined : spaceOf(id);
  const path = space && pathOf(space, spaceOf);
  const addressee = id === undefined ? undefined : addresseeName(call, id);
  return (
    <div className="ms-perm-call">
      <p className="ms-perm-why">
        {does}{" "}
        {path ? (
          <span title={id}>
            {path.map((s, i) => (
              <span key={s.id} className={s === space ? "ms-perm-to" : "ms-perm-up"}>
                {i > 0 && " › "}
                <bdi>{visible(s.name)}</bdi>
              </span>
            ))}
          </span>
        ) : addressee !== undefined ? (
          <span className="ms-perm-to" title={id}>
            <bdi>{visible(addressee)}</bdi>
          </span>
        ) : (
          (own ?? (id !== undefined && <code>{visible(id)}</code>))
        )}
      </p>
      {call.tool === "delete_space" && space && <GoesWith space={space} />}
      {rest.map(([key, value]) => {
        // A message's own words need no name over them, and steering is better said than named.
        if (call.tool === "message_agent" && key === "steer" && typeof value === "boolean")
          return (
            value && (
              <p key={key} className="ms-perm-arg">
                Delivered into its current turn
              </p>
            )
          );
        const words = (call.tool === "message_agent" || call.tool === "report") && key === "text";
        return <Argument key={key} name={words ? undefined : visible(key)} text={valueText(value)} />;
      })}
      <p className="ms-perm-tool">
        Meatspace tool <code>{visible(call.tool)}</code>
      </p>
    </div>
  );
}

/** Everything under a space. */
const under = (space: Space, spaceOf: (id: string) => Space | undefined): Space[] =>
  space.children.flatMap((id) => {
    const child = spaceOf(id);
    return child ? [child, ...under(child, spaceOf)] : [];
  });

/** The subspaces that deleting a space takes along, by name, as they are now: a card can wait a long while. */
function GoesWith({ space }: { space: Space }) {
  const subspaces = under(space, useContext(SpaceOf));
  if (!subspaces.length) return null;
  const count = subspaces.length;
  return (
    <div className="ms-perm-arg">
      <SubspaceNames
        title={count === 1 ? "Its subspace goes with it" : `Its ${count} subspaces go with it`}
        subspaces={subspaces.map((s) => ({ id: s.id, host: s.host, name: visible(s.name) }))}
        from={machineOf(space)}
      />
    </div>
  );
}

function Argument({ name, text }: { name: string | undefined; text: string }) {
  if (name !== undefined && !text.includes("\n") && text.length <= INLINE)
    return (
      <p className="ms-perm-arg">
        <span>{name}</span> <bdi className="ms-perm-value">{text}</bdi>
      </p>
    );
  return <Block name={name} text={text} />;
}

/** A longer value, cut to a few lines with Show all while there's more than fits. */
function Block({ name, text }: { name: string | undefined; text: string }) {
  const [all, setAll] = useState(false);
  const [cut, setCut] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || all) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [all]);
  return (
    <div className="ms-perm-arg">
      {name !== undefined && <span>{name}</span>}
      <div ref={box} className={`ms-perm-text${all ? "" : " short"}${cut && !all ? " clipped" : ""}`} dir="auto">
        {text}
      </div>
      {(cut || all) && (
        <button type="button" className="ghost ms-perm-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show all (${text.length.toLocaleString()} characters)`}
        </button>
      )}
    </div>
  );
}
