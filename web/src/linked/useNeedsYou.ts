import { useState } from "react";
import { errorText, patchJson } from "../api";
import { atOther } from "./address";

/** Sets or clears the "needs you" mark of a space of a linked Meatspace, and says why if that didn't work. */
export function useNeedsYou(link: string, changed: () => unknown) {
  const [failed, setFailed] = useState<string>();
  const set = (space: string, needsYou: boolean) => {
    setFailed(undefined);
    patchJson(atOther(link, `spaces/${encodeURIComponent(space)}`), { settings: { needsYou } })
      .then(() => changed())
      .catch((e) => setFailed(errorText(e)));
  };
  return { set, failed, dismiss: () => setFailed(undefined) };
}
