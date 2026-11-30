import type { PermissionItem } from "@meatspace/shared";
import { expect, test } from "vitest";
import { agoOf, contextOf } from "./PermissionCard";

const permission = (toolCall: object) =>
  ({ kind: "permission", requestId: "r", options: [], toolCall }) as PermissionItem;

test("the context is the call's description, and a reason if the request carries one", () => {
  expect(contextOf(permission({ toolCallId: "t", rawInput: { command: "ls", description: " List files " } }))).toEqual({
    description: "List files",
    reason: undefined,
  });
  expect(contextOf(permission({ toolCallId: "t", _meta: { reason: "writes outside the folder" } })).reason).toBe(
    "writes outside the folder",
  );
  expect(contextOf(permission({ toolCallId: "t", rawInput: { description: 3 } }))).toEqual({
    description: undefined,
    reason: undefined,
  });
});

test("how long ago a request was made", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const ago = (ms: number) => agoOf(new Date(now - ms).toISOString(), now);
  expect(ago(20_000)).toBe("just now");
  expect(ago(5 * 60_000)).toBe("5 min ago");
  expect(ago(3 * 3_600_000)).toBe("3 h ago");
  expect(ago(3 * 86_400_000)).toBe("3 d ago");
});
