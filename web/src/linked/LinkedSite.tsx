import { LinkedSite as Answer, SITE_SANDBOX } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../api";
import { Link } from "../Link";
import { openFullScreen } from "../site/fullScreen";
import { SiteBar } from "../site/SiteTab";
import type { Space } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { atOther, ownId } from "./address";
import "../site/site.css";

/**
 * Whether the browser gets the Site at `url`. Its Meatspace answers any origin; a login in front of it, or an address
 * with nothing there, gives the browser nothing to read, which a frame wouldn't say.
 */
const loads = (url: string) =>
  fetch(url, { method: "HEAD", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" }).then(
    (res) => res.ok || res.status === 404,
    () => false,
  );

type Opened = { url?: string | undefined; problem?: string };

/**
 * The Site of a linked Meatspace's space, served by that Meatspace at the address the user typed or else the one it says, never through this
 * one: the frame keeps its pages apart from the App, so there's no Back, and Home opens it anew with a new key.
 */
export function LinkedSite({ link, name, space, hidden }: Props) {
  const [opening, setOpening] = useState(0);
  const [opened, setOpened] = useState<Opened>();
  const open = useCallback(async (): Promise<Opened> => {
    const res = await api(atOther(link, `spaces/${ownId(space.id)}/site`));
    const { url } = Answer.parse(await res.json());
    if (!url || (await loads(url))) return { url };
    return {
      url,
      problem: `Can't load the Site from ${new URL(url).origin}: check that address, and that a login in front of it lets /linked-site/ through.`,
    };
  }, [link, space.id]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `opening` and another site folder open it anew
  useEffect(() => {
    let left = false;
    let retry: number | undefined;
    setOpened(undefined);
    // A link just turned on again reads as on before it's connected, so a call that fails is asked again.
    const ask = () =>
      open().then(
        (got) => !left && setOpened(got),
        (e) => {
          if (left) return;
          setOpened({ problem: errorText(e) });
          retry = window.setTimeout(ask, 3000);
        },
      );
    ask();
    return () => {
      left = true;
      window.clearTimeout(retry);
    };
  }, [open, opening, space.siteFolder]);
  const again = () => setOpening(opening + 1);
  const { url, problem } = opened ?? {};
  return (
    <div className="ms-site" hidden={hidden}>
      <SiteBar>
        <IconButton name="home" label="Home" className="ghost" onClick={again} />
        {/* With where it comes from, which the other side may have said itself. */}
        <span className="ms-row-detail">
          Site on {name}
          {url && ` · ${new URL(url).host}`}
        </span>
        {url && !problem && (
          <IconButton
            name="external"
            label="Open the first page full screen"
            className="ghost"
            onClick={() => openFullScreen(url)}
          />
        )}
      </SiteBar>
      {!opened && <LoadingState />}
      {problem && <ErrorState message={problem} onRetry={again} />}
      {opened && !url && !problem && (
        <p className="ms-site-none">
          {name} hasn't said an https address for its Sites. See{" "}
          <Link to={{ view: "admin", section: "links", item: name }}>Admin › Links › {name}</Link>.
        </p>
      )}
      {url && !problem && (
        <div className="ms-site-view">
          <iframe
            key={url}
            className="ms-site-frame"
            src={url}
            // Its Meatspace says the same, unless it's hacked: then its page could take the whole App's place.
            sandbox={SITE_SANDBOX}
            // The address is a key.
            referrerPolicy="no-referrer"
            title={`${space.name} site`}
          />
        </div>
      )}
    </div>
  );
}

type Props = { link: string; name: string; space: Space; hidden: boolean };
