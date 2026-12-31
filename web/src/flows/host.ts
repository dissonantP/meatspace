import { type Flow, type Role, RoleList } from "@meatspace/shared";
import { api, errorText } from "../api";
import { getFlow, saveFlow } from "./api";
import { spread } from "./layout";

/** A message to or from the editor: the protocol CC Workflow Studio's UI speaks with VS Code. */
export type EditorMessage = { type: string; requestId?: string; payload?: unknown };

/** What the host calls on the App's API; tests give their own. */
export type HostApi = {
  getFlow: (id: string) => Promise<Flow>;
  saveFlow: (id: string, version: string, definition: unknown) => Promise<Flow>;
  listRoles: () => Promise<Role[]>;
};

export const appApi: HostApi = {
  getFlow,
  saveFlow,
  listRoles: async () =>
    RoleList.parse(await (await api("/api/roles")).json()).flatMap((r) => ("error" in r ? [] : [r])),
};

const INITIAL_STATE = {
  isFirstTimeUser: false,
  unreadReleaseCount: 0,
  showWhatsNewBadge: false,
  extensionVersion: "meatspace",
  recentWorkflows: [],
};

/** A role as the editor's picker takes an existing agent; `role:<id>` is what a step keeps of it. */
const asCommand = ({ id, description, model, prompt }: Role) => {
  // Without a model the editor would label the step Sonnet; the role's own applies either way.
  const alias = model && ["sonnet", "opus", "haiku"].includes(model) ? model : "inherit";
  const front = [description && `description: ${description.replace(/\s+/g, " ")}`, `model: ${alias}`];
  return {
    name: id,
    description,
    scope: "user",
    commandPath: `role:${id}`,
    promptContent: `---\n${front.filter(Boolean).join("\n")}\n---\n${prompt}`,
  };
};

/**
 * The editor's host for one workflow, in place of VS Code: given each message the editor sends,
 * answers with the replies to send back. Saves go over the version last read or written here.
 */
export function editorHost(id: string, app: HostApi = appApi) {
  let flow: Flow | undefined;
  /** What the editor was given to draw, which may differ from the file in where steps are. */
  let layout: ReturnType<typeof spread> | undefined;

  /** Answers a "describe a new agent" (or edit) step: the step holds it, so no agent file is written. */
  const createAgent = async (payload: { commandFilePath?: string; agentDefinition?: string }) => {
    const roleId = payload.commandFilePath?.match(/^role:(.+)$/)?.[1];
    if (roleId) {
      const role = (await app.listRoles()).find((r) => r.id === roleId);
      if (role && payload.agentDefinition?.trim() !== role.prompt.trim())
        throw new Error(`${roleId} is one of your roles: change its instructions in Admin › Roles`);
    }
    return { filePath: "" };
  };

  const answer = async ({ type, payload }: EditorMessage): Promise<[string, unknown] | undefined> => {
    switch (type) {
      case "WEBVIEW_READY":
        return ["INITIAL_STATE", INITIAL_STATE];
      case "EDITOR_MOUNTED":
        flow = await app.getFlow(id);
        layout = spread(flow.definition);
        return ["LOAD_WORKFLOW", { workflow: layout.shown }];
      case "SAVE_WORKFLOW": {
        if (!flow || !layout) throw new Error("the workflow hasn't loaded");
        const { workflow } = payload as { workflow: unknown };
        flow = await app.saveFlow(id, flow.version, layout.restore(workflow));
        return ["SAVE_SUCCESS", { filePath: flow.definition.name, timestamp: new Date().toISOString() }];
      }
      case "BROWSE_COMMANDS":
        return ["COMMAND_LIST_LOADED", { commands: (await app.listRoles()).map(asCommand) }];
      case "CREATE_SUB_AGENT":
        return ["SUB_AGENT_CREATION_SUCCESS", await createAgent(payload as Parameters<typeof createAgent>[0])];
      default:
        return undefined;
    }
  };

  return async (message: EditorMessage): Promise<EditorMessage[]> => {
    const { requestId } = message;
    const error = (text: string) => [{ type: "ERROR", requestId, payload: { code: "FAILED", message: text } }];
    try {
      const reply = await answer(message);
      if (reply) return [{ type: reply[0], requestId, payload: reply[1] }];
      // Something only VS Code does; said so to whoever waits for an answer.
      return requestId ? error("Not available in Meatspace") : [];
    } catch (e) {
      return error(errorText(e));
    }
  };
}
