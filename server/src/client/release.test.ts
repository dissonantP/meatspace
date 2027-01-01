import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { z } from "zod";
import { claudeCli } from "../agents/cli/claude";
import type { SessionSetup } from "../agents/cli/cli";
import { codexCli } from "../agents/cli/codex";
import { clientMachine } from "../agents/cli/codex-machine";
import { AgentState, METHODS, Started } from "../machines/agents-api";
import { PROTOCOL } from "../machines/hello";
import { RELEASE } from "./release";
import { type ReleaseRecord, recordFile, releaseRecord } from "./release-record";

// Not called: a change to a release's record runs these (`vitest run --changed`).
import.meta.glob("./releases/*.json");

const read = (release: number) => JSON.parse(readFileSync(recordFile(release), "utf8")) as ReleaseRecord;
const releases = readdirSync(new URL("./releases", import.meta.url)).map((name) => Number.parseInt(name, 10));

/** What an earlier release has otherwise, or not at all, and works well enough with: nothing that restricts an agent. */
const DISPENSABLE: string[] = [
  // One without this is shown as needing an update where its load would be.
  "system",
  // One without them doesn't say it shares instructions, so it's sent none.
  "shared instructions",
  "shared result",
  // One without them doesn't say it shows its own files, so it isn't asked for them.
  "own files request",
  "own files",
  // One without them doesn't say it takes a login, so it's sent none.
  "claude login",
  "claude login answer",
  // One without these doesn't say it holds agents, so it's asked for them as before (see agents-api.ts).
  "to what runs the agents",
  "what runs the agents",
  "from what runs the agents",
  // One without these lists no accounts: none to switch and none to remove.
  ...["List", "Switch", "Remove"].flatMap((call) => [`work.accounts${call} args`, `work.accounts${call} result`]),
];

const plain = (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/** Without the add-account terminal, which a client that lists no accounts is never asked for. */
const asBefore = (value: unknown) =>
  value === undefined
    ? undefined
    : JSON.parse(JSON.stringify(value), (key, v) =>
        key === "anyOf" ? v.filter((one: { properties?: object }) => !one.properties?.hasOwnProperty("addAccount")) : v,
      );

/** Without how hooks are on the machine, which a client that takes none doesn't say and the server does without. */
const withoutHooks = (name: string, value: unknown) => {
  if (name !== "shared result" || value === undefined) return value;
  const { properties, ...rest } = value as { properties: Record<string, unknown> };
  const { hooks: _, ...others } = properties;
  return { ...rest, properties: others };
};

/** Without the files copied despite their names, which the server only puts in a set for a release that takes them. */
const withoutSecretNamed = (name: string, value: unknown) => {
  if (name !== "shared instructions" || value === undefined) return value;
  const { properties, ...rest } = value as { properties: Record<string, unknown> };
  const { secretNamed: _, ...others } = properties;
  return { ...rest, properties: others };
};

/** What passes only between the server and a client that it's the ACP client of. */
const before = { "agent started": z.toJSONSchema(Started), "agent state": z.toJSONSchema(AgentState) };

/** Whatever the server sends to another machine to start a session, built by its own code */
function sent() {
  const role = { id: "r", name: "R", description: "", prompt: "p", tools: ["Read"], model: "opus" };
  // The hook that holds a session is only for the server's own machine.
  const setup: Required<Omit<SessionSetup, "guard">> = {
    cwd: "/w",
    role,
    tools: {} as never,
    skillOverrides: { off: "off" },
    windowSize: 200_000,
    // Only for sessions on the server's own machine.
    readable: [],
  };
  const codex = codexCli(clientMachine({ askProfile: "meatspace_ask_0123456789abcdef", skills: [] }), () => "Here.");
  const asSent = (params: object) => JSON.parse(JSON.stringify({ cwd: "/w", mcpServers: [], ...params }));
  return {
    claude: [claudeCli.sessionParams({ cwd: "/w" }), claudeCli.sessionParams(setup)].map(asSent),
    codex: [codex.sessionParams({ cwd: "/w" }), codex.sessionParams(setup)].map(asSent),
  };
}

test("a change to what the client takes from the server is a new release", () => {
  expect(plain(releaseRecord()), "run: npm run release-client").toEqual(read(RELEASE));
  expect(Math.max(...releases)).toBe(RELEASE);
});

test("the clients out there take what this server sends, with nothing lost that restricts an agent", () => {
  const same = releases.map(read).filter((r) => r.protocol === PROTOCOL);
  expect(same.length).toBeGreaterThan(0);
  const { exchanged: now } = releaseRecord();
  for (const { release, methods, sessions, exchanged } of same) {
    const advice = (what: string) =>
      `release ${release} doesn't take ${what}: raise PROTOCOL, or if agents there do without it safely, add it to DISPENSABLE`;
    if (methods) for (const method of METHODS) expect(methods, advice(method)).toContain(method);
    // Simply the same: whether two that differ still fit each other is for a person to say.
    const passes = methods ? { ...now, ...plain(before) } : now;
    for (const name of new Set([...Object.keys(passes), ...Object.keys(exchanged)]))
      if (exchanged[name] !== undefined || !DISPENSABLE.includes(name))
        expect(withoutSecretNamed(name, withoutHooks(name, asBefore(passes[name]))), advice(name)).toEqual(
          withoutSecretNamed(name, withoutHooks(name, asBefore(exchanged[name]))),
        );
    for (const [cli, schema] of Object.entries(sessions))
      for (const params of sent()[cli as keyof typeof sessions]) {
        // As JSON Schema it takes nothing it doesn't know, so what the client would drop shows here.
        const issues = z.fromJSONSchema(schema as never).safeParse(params).error?.issues ?? [];
        for (const issue of issues) {
          const at = (key?: string) => [cli, ...issue.path, ...(key ? [key] : [])].join(".");
          const lost = issue.code === "unrecognized_keys" ? issue.keys.map(at) : [at()];
          for (const what of lost) expect(DISPENSABLE, advice(what)).toContain(what);
        }
      }
  }
});
