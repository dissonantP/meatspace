import { expect, test } from "vitest";
import { clientSettings, newHostDraft, toHostDraft, withPrefix } from "./hosts";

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

test("a host with the client keeps the address of its Sites when its connection changes", () => {
  const info = { name: "box", roots: [], connected: true, client: true, prefix: ["ssh", "box"] };
  const at = toHostDraft({ ...info, sitesAddress: "https://sites.example.com" });
  expect(clientSettings(withPrefix(at, "ssh box2"))).toEqual({
    client: true,
    prefix: ["ssh", "box2"],
    sitesAddress: "https://sites.example.com",
  });
  expect(clientSettings({ ...at, sitesAddress: " " })).toEqual({ client: true, prefix: ["ssh", "box"] });
  for (const bad of ["sites.example.com", "http://sites.example.com", "https://sites.example.com/x", "https://a@b.c"])
    expect(clientSettings({ ...at, sitesAddress: bad }), bad).toBeUndefined();
});
