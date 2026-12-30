import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, test } from "vitest";
import { tmp } from "../chain/testing/server";
import { Links } from "./links";
import { Peers } from "./peers";

test("a link that couldn't be asked about isn't dialled, until it's set up by hand", async () => {
  const links = new Links(tmp());
  const dialled = join(tmp(), "dialled");
  const way = { kind: "dial" as const, command: ["sh", "-c", `touch ${dialled}`], key: "ssh-ed25519 A" };
  const link = links.add({ name: "debian", way: { ...way, ask: { state: "failed", at: Date.now() } } });
  const folder = tmp();
  const peers = new Peers({ links, folder: () => folder, serve: () => () => new Response(), up: () => undefined });
  peers.start(join(folder, "peer.sock"));
  try {
    await sleep(500);
    expect(existsSync(dialled)).toBe(false);
    link.way = way;
    links.touch(link.id);
    await expect.poll(() => existsSync(dialled)).toBe(true);
  } finally {
    peers.close();
  }
});

test("a link that has connected is dialled, whatever asking it once said", async () => {
  const links = new Links(tmp());
  const dialled = join(tmp(), "dialled");
  const ask = { state: "failed" as const, at: Date.now() };
  const way = { kind: "dial" as const, command: ["sh", "-c", `touch ${dialled}`], key: "ssh-ed25519 A", ask };
  links.add({ name: "debian", way, peer: "other" });
  const folder = tmp();
  const peers = new Peers({ links, folder: () => folder, serve: () => () => new Response(), up: () => undefined });
  peers.start(join(folder, "peer.sock"));
  try {
    await expect.poll(() => existsSync(dialled)).toBe(true);
  } finally {
    peers.close();
  }
});
