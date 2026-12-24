import { type Pin, Pins } from "@meatspace/shared";
import { createContext, useContext, useState } from "react";
import { api, errorText, postJson } from "../api";
import { POLL_MS, type Space, type Spaces } from "../spaces/spaces";
import { usePolled } from "../usePolled";

export type { Pin };

const URL = "/api/settings/pins";
const parse = (body: unknown) => Pins.parse(body).pins;

export const samePin = (a: Pin, b: Pin) => a.space === b.space && a.tab === b.tab;

/** A pin with its space. */
export type ShownPin = { pin: Pin; space: Space };

/** The pins that show, in order: those whose space is still there, and has a site if the pin is of its Site. */
export const shownPins = (pins: Pin[], spaces: Pick<Spaces, "space">): ShownPin[] =>
  pins.flatMap((pin) => {
    const space = spaces.space(pin.space);
    return space && (pin.tab !== "site" || space.siteFolder) ? [{ pin, space }] : [];
  });

/** A pin's space's name, with its parent's when another pinned space has the same one. */
export function pinLabel({ space }: ShownPin, pinned: ShownPin[], spaces: Pick<Spaces, "space">) {
  const parent = spaces.space(space.parent);
  const shared = pinned.some((p) => p.space.id !== space.id && p.space.name === space.name);
  return shared && parent ? `${parent.name} / ${space.name}` : space.name;
}

/** The pins, kept by the server so every device has them, and read again as often as the spaces. */
export function usePinList(onError: (e: unknown) => void) {
  /** Why the last change failed, until one works or it's dismissed. */
  const [error, setError] = useState<string>();
  const { value: pins = [], refresh } = usePolled(URL, parse, POLL_MS);
  const one = ({ space, tab }: Pin) => `${URL}/${encodeURIComponent(space)}/${tab}`;
  const change = (request: Promise<unknown>) =>
    void request
      .then(() => setError(undefined))
      .catch((e) => {
        setError(errorText(e));
        onError(e);
      })
      .finally(refresh);
  return {
    error,
    dismissError: () => setError(undefined),
    has: (pin: Pin) => pins.some((p) => samePin(p, pin)),
    shown: (spaces: Pick<Spaces, "space">) => shownPins(pins, spaces),
    add: (pin: Pin) => change(api(one(pin), { method: "PUT" })),
    remove: (pin: Pin) => change(api(one(pin), { method: "DELETE" })),
    /** Trades two pins' places: how one moves past its neighbour. */
    swap: (a: Pin, b: Pin) => change(postJson(`${URL}/swap`, { a, b })),
  };
}
export type PinsState = ReturnType<typeof usePinList>;

const NONE: PinsState = {
  error: undefined,
  dismissError: () => {},
  has: () => false,
  shown: () => [],
  add: () => {},
  remove: () => {},
  swap: () => {},
};
export const PinsContext = createContext<PinsState>(NONE);
export const usePins = () => useContext(PinsContext);
