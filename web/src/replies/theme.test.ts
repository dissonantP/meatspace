import { expect, test } from "vitest";
import { applyTheme } from "./theme";

/** What applyTheme touches of the page's root. */
function root() {
  const attrs = new Map<string, string>();
  const style = new Map<string, string>();
  const el = {
    dataset: {} as Record<string, string>,
    setAttribute: (n: string, v: string) => attrs.set(n, v),
    removeAttribute: (n: string) => attrs.delete(n),
    style: { setProperty: (n: string, v: string) => style.set(n, v), removeProperty: (n: string) => style.delete(n) },
  };
  return { el: el as unknown as HTMLElement, dataset: el.dataset, attrs, style };
}

const pair = (light: string, dark: string): [string, string] => [light, dark];
const text = pair("#111111", "#eeeeee");
const ground = pair("#ffffff", "#101010");
const colors = { ground, ink: text, dim: text, line: text, main: text, ok: text, now: text, bad: text, tile: ground };

test("a made theme's choices and colors go on the page, and the next theme clears them", () => {
  const page = root();
  applyTheme(page.el, "custom-a", { id: "custom-a", name: "A", spec: { font: "serif", colors } });
  expect(page.dataset.replyTheme).toBe("custom");
  expect(page.attrs.get("data-rt-font")).toBe("serif");
  expect(page.style.get("--rt-ink")).toBe("light-dark(#111111, #eeeeee)");
  applyTheme(page.el, "zine");
  expect(page.dataset.replyTheme).toBe("zine");
  expect([page.attrs.size, page.style.size]).toEqual([0, 0]);
});

test("a theme that's gone shows as no theme", () => {
  const page = root();
  applyTheme(page.el, "custom-gone");
  expect(page.dataset.replyTheme).toBe("none");
});
