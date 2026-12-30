import { expect, test } from "vitest";
import { FILE_PATH, filePathIn, imagePathIn } from "./imagePaths";

const folder = "/home/user/space";

test("a path is relative to the folder, whichever way it's written", () => {
  expect(imagePathIn(folder, ".attachments/Shot.png")).toBe(".attachments/Shot.png");
  expect(imagePathIn(folder, "./docs/a.JPG")).toBe("docs/a.JPG");
  expect(imagePathIn(folder, `${folder}/.attachments/Shot.png`)).toBe(".attachments/Shot.png");
});

test("a space's attached file, in its central attachments folder, is its name there", () => {
  const dir = "/home/max/config/data/attachments/abc";
  expect(imagePathIn(folder, `${dir}/Shot.png`, "abc")).toBe("~attachments/Shot.png");
  expect(imagePathIn(folder, `${dir}/Shot.png`, "other")).toBeUndefined();
  expect(imagePathIn(folder, "/root/.meatspace/attachments/abc/a b.png", "abc")).toBe("~attachments/a b.png");
});

test("anything else is refused: not an image, another site, outside the folder, or climbing out", () => {
  expect(imagePathIn(folder, "notes.md")).toBeUndefined();
  expect(imagePathIn(folder, "https://x.com/a.png")).toBeUndefined();
  expect(imagePathIn(folder, "//x.com/a.png")).toBeUndefined();
  expect(imagePathIn(folder, "/etc/a.png")).toBeUndefined();
  expect(imagePathIn(folder, `${folder}-other/a.png`)).toBeUndefined();
  expect(imagePathIn(folder, "../a.png")).toBeUndefined();
  expect(imagePathIn(undefined, "/a.png")).toBeUndefined();
});

test("paths are found in running text, with a line number, not inside addresses", () => {
  const found = (s: string) => s.match(FILE_PATH);
  expect(found("see .attachments/a-1.png and /x/y.webp.")).toEqual([".attachments/a-1.png", "/x/y.webp"]);
  expect(found("in server/src/x.ts:42 and ./a.md:3:7, v1.2")).toEqual(["server/src/x.ts:42", "./a.md:3:7"]);
  expect(found("at https://x.com/a.png")).toBeNull();
});

test("any file in the folder, without its line number", () => {
  expect(filePathIn(folder, "server/src/x.ts:42")).toBe("server/src/x.ts");
  expect(filePathIn(folder, `${folder}/docs/a.md:3:7`)).toBe("docs/a.md");
  expect(filePathIn(folder, "./a.md#L9")).toBe("a.md");
  expect(filePathIn(folder, "https://x.com/a.md")).toBeUndefined();
  expect(filePathIn(folder, "/etc/a.md")).toBeUndefined();
  expect(filePathIn(folder, "../a.md")).toBeUndefined();
});

test("a linked space's attached file is under the id the space has on its own Meatspace", () => {
  expect(imagePathIn(folder, "/x/attachments/abc/Shot.png", "laaaaaaaaaa~abc")).toBe("~attachments/Shot.png");
});
