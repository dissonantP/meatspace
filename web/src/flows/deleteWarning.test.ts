import type { TaskView } from "@meatspace/shared";
import { expect, test } from "vitest";
import { deleteWarning } from "./deleteWarning";

const task = (name: string, workflow: string, spaceId: string, enabled = true) =>
  ({ name, spaceId, enabled, action: { kind: "workflow", workflow } }) as TaskView;
const spaces = new Map([["a", "Kitchen"]]);
const warning = (tasks: TaskView[]) => deleteWarning("soup", tasks, (id) => spaces.get(id));

test("an unscheduled workflow just goes from every space", () => {
  expect(warning([task("other", "stew", "a")])).toBe("Deletes it from every space.");
});

test("the schedules that run it are named with their spaces", () => {
  expect(warning([task("nightly", "soup", "a"), task("weekly", "soup", "gone", false)])).toBe(
    "Deletes it from every space. The schedules “nightly” in Kitchen, “weekly” in a deleted space (off) will fail until you delete them or pick another workflow.",
  );
});
