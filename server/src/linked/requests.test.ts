import { chmodSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { tmp } from "../chain/testing/server";
import { addKeyLine, removeKeyLine } from "./authorized-keys";
import { Links } from "./links";
import { LinkRequests, linkCode } from "./requests";

const key = (letter: string) => `ssh-ed25519 ${letter.repeat(43)} meatspace-link`;
const keysFile = (home: string) => join(home, ".ssh", "authorized_keys");

function side(now = () => Date.now()) {
  const links = new Links(tmp());
  const home = tmp();
  const requests = new LinkRequests({
    links,
    home,
    now,
    folder: () => tmp(),
    serveCommand: (link) => ["/run.sh", "link", "/peer.sock", link],
  });
  const ask = (over: Partial<Parameters<LinkRequests["take"]>[0]> = {}) =>
    requests.take({ id: "other", name: "laptop", key: key("A"), check: false, ...over });
  return { links, home, requests, ask };
}

test("a request gives nothing until it's approved, which adds the line; removing the link is left to the admin", () => {
  const { links, home, requests, ask } = side();
  expect(ask()).toBe("waiting");
  expect(links.all()).toEqual([]);
  expect(() => readFileSync(keysFile(home))).toThrow();
  const [request] = requests.list();
  expect(request).toMatchObject({ name: "laptop", code: linkCode(key("A")) });

  const id = requests.approve(request?.id as string);
  expect(links.must(id).gives).toMatchObject({ level: "isolated", user: false, account: false });
  expect(readFileSync(keysFile(home), "utf8")).toBe(
    `restrict,command="'/run.sh' 'link' '/peer.sock' '${id}'" ${key("A")}\n`,
  );
  expect(statSync(keysFile(home)).mode & 0o777).toBe(0o600);
  expect(requests.list()).toEqual([]);
  expect(ask({ check: true })).toBe("linked");
});

test("requests are replaced, limited, expire and can be rejected; a check makes none", () => {
  let now = Date.now();
  const { requests, ask } = side(() => now);
  expect(ask({ check: true })).toBe("gone");
  ask();
  ask({ name: "again" });
  expect(requests.list().map((r) => r.name)).toEqual(["again"]);
  for (const letter of "BCDEFG") ask({ id: letter, key: key(letter), name: letter });
  expect(requests.list().map((r) => r.name)).toEqual(["C", "D", "E", "F", "G"]);
  requests.reject(requests.list()[0]?.id as string);
  expect(ask({ id: "C", key: key("C"), check: true })).toBe("gone");
  now += 3600_001;
  expect(requests.list()).toEqual([]);
  expect(() => ask({ key: 'ssh-ed25519 x" command="sh' })).toThrow();
});

test("nothing around a key gets into authorized_keys", () => {
  const { home, requests, ask } = side();
  ask({ key: `\n${key("A")}\n` });
  requests.approve(requests.list()[0]?.id as string);
  expect(readFileSync(keysFile(home), "utf8").split("\n")).toEqual([expect.stringMatching(/^restrict,command=/), ""]);
  expect(() => addKeyLine(home, "one\ntwo")).toThrow("line break");
});

test("authorized_keys keeps the rest and its mode; a link or another's file is left alone", () => {
  const home = tmp();
  mkdirSync(join(home, ".ssh"));
  writeFileSync(keysFile(home), "# mine\nssh-rsa AAAA me");
  chmodSync(keysFile(home), 0o640);
  addKeyLine(home, "ours");
  addKeyLine(home, "ours");
  expect(readFileSync(keysFile(home), "utf8")).toBe("# mine\nssh-rsa AAAA me\nours\n");
  removeKeyLine(home, "ours");
  expect(readFileSync(keysFile(home), "utf8")).toBe("# mine\nssh-rsa AAAA me\n");
  expect(statSync(keysFile(home)).mode & 0o777).toBe(0o640);

  const other = tmp();
  mkdirSync(join(other, ".ssh"));
  symlinkSync(keysFile(home), keysFile(other));
  expect(() => addKeyLine(other, "ours")).toThrow("isn't a file of yours");
  expect(() => removeKeyLine(other, "ssh-rsa AAAA me")).toThrow("isn't a file of yours");
});

test("removing a link takes back what it asked, so it can't be approved", async () => {
  const there = side();
  const links = new Links(tmp());
  const requests = new LinkRequests({
    links,
    home: tmp(),
    folder: () => tmp(),
    serveCommand: () => [],
    ask: async (_command, _dir, line) => there.requests.take(JSON.parse(line.slice(line.indexOf("{"))).request),
  });
  const ask = { state: "waiting" as const, at: Date.now() };
  const way = { kind: "dial" as const, command: ["ssh", "debian"], key: key("A"), ask };
  there.ask({ id: "other", key: key("B") });
  there.ask({ id: links.self, key: key("A") });
  await requests.withdraw(links.add({ name: "debian", way }));
  expect(there.requests.list().map((r) => r.code)).toEqual([linkCode(key("B"))]);
});
