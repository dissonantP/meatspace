import { HOME_SPACE_ID, Pins, Space } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers } from "../chain/testing/server";

afterEach(stopServers);

test("pins are kept in order: added once, moved, removed, and dropped with their space", async () => {
  const s = makeServer();
  const make = async (name: string) =>
    Space.parse(await (await s.call("/spaces", { method: "POST", body: { name, parentId: HOME_SPACE_ID } })).json()).id;
  const [a, b] = [await make("A"), await make("B")];
  const url = "/settings/pins";
  const pins = async (path = url, init?: Parameters<typeof s.call>[1]) =>
    Pins.parse(await (await s.call(path, init)).json()).pins;
  const chat = { space: a, tab: "chat" };
  const files = { space: a, tab: "files" };
  const site = { space: b, tab: "site" };

  expect(await pins()).toEqual([]);
  for (const { space, tab } of [chat, files, site, chat]) await pins(`${url}/${space}/${tab}`, { method: "PUT" });
  expect(await pins()).toEqual([chat, files, site]);
  expect(await pins(`${url}/move`, { method: "POST", body: { pin: site, over: chat } })).toEqual([site, chat, files]);
  expect(await pins(`${url}/${a}/files`, { method: "DELETE" })).toEqual([site, chat]);
  expect((await s.call(`${url}/nothing/chat`, { method: "PUT" })).status).toBe(404);
  expect((await s.call(`${url}/${a}/nothing`, { method: "PUT" })).status).toBe(404);
  expect((await s.call(`/spaces/${b}`, { method: "DELETE" })).status).toBeLessThan(300);
  expect(await pins()).toEqual([chat]);
});
