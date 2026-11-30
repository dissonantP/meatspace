import { expect, test } from "vitest";
import { attachmentsOf, withAttachments } from "./attachments";

test("attachments are links on the last lines; a link inside the text stays text", () => {
  const sent = withAttachments("Look at [this](<x>) one\n", ["/s/.attachments/shot.png", "/s/.attachments/a b.pdf"]);
  expect(sent).toBe(
    "Look at [this](<x>) one\n\n[shot.png](</s/.attachments/shot.png>)\n[a b.pdf](</s/.attachments/a b.pdf>)",
  );
  expect(attachmentsOf(sent)).toEqual({
    text: "Look at [this](<x>) one",
    files: [
      { name: "shot.png", path: "/s/.attachments/shot.png" },
      { name: "a b.pdf", path: "/s/.attachments/a b.pdf" },
    ],
  });
  expect(attachmentsOf(withAttachments("", ["/f.txt"]))).toEqual({
    text: "",
    files: [{ name: "f.txt", path: "/f.txt" }],
  });
  expect(attachmentsOf("plain")).toEqual({ text: "plain", files: [] });
});
