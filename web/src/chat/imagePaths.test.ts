import { expect, test } from "vitest";
import { IMAGE_PATH, imagePathIn } from "./imagePaths";

const folder = "/home/user/space";

test("a path is relative to the folder, whichever way it's written", () => {
  expect(imagePathIn(folder, ".attachments/Shot.png")).toBe(".attachments/Shot.png");
  expect(imagePathIn(folder, "./docs/a.JPG")).toBe("docs/a.JPG");
  expect(imagePathIn(folder, `${folder}/.attachments/Shot.png`)).toBe(".attachments/Shot.png");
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

test("image paths are found in running text, not inside addresses", () => {
  const found = (s: string) => s.match(IMAGE_PATH);
  expect(found("see .attachments/a-1.png and /x/y.webp.")).toEqual([".attachments/a-1.png", "/x/y.webp"]);
  expect(found("at https://x.com/a.png")).toBeNull();
});
