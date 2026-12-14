import { useEffect } from "react";
import { navigate, type Route } from "../route";
import type { Spaces } from "../spaces/spaces";

/** A space link with an id prefix (agents shorten ids) takes the full id in the address, replacing the entry. */
export function useSpaceLink(route: Route, spaces: Spaces) {
  const key = route.view === "space" ? route.space : undefined;
  const found = key && spaces.spaces ? spaces.match(key) : undefined;
  const id = found?.found === "one" && found.id !== key ? found.id : undefined;
  useEffect(() => {
    if (id && route.view === "space") navigate({ ...route, space: id }, { replace: true });
  }, [id, route]);
}
