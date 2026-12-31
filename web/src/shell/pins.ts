import { movePin, type Pin, Pins } from "@meatspace/shared";
import { createContext, useContext, useRef, useState } from "react";
import { api, errorText, postJson } from "../api";
import { POLL_MS, type Space, type Spaces } from "../spaces/spaces";
import { usePolled } from "../usePolled";

export type { Pin };

const URL = "/api/settings/pins";
const parse = (body: unknown) => Pins.parse(body).pins;

export const samePin = (a: Pin, b: Pin) => a.space === b.space && a.tab === b.tab;

/** A pin with its space. */
export type ShownPin = { pin: Pin; space: Space };

/** A pin of its space's Site shows only while the space has one. */
const shows = (pin: Pin, space: Space) => pin.tab !== "site" || !!space.siteFolder;

/** The pins that show, in order: those whose space is still there, and has the tab. */
export const shownPins = (pins: Pin[], spaces: Pick<Spaces, "space">): ShownPin[] =>
  pins.flatMap((pin) => {
    const space = spaces.space(pin.space);
    return space && shows(pin, space) ? [{ pin, space }] : [];
  });

/** The parent's name a pin adds to tell its space from another pinned one with the same name. */
export function pinParent({ space }: ShownPin, pinned: ShownPin[], spaces: Pick<Spaces, "space">) {
  const parent = spaces.space(space.parent);
  const shared = pinned.some((p) => p.space.id !== space.id && p.space.name === space.name);
  return shared ? parent?.name : undefined;
}

/** The pins, kept by the server so every device has them, and read again as often as the spaces. */
export function usePinList(onError: (e: unknown) => void) {
  /** Why the last change failed, until one works or it's dismissed. */
  const [error, setError] = useState<string>();
  const { value: pins = [], refresh } = usePolled(URL, parse, POLL_MS);
  /** The order just dropped, shown until the server's list has it. */
  const [moving, setMoving] = useState<Pin[]>();
  const moves = useRef(0);
  const one = ({ space, tab }: Pin) => `${URL}/${encodeURIComponent(space)}/${tab}`;
  const change = (request: Promise<unknown>) =>
    request
      .then(() => setError(undefined))
      .catch((e) => {
        setError(errorText(e));
        onError(e);
      })
      .then(refresh);
  const move = (pin: Pin, over: Pin) => {
    moves.current++;
    setMoving((m) => movePin(m ?? pins, pin, over));
    void change(postJson(`${URL}/move`, { pin, over })).finally(() => --moves.current || setMoving(undefined));
  };
  return {
    error,
    dismissError: () => setError(undefined),
    has: (pin: Pin) => pins.some((p) => samePin(p, pin)),
    /** Whether any of the space's tabs has a pin that shows. */
    hasSpace: (space: Space) => (moving ?? pins).some((p) => p.space === space.id && shows(p, space)),
    shown: (spaces: Pick<Spaces, "space">) => shownPins(moving ?? pins, spaces),
    add: (pin: Pin) => void change(api(one(pin), { method: "PUT" })),
    remove: (pin: Pin) => void change(api(one(pin), { method: "DELETE" })),
    /** Puts a pin where `over` is. */
    move,
  };
}
export type PinsState = ReturnType<typeof usePinList>;

const NONE: PinsState = {
  error: undefined,
  dismissError: () => {},
  has: () => false,
  hasSpace: () => false,
  shown: () => [],
  add: () => {},
  remove: () => {},
  move: () => {},
};
export const PinsContext = createContext<PinsState>(NONE);
export const usePins = () => useContext(PinsContext);
