import { expect, test } from "vitest";
import { newHostDraft, withPrefix } from "./hosts";

const draft = { ...newHostDraft, roots: "/srv" };

test("a new host's command is the bare adapter", () => {
  expect(newHostDraft.command).toBe("claude-agent-acp");
});

test("the command follows the prefix until it's edited", () => {
  const typed = withPrefix(withPrefix(draft, "ssh"), "ssh -T pi2 ");
  expect(typed.command).toBe("ssh -T pi2 claude-agent-acp");
  expect(withPrefix(typed, "").command).toBe("claude-agent-acp");
  const edited = { ...typed, command: "sprite exec -s box /opt/acp" };
  expect(withPrefix(edited, "sprite exec -s box").command).toBe("sprite exec -s box /opt/acp");
});
