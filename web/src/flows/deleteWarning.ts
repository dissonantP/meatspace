import type { TaskView } from "@meatspace/shared";

/** What deleting a workflow does: it goes from every space, and the schedules that run it then fail. */
export function deleteWarning(flow: string, tasks: TaskView[], spaceName: (id: string) => string | undefined) {
  const scheduled = tasks.filter((t) => t.action.kind === "workflow" && t.action.workflow === flow);
  const everywhere = "Deletes it from every space.";
  if (!scheduled.length) return everywhere;
  const names = scheduled
    .map((t) => `“${t.name}” in ${spaceName(t.spaceId) ?? "a deleted space"}${t.enabled ? "" : " (off)"}`)
    .join(", ");
  const [schedules, them] = scheduled.length === 1 ? ["schedule", "it"] : ["schedules", "them"];
  return `${everywhere} The ${schedules} ${names} will fail until you delete ${them} or pick another workflow.`;
}
