import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Space } from "./spaces/spaces";

/** The module as a browser with `stored` in localStorage loads it. */
async function load(stored: Record<string, string> = {}) {
  vi.resetModules();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => stored[k] ?? null,
    setItem: (k: string, v: string) => {
      stored[k] = v;
    },
  });
  return import("./paneZoom");
}

afterEach(() => vi.unstubAllGlobals());

describe("pane zoom", () => {
  it("steps through the levels, stops at the ends, and 0 resets", async () => {
    const { paneZoomKey } = await load();
    expect(paneZoomKey(1, "+")).toBe(1.125);
    expect(paneZoomKey(1, "-")).toBe(0.875);
    expect(paneZoomKey(0.75, "-")).toBe(0.75);
    expect(paneZoomKey(2, "=")).toBe(2);
    expect(paneZoomKey(1.5, "0")).toBe(1);
    expect(paneZoomKey(1, "k")).toBeUndefined();
  });

  it("starts the frame at the zoom the sidebar had, and the content at the space's", async () => {
    const { paneZoom } = await load({ "meatspace.paneZoom.nav": "0.875", "meatspace.paneZoom.space": "0.75" });
    expect(paneZoom("frame")).toBe(0.875);
    expect(paneZoom("content")).toBe(0.75);
  });

  it("zooms one without the other, and keeps it", async () => {
    const stored: Record<string, string> = {};
    const { paneZoom, zoomPane } = await load(stored);
    expect(zoomPane("content", "-")).toBe(true);
    expect(zoomPane("content", "k")).toBe(false);
    expect([paneZoom("frame"), paneZoom("content")]).toEqual([1, 0.875]);
    expect(stored).toEqual({ "meatspace.paneZoom.space": "0.875" });
  });

  it("keeps a Site's address row at the frame's size", async () => {
    await load({ "meatspace.paneZoom.nav": "1.25", "meatspace.paneZoom.space": "0.75" });
    const { SiteTab } = await import("./site/SiteTab");
    const space = { id: "s1", name: "S", host: "other", siteFolder: "site" } as Space;
    const html = renderToStaticMarkup(<SiteTab space={space} onCreated={() => {}} />);
    expect(html).toContain('<div class="ms-site-bar ms-pane" data-zoom-pane="frame" style="--zoom:1.25">');
  });
});
