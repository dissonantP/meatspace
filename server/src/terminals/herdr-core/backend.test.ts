import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { TerminalRequestError, type TerminalStream } from "../backend";
import { remoteShell } from "../remote";
import { hasHc, IsolatedCore } from "../testing/core";
import { HerdrCoreBackend, OWNER_LABEL } from "./backend";

/** Attaches and collects output until `until` matches it (or the stream closes). */
function watch(backend: HerdrCoreBackend, id: string) {
  let text = "";
  let waiters: (() => void)[] = [];
  const closed: { reason?: string; ended?: boolean } = {};
  const stream: TerminalStream = backend.attach(id, {
    onData: (bytes) => {
      text += Buffer.from(bytes).toString("utf8");
      for (const w of waiters) w();
    },
    onClose: (reason, ended) => {
      Object.assign(closed, { reason, ended });
      for (const w of waiters) w();
    },
  });
  // Waits as long as the test may: a shell starting under load can take a while.
  const until = (re: RegExp | (() => boolean)) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (typeof re === "function" ? re() : re.test(text)) {
          waiters = waiters.filter((w) => w !== check);
          resolve();
        }
      };
      waiters.push(check);
      check();
    });
  return { stream, until, closed, text: () => text };
}

// Works with any shell (the user's may be fish): the typed line never contains "meat42stick" itself.
describe.skipIf(!hasHc())("HerdrCoreBackend on a private herdr-core", { timeout: 20_000 }, () => {
  const core = new IsolatedCore();
  let backend: HerdrCoreBackend;
  beforeAll(() => {
    core.start();
    backend = new HerdrCoreBackend(core.socket);
  });
  afterAll(() => core.stop());

  test("spawn, type, leave, reattach with the screen intact, resize, kill", async () => {
    const t = await backend.spawn({ spaceId: "s1", name: "shell-1", cwd: core.dir });
    expect(t).toMatchObject({ name: "shell-1", cwd: core.dir, spaceId: "s1" });
    expect((await backend.list()).map((x) => x.id)).toEqual([t.id]);

    const first = watch(backend, t.id);
    first.stream.write(new TextEncoder().encode("printf 'meat%dstick\\n' 42\r"));
    await first.until(/meat42stick/);
    first.stream.close();

    // A fresh attach paints the current screen, so what was typed earlier is still there.
    const second = watch(backend, t.id);
    await second.until(/meat42stick/);
    second.stream.resize(100, 30);
    await expect.poll(async () => (await backend.get(t.id))?.cols, { timeout: 5000 }).toBe(100);

    expect(await backend.kill(t.id)).toBe(true);
    await second.until(() => second.closed.ended !== undefined);
    expect(second.closed.ended).toBe(true);
    await expect.poll(() => backend.get(t.id), { timeout: 5000 }).toBeNull();
  });

  test("terminals meatspace didn't start are invisible to it", async () => {
    const other = JSON.parse(core.hc("run", "--bg", "--json", "--no-parent", "--name", "not-ours", "sleep", "60")) as {
      address?: string;
    };
    const all = JSON.parse(core.hc("ls", "--json")) as { terminals: { address: string; name: string }[] };
    const address = other.address ?? all.terminals.find((x) => x.name === "not-ours")?.address ?? "";
    expect(address).not.toBe("");
    expect(await backend.list()).toEqual([]);
    expect(await backend.get(address)).toBeNull();
    expect(await backend.get("../..")).toBeNull();
    const w = watch(backend, address);
    await w.until(() => w.closed.ended !== undefined);
    expect(w.closed).toEqual({ reason: "no such terminal", ended: true });
    expect(w.text()).toBe("");
    expect(await backend.kill(address)).toBe(false);
    expect(JSON.parse(core.hc("get", "--json", address))).toMatchObject({ state: "live" });
  });

  test("a terminal of ours from before spaces isn't listed, attached or killed", async () => {
    const old = JSON.parse(
      core.hc("run", "--bg", "--json", "--no-parent", "--label", `${OWNER_LABEL}=1`, "--name", "old", "sleep", "60"),
    ) as { address: string };
    try {
      expect(await backend.get(old.address)).toBeNull();
      expect((await backend.list()).map((t) => t.id)).not.toContain(old.address);
      expect(await backend.kill(old.address)).toBe(false);
    } finally {
      core.hc("kill", old.address);
    }
  });

  test("a name is any line, shared by several, and changes", async () => {
    const a = await backend.spawn({ spaceId: "s1", name: "dev server", cwd: core.dir });
    const b = await backend.spawn({ spaceId: "s1", name: "dev server", cwd: core.dir });
    expect([a.name, b.name]).toEqual(["dev server", "dev server"]);
    expect(await backend.rename(a.id, "Tests: unit")).toBe(true);
    expect(await backend.get(a.id)).toMatchObject({ name: "Tests: unit" });
    expect(await backend.rename("t999", "x")).toBe(false);
  });

  test("a missing folder is the caller's error", async () => {
    await expect(backend.spawn({ spaceId: "s1", cwd: `${core.dir}/missing` })).rejects.toBeInstanceOf(
      TerminalRequestError,
    );
  });

  test("a shell on another host starts in its folder there, and ends with it", async () => {
    // `env` reaches this machine, as a remote host's prefix would reach that one; its shell there is sh.
    const argv = remoteShell(["env", "SHELL=/bin/sh"], core.dir);
    const t = await backend.spawn({ spaceId: "s1", cwd: core.dir, remote: { argv } });
    expect(t).toMatchObject({ cwd: core.dir, foreground: "" });
    const w = watch(backend, t.id);
    await w.until(/\$ /);
    w.stream.write(new TextEncoder().encode("pwd; printf 'meat%dstick\\n' 42\r"));
    await w.until(/meat42stick/);
    expect(w.text()).toContain(core.dir);
    w.stream.write(new TextEncoder().encode("exit\r"));
    await w.until(() => w.closed.ended === true);
    expect(await backend.get(t.id)).toBeNull();
  });
});
