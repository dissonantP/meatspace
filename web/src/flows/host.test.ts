import type { Flow, Role } from "@meatspace/shared";
import { expect, test } from "vitest";
import { editorHost, type HostApi } from "./host";

const flow = (version: string): Flow => ({
  id: "f",
  version,
  definition: { id: "f", name: "dinner", version: "1.0.0", nodes: [], connections: [] },
});
const cook: Role = { id: "cook", version: "v", name: "Cook", description: "Cooks", model: "opus", prompt: "You cook." };

function make(overrides: Partial<HostApi> = {}) {
  const saves: string[] = [];
  const host = editorHost("f", {
    getFlow: async () => flow("v1"),
    saveFlow: async (_id, version) => {
      saves.push(version);
      return flow(`v${saves.length + 1}`);
    },
    listRoles: async () => [cook],
    ...overrides,
  });
  return { host, saves };
}

test("ready gets the initial state, and the mounted editor the workflow", async () => {
  const { host } = make();
  expect((await host({ type: "WEBVIEW_READY" }))[0]?.type).toBe("INITIAL_STATE");
  expect(await host({ type: "EDITOR_MOUNTED" })).toEqual([
    { type: "LOAD_WORKFLOW", payload: { workflow: flow("v1").definition } },
  ]);
});

test("each save goes over the version the one before made", async () => {
  const { host, saves } = make();
  await host({ type: "EDITOR_MOUNTED" });
  const save = { type: "SAVE_WORKFLOW", requestId: "r", payload: { workflow: {} } };
  expect((await host(save))[0]).toMatchObject({ type: "SAVE_SUCCESS", requestId: "r" });
  await host(save);
  expect(saves).toEqual(["v1", "v2"]);
});

test("a failed save is an error the editor shows", async () => {
  const { host } = make({
    saveFlow: async () => {
      throw new Error("the workflow has changed since it was loaded");
    },
  });
  await host({ type: "EDITOR_MOUNTED" });
  expect(await host({ type: "SAVE_WORKFLOW", requestId: "r", payload: {} })).toEqual([
    {
      type: "ERROR",
      requestId: "r",
      payload: { code: "FAILED", message: "the workflow has changed since it was loaded" },
    },
  ]);
});

test("roles are offered as existing agents, and nothing writes an agent file", async () => {
  const { host } = make();
  const [list] = await host({ type: "BROWSE_COMMANDS", requestId: "r" });
  expect(list?.payload).toEqual({
    commands: [
      {
        name: "cook",
        description: "Cooks",
        scope: "user",
        commandPath: "role:cook",
        promptContent: "---\ndescription: Cooks\nmodel: opus\n---\nYou cook.",
      },
    ],
  });
  const create = (payload: object) => host({ type: "CREATE_SUB_AGENT", requestId: "r", payload });
  expect((await create({ agentDefinition: "Anything" }))[0]?.payload).toEqual({ filePath: "" });
  expect((await create({ commandFilePath: "role:cook", agentDefinition: "You cook." }))[0]?.type).toBe(
    "SUB_AGENT_CREATION_SUCCESS",
  );
  expect((await create({ commandFilePath: "role:cook", agentDefinition: "Changed" }))[0]?.type).toBe("ERROR");
});

test("what only VS Code does is refused to whoever waits, and ignored otherwise", async () => {
  const { host } = make();
  expect((await host({ type: "RUN_AS_SLASH_COMMAND", requestId: "r" }))[0]?.type).toBe("ERROR");
  expect(await host({ type: "STATE_UPDATE" })).toEqual([]);
});
