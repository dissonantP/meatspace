import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";
import { clientAddress, installCommand } from "./machines";

test("a shell reads the install command as it was meant", () => {
  const args = (folders: string[]) => {
    const command = installCommand("https://m.example.com", { folders, terminals: false });
    const [fetch, install] = command.split(" | sh -s -- ");
    expect(fetch).toBe("curl -fsSL https://m.example.com/machines/install.sh");
    const env = { HOME: "/home/me" };
    return execFileSync("sh", ["-c", `printf '%s\\n' ${install}`], { encoding: "utf8", env })
      .trimEnd()
      .split("\n");
  };
  expect(args(["~/Projects", "/srv/it's here", "~", "~/a b; $(x)"])).toEqual([
    "https://m.example.com",
    ...["--folder", "/home/me/Projects"],
    ...["--folder", "/srv/it's here"],
    ...["--folder", "/home/me"],
    ...["--folder", "/home/me/a b; $(x)"],
    "--no-terminals",
  ]);
});

test("an address can't add a command of its own", () => {
  const address = clientAddress("https://m.example.com;id") as string;
  expect(installCommand(address, { folders: [], terminals: true })).toBe(
    "curl -fsSL 'https://m.example.com;id/machines/install.sh' | sh -s -- 'https://m.example.com;id'",
  );
});

test("terminals that were off are turned on only when that's asked for", () => {
  const flags = (terminals: boolean, terminalsWereOff: boolean) =>
    installCommand("https://m", { folders: [], terminals, terminalsWereOff }).split("https://m").at(-1);
  expect([flags(true, false), flags(true, true), flags(false, true)]).toEqual(["", " --terminals", " --no-terminals"]);
});

test("a client connects over https, or to its own localhost", () => {
  expect(clientAddress(" https://m.example.com/admin/hosts ")).toBe("https://m.example.com");
  expect(clientAddress("m.example.com")).toBe("https://m.example.com");
  expect(clientAddress("m.example.com:8443")).toBe("https://m.example.com:8443");
  expect(clientAddress("http://localhost:8095")).toBe("http://localhost:8095");
  for (const bad of ["http://192.0.2.1:8095", "ftp://m.example.com", "https://", "a b", ""])
    expect(clientAddress(bad)).toBeUndefined();
});
