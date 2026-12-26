import { expect, test } from "vitest";
import { addressOf, ClientConfig } from "./config";

test("Sites are served at one address of the machine, never all of them", () => {
  const parse = (sitesListen?: string) =>
    ClientConfig.safeParse({ folders: ["/"], terminals: false, ...(sitesListen !== undefined && { sitesListen }) });
  expect(parse().data?.sitesListen).toBe("127.0.0.1:8466");
  for (const at of ["127.0.0.1:80", "172.17.0.1:8466", "[::1]:8466"]) expect(parse(at).success, at).toBe(true);
  for (const at of [
    ...["", "8466", ":8466", "127.0.0.1", "localhost:8466", "example.com:80", "127.0.0.1:0", "127.0.0.1:70000"],
    ...["0.0.0.0:8466", "0:8466", "0x0:8466", "[::]:8466", "[0:0:0:0:0:0:0:0]:8466", "[::ffff:0.0.0.0]:8466"],
    ...["127.0.0.1:8466/x", "a@127.0.0.1:8466", "*:8466"],
  ])
    expect(parse(at).success, at).toBe(false);
  expect(addressOf("[::1]:80")).toEqual({ host: "::1", port: 80 });
});
