import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock("node:fs");
});

const tmp = () => mkdtempSync(join(tmpdir(), "docwatch-"));
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(ok()).toBe(true);
};

test("changes in the folder and in new subfolders are reported", async () => {
  const { watchDocs } = await import("./doc-watch");
  const root = tmp();
  mkdirSync(join(root, "a"));
  const seen: (string | undefined)[] = [];
  const w = watchDocs(
    root,
    (f) => seen.push(f),
    () => {},
  );
  try {
    writeFileSync(join(root, "a", "x.md"), "x");
    await until(() => seen.includes("x.md"));
    mkdirSync(join(root, "b"));
    await until(() => seen.includes("b"));
    await new Promise((r) => setTimeout(r, 50));
    writeFileSync(join(root, "b", "y.md"), "y");
    await until(() => seen.includes("y.md"));
  } finally {
    w?.close();
    rmSync(root, { recursive: true });
  }
});

test("hidden folders and node_modules are not watched", async () => {
  const real = await vi.importActual<typeof import("node:fs")>("node:fs");
  const watched: string[] = [];
  vi.doMock("node:fs", () => ({
    ...real,
    watch: (dir: string, ...rest: unknown[]) => {
      watched.push(dir);
      return (real.watch as (...a: unknown[]) => unknown)(dir, ...rest);
    },
  }));
  const { watchDocs } = await import("./doc-watch");
  const root = tmp();
  for (const d of ["node_modules/pkg", ".git/objects", "docs"]) mkdirSync(join(root, d), { recursive: true });
  const w = watchDocs(
    root,
    () => {},
    () => {},
  );
  w?.close();
  rmSync(root, { recursive: true });
  expect(watched).toEqual([root, join(root, "docs")]);
});

test("running out of watches (ENOSPC) is reported, not thrown, and closes what was made", async () => {
  const real = await vi.importActual<typeof import("node:fs")>("node:fs");
  let made = 0;
  const closed = vi.fn();
  vi.doMock("node:fs", () => ({
    ...real,
    watch: (dir: string, ...rest: unknown[]) => {
      if (++made > 1)
        throw Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), { code: "ENOSPC" });
      const w = (real.watch as (...a: unknown[]) => import("node:fs").FSWatcher)(dir, ...rest);
      const close = w.close.bind(w);
      w.close = () => {
        closed();
        close();
      };
      return w;
    },
  }));
  const { watchDocs } = await import("./doc-watch");
  const root = tmp();
  mkdirSync(join(root, "docs"));
  const failed = vi.fn();
  const w = watchDocs(root, () => {}, failed);
  rmSync(root, { recursive: true });
  expect(w).toBeUndefined();
  expect(failed).toHaveBeenCalledTimes(1);
  expect(closed).toHaveBeenCalledTimes(1);
});

test("an error event on a watcher is reported once and does not throw", async () => {
  const { EventEmitter } = await import("node:events");
  const real = await vi.importActual<typeof import("node:fs")>("node:fs");
  const fake = Object.assign(new EventEmitter(), { close: vi.fn(), unref: vi.fn() });
  vi.doMock("node:fs", () => ({ ...real, watch: () => fake }));
  const { watchDocs } = await import("./doc-watch");
  const root = tmp();
  const failed = vi.fn();
  expect(watchDocs(root, () => {}, failed)).toBeDefined();
  fake.emit("error", Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }));
  fake.emit("error", new Error("again"));
  rmSync(root, { recursive: true });
  expect(failed).toHaveBeenCalledTimes(1);
  expect(fake.close).toHaveBeenCalled();
});
