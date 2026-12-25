import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { FolderError } from "../agents/registry";
import { commandWork, type HostWork } from "../hosts/work";
import { clientWork } from "../machines/testing";
import { DocNotFoundError } from "../spaces/docs";
import { CommandBusyError, stopCommands } from "./commands";

afterEach(stopCommands);

const input = (text = "") => new Uint8Array(Buffer.from(text));
type Line = {
  stdout?: string;
  stderr?: string;
  exit?: number | null;
  signal?: string;
  timedOut?: true;
  error?: string;
};

async function linesOf(output: ReadableStream<Uint8Array>): Promise<Line[]> {
  const text = await new Response(output).text();
  return text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
}
const said = (lines: Line[], from: "stdout" | "stderr" = "stdout") => lines.map((l) => l[from] ?? "").join("");

// The same runner serves a space here and, in the client, one on another machine.
const kinds: [string, (root: string) => HostWork][] = [
  ["here", () => commandWork([])],
  ["on a machine with a client", (root) => clientWork([root])],
];

describe.each(kinds)("a site's code %s", (_, workFor) => {
  function make(commands: object = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "meatspace-runner-")));
    const put = (path: string, text: string) => {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    put("site/commands.json", JSON.stringify(commands));
    const site = workFor(root).site(root, "site");
    return { root, put, site };
  }

  test("a command runs in the space's folder, with its output, both kinds, and its exit code", async () => {
    const { root, site } = make({ go: { run: ["sh", "-c", "pwd; echo oops >&2; exit 3"] } });
    const lines = await linesOf(await site.command("go", input()));
    expect(said(lines)).toBe(`${root}\n`);
    expect(said(lines, "stderr")).toBe("oops\n");
    expect(lines.at(-1)).toEqual({ exit: 3 });
  });

  test("what a page sends is only ever data on its stdin", async () => {
    const { site, root } = make({ echo: { run: "cat" }, args: { run: ["echo", "$(touch x)", ";", "touch", "x"] } });
    const sent = '$(touch x); `touch x`\n"é';
    expect(said(await linesOf(await site.command("echo", input(sent))))).toBe(sent);
    expect(said(await linesOf(await site.command("args", input(sent))))).toBe("$(touch x) ; touch x\n");
    expect(existsSync(join(root, "x"))).toBe(false);
  });

  test("its output comes while it runs, and it doesn't run twice at once unless it may", async () => {
    const wait = ["sh", "-c", "echo started; cat go 2>/dev/null; while [ ! -e go ]; do sleep 0.02; done; echo done"];
    const { put, site } = make({ slow: { run: wait }, many: { run: wait, overlap: true } });
    const output = (await site.command("slow", input())).getReader();
    expect(Buffer.from((await output.read()).value ?? []).toString()).toBe('{"stdout":"started\\n"}\n');
    await expect(site.command("slow", input())).rejects.toThrow(CommandBusyError);
    const both = [await site.command("many", input()), await site.command("many", input())];
    // The page goes; the command doesn't, and another page can follow it.
    await output.cancel();
    const later = await site.latestRun("slow");
    put("go", "");
    expect(said(await linesOf(later))).toBe("started\ndone\n");
    for (const one of both) expect((await linesOf(one)).at(-1)).toEqual({ exit: 0 });
    expect(said(await linesOf(await site.latestRun("slow")))).toBe("started\ndone\n");
    expect((await linesOf(await site.command("slow", input()))).at(-1)).toEqual({ exit: 0 });
  });

  test("one that's out of time ends, with what it started", async () => {
    const run = ["sh", "-c", "(sleep 0.8; touch late) & echo on; wait"];
    const { root, site } = make({ long: { run, timeoutSeconds: 0.2 } });
    expect((await linesOf(await site.command("long", input()))).at(-1)).toMatchObject({ exit: null, timedOut: true });
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(existsSync(join(root, "late"))).toBe(false);
  });

  test("only what's listed runs, and one that can't start says so", async () => {
    const { put, site } = make({ gone: { run: "./nope" } });
    await expect(site.command("sh", input())).rejects.toThrow(DocNotFoundError);
    await expect(site.command("toString", input())).rejects.toThrow(DocNotFoundError);
    await expect(site.latestRun("gone")).rejects.toThrow(DocNotFoundError);
    expect((await linesOf(await site.command("gone", input()))).at(-1)).toMatchObject({
      exit: null,
      error: expect.stringContaining("ENOENT"),
    });
    put("site/commands.json", '{"x": {"run": "ls", "shell": true}}');
    await expect(site.command("x", input())).rejects.toThrow(FolderError);
    await expect(site.command("x", input())).rejects.toThrow("commands.json can't be used");
  });

  test("a command that ends with the server or the client", async () => {
    const { root, site } = make({ long: { run: ["sh", "-c", "echo $$ >> pids; exec sleep 60"], overlap: true } });
    for (const _ of [1, 2]) await site.command("long", input());
    const pids = await vi.waitFor(() => {
      const all = readFileSync(join(root, "pids"), "utf8").trim().split("\n").map(Number);
      expect(all).toHaveLength(2);
      return all;
    });
    stopCommands();
    for (const pid of pids) await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  });

  test("a handler answers, works on its space's files and writes to its own agent", async () => {
    const { root, put, site } = make();
    put(
      "site/handlers/save.js",
      `export default async ({ request, files, agent }) => {
        await files.write("notes/x.txt", await request.text());
        await agent.send("saved " + new URL(request.url).search);
        return new Response("ok é", { status: 201, headers: { etag: "b", "set-cookie": "a=b" } });
      };`,
    );
    const sent: string[] = [];
    const request = new Request("http://m/site/x/handlers/save?q=1", { method: "POST", body: "text é" });
    const res = await site.handler("save", request, async (text) => sent.push(text));
    expect([res.status, res.headers.get("etag"), res.headers.get("set-cookie")]).toEqual([201, "b", null]);
    expect(await res.text()).toBe("ok é");
    expect(readFileSync(join(root, "notes/x.txt"), "utf8")).toBe("text é");
    expect(sent).toEqual(["saved ?q=1"]);
  });

  test("a handler that fails says why, after its messages; a missing one, or one through a link, is missing", async () => {
    const { root, put, site } = make();
    put(
      "site/handlers/bad.js",
      `export default async ({ agent }) => { await agent.send("before"); throw new Error("no luck"); };`,
    );
    put("elsewhere.js", "export default () => 1;");
    symlinkSync(join(root, "elsewhere.js"), join(root, "site/handlers/link.js"));
    const sent: string[] = [];
    const run = (name: string) => site.handler(name, new Request("http://m/x"), async (text) => sent.push(text));
    await expect(run("bad")).rejects.toThrow("no luck");
    expect(sent).toEqual(["before"]);
    for (const name of ["nope", "link", "../../elsewhere"]) await expect(run(name)).rejects.toThrow();
  });
});

describe("on a machine with a client", () => {
  function make() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "meatspace-runner-")));
    mkdirSync(join(root, "site/handlers"), { recursive: true });
    const work = clientWork([root]);
    return { root, work, files: work.files(root), site: work.site(root, "site") };
  }

  test("the server can't list a command, nor have a handler change what it couldn't itself", async () => {
    const { root, work, files, site } = make();
    await expect(files.writeText("site/commands.json", "{}")).rejects.toThrow("only be changed on the machine");
    mkdirSync(join(root, ".git"));
    const code = 'export default ({ files }) => files.write(".git/config", "x");';
    await files.writeText("site/handlers/h.js", code);
    await expect(site.handler("h", new Request("http://m/x"), async () => {})).rejects.toThrow(
      "only be changed on the machine",
    );
    await expect(work.site(tmpdir(), "x").command("x", input())).rejects.toThrow(FolderError);
  });

  test("a handler there gets no login, and can't flood its agent", async () => {
    const { root, site } = make();
    writeFileSync(
      join(root, "site/handlers/h.js"),
      `export default async ({ request, agent }) => {
        if (request.method === "POST") for (let i = 0; i < 50; i++) await agent.send("hi");
        return [...request.headers].map(([k]) => k);
      };`,
    );
    const headers = { cookie: "a=b", authorization: "x", "x-forwarded-access-token": "x", "content-type": "a/b" };
    const sent: string[] = [];
    const run = (method: string) =>
      site.handler("h", new Request("http://m/x", { method, headers }), async (text) => sent.push(text));
    expect(await (await run("GET")).json()).toEqual(["content-type"]);
    await expect(run("POST")).rejects.toThrow("at most");
    expect(sent).toHaveLength(20);
  });

  test("handlers don't run on a Node that can't keep them off the network", async () => {
    const { root, site } = make();
    writeFileSync(join(root, "site/handlers/h.js"), "export default () => 1;");
    const flags = vi.spyOn(process, "allowedNodeEnvironmentFlags", "get").mockReturnValue(new Set());
    await expect(site.handler("h", new Request("http://m/x"), async () => {})).rejects.toThrow("Node 25");
    flags.mockRestore();
  });
});
