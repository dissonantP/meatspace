import { SITE_SANDBOX, sitePath } from "@meatspace/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { hostOf, isMeatspaceHost } from "../meatspaceHost";
import { usePaneZoom, zoomPane } from "../paneZoom";
import { sitePageOf } from "../route";
import { isGlobal } from "../shortcuts/shortcuts";
import type { Space } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { NoSite } from "./CreateSite";
import { fullScreenTarget, openFullScreen } from "./fullScreen";
import { loadSiteState, pageOf, saveSiteState, startOf } from "./siteState";
import "./site.css";

/**
 * A space's Site tab: its site inline, under a bar with back, home (the site's index), its permalink, open full screen (in its own
 * browser tab; in the installed app, in this window, so Back returns) and reload; or, without one, No site with Create site.
 * `page` is one a link asked for: it shows instead of where the site was left.
 */
export function SiteTab({ space, onCreated, ...shown }: SiteProps & { onCreated: () => void }) {
  if (!space.siteFolder)
    return (
      <div className="ms-site-none">
        <NoSite space={space} onCreated={onCreated} />
      </div>
    );
  const Site = isMeatspaceHost(hostOf(space)) ? OwnSite : IsolatedSite;
  return <Site space={space} {...shown} />;
}

type SiteProps = {
  space: Space;
  hidden?: boolean | undefined;
  page?: string | undefined;
  /** The site is no longer on `page`. */
  onLeftPage?: (() => void) | undefined;
};

/**
 * A site on another machine, which serves it: the permalink leads there. The browser keeps its pages apart from the App
 * (site/address.ts in the server), so what page it's on can't be seen from here: there's no Back, and it opens at
 * its index, or the page a link asked for.
 */
function IsolatedSite({ space, hidden, page, onLeftPage }: SiteProps) {
  // Each arrival of a link, and Home, opens the frame anew: it can't be steered.
  const [opened, setOpened] = useState({ count: 0, page: "" });
  const [asked, setAsked] = useState<string>();
  if (asked !== page) {
    setAsked(page);
    const to = page === undefined ? undefined : sitePageOf(space.id, page);
    if (to !== undefined) setOpened({ count: opened.count + 1, page: to });
  }
  const url = sitePath(space.id);
  return (
    <div className="ms-site" hidden={hidden}>
      <SiteBar>
        <IconButton
          name="home"
          label="Home"
          className="ghost"
          onClick={() => {
            setOpened({ count: opened.count + 1, page: "" });
            onLeftPage?.();
          }}
        />
        <Permalink url={url} />
        <IconButton
          name="external"
          label="Open the first page full screen"
          className="ghost"
          onClick={() => openFullScreen(url)}
        />
      </SiteBar>
      <div className="ms-site-view">
        <iframe
          key={`${space.siteFolder} ${opened.count}`}
          className="ms-site-frame"
          src={url + opened.page}
          // Its machine says the same, unless it's hacked: then its page could take the whole App's place.
          sandbox={SITE_SANDBOX}
          title={`${space.name} site`}
        />
      </div>
    </div>
  );
}

/** The address row over the site: part of the frame, so its text is the frame's size. */
export const SiteBar = ({ children }: { children: ReactNode }) => (
  <div className="ms-site-bar ms-pane" {...usePaneZoom("frame")}>
    {children}
  </div>
);

const Permalink = ({ url }: { url: string }) => (
  <a className="ms-site-permalink" href={url} title={url} target={fullScreenTarget()} rel="noopener">
    {url}
  </a>
);

/** A site on Meatspace's own machine. */
function OwnSite({ space, hidden, page, onLeftPage }: SiteProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const linked = page === undefined ? undefined : sitePageOf(space.id, page);
  const { src, restore, remember } = useSiteState(space, frame, hidden, linked);
  // Once the frame goes on from a link's page, a reload should come back to where it went instead.
  const followLink = () => {
    const win = frame.current?.contentWindow;
    if (linked === undefined || !win) return;
    const now = pageOf(space.id, win);
    if (now === undefined || sitePageOf(space.id, now) !== linked) onLeftPage?.();
  };
  const [canBack, setCanBack] = useState(false);
  const url = sitePath(space.id);
  return (
    <div className="ms-site" hidden={hidden}>
      <SiteBar>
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
          onClick={() => openFullScreen(frame.current?.contentWindow?.location.href ?? url)}
        />
        <IconButton
          name="reset"
          label="Reload"
          className="ghost"
          onClick={() => frame.current?.contentWindow?.location.reload()}
        />
      </SiteBar>
      {/* Pointed at another folder, it shows from the top again. */}
      <div className="ms-site-view">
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
              followLink();
              trackBack(frame.current?.contentWindow, setCanBack);
              zoomFrom(frame.current?.contentWindow);
            }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The App never sees keys pressed in the site's page, so from there Ctrl/Cmd + − 0 zoom it as the space's content,
 * and the App's shortcuts are passed on.
 */
function zoomFrom(win: Window | null | undefined) {
  try {
    win?.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.defaultPrevented && zoomPane("content", e.key))
        e.preventDefault();
      else if (
        e.isTrusted &&
        !e.defaultPrevented &&
        isGlobal(e) &&
        !window.dispatchEvent(new KeyboardEvent("keydown", e))
      )
        e.preventDefault();
    });
  } catch {
    // It has gone to a page of another origin, which can't be listened to.
  }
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
 * scrolling and saves it when the tab goes away or the page unloads. A link's page (`linked`) overrides
 * both, at the start and whenever one arrives.
 */
function useSiteState(
  space: Space,
  frame: React.RefObject<HTMLIFrameElement | null>,
  hidden?: boolean,
  linked?: string,
) {
  const { id, siteFolder } = space;
  const [src, setSrc] = useState<string | undefined>(siteFolder ? undefined : sitePath(id));
  const pending = useRef<number | undefined>(undefined);
  const latest = useRef<{ page: string; scroll: number }>(undefined);
  /** The check that the remembered page is still there, which a link cancels. */
  const checking = useRef<AbortController>(undefined);
  const asked = useRef(linked);
  asked.current = linked;

  useEffect(() => {
    if (!siteFolder) return;
    const { page, scroll } = startOf(loadSiteState(id, siteFolder), asked.current);
    const index = sitePath(id);
    // A link's page is shown even if it's missing: falling back would look like the link led to the index.
    if (scroll === undefined) return setSrc(index + page);
    pending.current = scroll;
    const ctl = new AbortController();
    checking.current = ctl;
    fetch(index + page, { method: "HEAD", signal: ctl.signal })
      .then((r) => {
        if (ctl.signal.aborted) return;
        if (!r.ok) pending.current = undefined;
        setSrc(r.ok ? index + page : index);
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

  // A link while the site is already open. Declared before the scroll is put back, which it cancels.
  const steered = useRef(linked);
  useEffect(() => {
    if (steered.current === linked) return;
    steered.current = linked;
    if (linked === undefined) return;
    checking.current?.abort();
    pending.current = undefined;
    latest.current = undefined;
    // Replacing: the App's own history entry is the one Back should undo.
    const win = frame.current?.contentWindow;
    // Back to an address that names the page the site is still on: it keeps its state.
    const now = win && pageOf(id, win);
    if (typeof now === "string" && sitePageOf(id, now) === linked) return;
    if (win) win.location.replace(sitePath(id) + linked);
    else setSrc(sitePath(id) + linked);
  }, [id, linked, frame]);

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
