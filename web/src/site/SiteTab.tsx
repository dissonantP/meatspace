import { LOCAL_HOST, sitePath } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import type { Space } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { NoSite } from "./CreateSite";
import { loadSiteState, pageOf, saveSiteState } from "./siteState";
import "./site.css";

/**
 * A space's Site tab: its site inline, under a bar with back, home (the site's index), its permalink, open full screen (in its own
 * browser tab) and reload; or, without one, No site with Create site.
 */
export function SiteTab({ space, onCreated, hidden }: { space: Space; onCreated: () => void; hidden?: boolean }) {
  if (!space.siteFolder)
    return (
      <div className="ms-site-none">
        <NoSite space={space} onCreated={onCreated} />
      </div>
    );
  const Site = (space.host ?? LOCAL_HOST) === LOCAL_HOST ? OwnSite : IsolatedSite;
  return <Site space={space} hidden={hidden} />;
}

/**
 * A site on another machine. The browser keeps its pages apart from the App (site/address.ts in the server), so what
 * page it's on can't be seen from here: there's no Back, and it opens at its index.
 */
function IsolatedSite({ space, hidden }: { space: Space; hidden?: boolean | undefined }) {
  const [opened, setOpened] = useState(0);
  const url = sitePath(space.id);
  return (
    <div className="ms-site" hidden={hidden}>
      <div className="ms-site-bar">
        <IconButton name="home" label="Home" className="ghost" onClick={() => setOpened(opened + 1)} />
        <Permalink url={url} />
        <IconButton
          name="external"
          label="Open the first page full screen"
          className="ghost"
          onClick={() => window.open(url, "_blank", "noopener")}
        />
      </div>
      <iframe key={`${space.siteFolder} ${opened}`} className="ms-site-frame" src={url} title={`${space.name} site`} />
    </div>
  );
}

const Permalink = ({ url }: { url: string }) => (
  <a className="ms-site-permalink" href={url} target="_blank" rel="noopener">
    {url}
  </a>
);

/** A site on Meatspace's own machine. */
function OwnSite({ space, hidden }: { space: Space; hidden?: boolean | undefined }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const { src, restore, remember } = useSiteState(space, frame, hidden);
  const [canBack, setCanBack] = useState(false);
  const url = sitePath(space.id);
  return (
    <div className="ms-site" hidden={hidden}>
      <div className="ms-site-bar">
        <IconButton
          name="back"
          label="Back"
          className="ghost"
          // Only within the site: with nothing to go back to in the frame, history.back() would leave the app's route.
          disabled={!canBack}
          onClick={() => canBack && frame.current?.contentWindow?.history.back()}
        />
        <IconButton
          name="home"
          label="Home"
          className="ghost"
          onClick={() => frame.current?.contentWindow?.location.assign(url)}
        />
        <Permalink url={url} />
        <IconButton
          name="external"
          label="Open full screen"
          className="ghost"
          // The page the site is on now, which may be a sub-page.
          onClick={() => window.open(frame.current?.contentWindow?.location.href ?? url, "_blank", "noopener")}
        />
        <IconButton
          name="reset"
          label="Reload"
          className="ghost"
          onClick={() => frame.current?.contentWindow?.location.reload()}
        />
      </div>
      {/* Pointed at another folder, it shows from the top again. */}
      {src !== undefined && (
        <iframe
          key={space.siteFolder}
          ref={frame}
          className="ms-site-frame"
          src={src}
          title={`${space.name} site`}
          onLoad={() => {
            restore();
            remember();
            trackBack(frame.current?.contentWindow, setCanBack);
          }}
        />
      )}
    </div>
  );
}

/** Keeps `set` true while the frame has an earlier entry of its own to go back to. */
function trackBack(win: Window | null | undefined, set: (can: boolean) => void) {
  if (!win) return set(false);
  const nav = (win as Window & { navigation?: EventTarget & { canGoBack: boolean } }).navigation;
  if (!nav) return set(win.history.length > 1);
  const update = () => set(nav.canGoBack);
  update();
  nav.addEventListener("currententrychange", update);
}

/**
 * Where the site was left, kept per space in this browser: the page to open it on (the site's index
 * when that page is gone) and the scroll to restore once it loads. `remember` follows the open page's
 * scrolling and saves it when the tab goes away or the page unloads.
 */
function useSiteState(space: Space, frame: React.RefObject<HTMLIFrameElement | null>, hidden?: boolean) {
  const { id, siteFolder } = space;
  const [src, setSrc] = useState<string | undefined>(siteFolder ? undefined : sitePath(id));
  const pending = useRef<number | undefined>(undefined);
  const latest = useRef<{ page: string; scroll: number }>(undefined);

  useEffect(() => {
    if (!siteFolder) return;
    const saved = loadSiteState(id, siteFolder);
    const index = sitePath(id);
    if (!saved?.page) return setSrc(index);
    pending.current = saved.scroll;
    const ctl = new AbortController();
    fetch(index + saved.page, { method: "HEAD", signal: ctl.signal })
      .then((r) => {
        if (!r.ok) pending.current = undefined;
        setSrc(r.ok ? index + saved.page : index);
      })
      .catch(() => {
        if (!ctl.signal.aborted) setSrc(index);
      });
    return () => ctl.abort();
  }, [id, siteFolder]);

  useEffect(() => {
    if (!siteFolder) return;
    const flush = () => latest.current && saveSiteState(id, { folder: siteFolder, ...latest.current });
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [id, siteFolder]);

  // Hidden, the page may lose its scroll; it's put back when shown again.
  const hiddenNow = useRef(hidden);
  useEffect(() => {
    hiddenNow.current = hidden;
    const y = latest.current?.scroll;
    if (hidden || !y) return;
    // The frame is laid out again over a few frames, which can clamp the scroll; put it back until it holds.
    let tries = 0;
    const put = () => {
      const win = frame.current?.contentWindow;
      if (win && Math.abs(win.scrollY - y) > 1) win.scrollTo(0, y);
      if (++tries > 20) clearInterval(timer);
    };
    const timer = setInterval(put, 50);
    put();
    return () => clearInterval(timer);
  }, [hidden, frame]);

  const restore = () => {
    const y = pending.current;
    pending.current = undefined;
    if (!y) return;
    const win = frame.current?.contentWindow;
    win?.scrollTo(0, y);
    // Again once the frame has its size (it may only just have been laid out).
    requestAnimationFrame(() => win?.scrollTo(0, y));
  };
  const remember = () => {
    const win = frame.current?.contentWindow;
    if (!win) return;
    const update = () => {
      const page = pageOf(id, win);
      // Hidden, the frame is resized and its scroll clamped: not the reader's.
      if (page === undefined || hiddenNow.current) return;
      latest.current = { page, scroll: win.scrollY };
      if (siteFolder) saveSiteState(id, { folder: siteFolder, ...latest.current });
    };
    update();
    win.addEventListener("scroll", update, { passive: true });
  };
  return { src, restore, remember };
}
