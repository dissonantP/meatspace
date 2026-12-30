import type {
  AttachRequest,
  MoveQueuedRequest,
  PermissionAnswer,
  PromptRequest,
  QuestionAnswer,
  RunCommandRequest,
  SetEffortRequest,
  SetModelRequest,
  SetModeRequest,
} from "@meatspace/shared";
import { api, patchJson, postJson, putJson } from "./api";
import { linkedParts } from "./linked/address";
import { sendLinked } from "./linked/linked";

/** The actions on one agent session, under /api/agents/sessions/:id. */
export function sessionApi(id: string) {
  const base = `/api/agents/sessions/${encodeURIComponent(id)}`;
  return {
    prompt: (text: string, queue = false) =>
      postJson(`${base}/prompt`, { text, ...(queue ? { queue } : {}) } satisfies PromptRequest),
    cancel: () => postJson(`${base}/cancel`, {}),
    wake: () => postJson(`${base}/wake`, {}),
    sleep: () => postJson(`${base}/sleep`, {}),
    /** Stops it and forgets it. */
    end: () => api(base, { method: "DELETE" }),
    inbox: () => api(`${base}/inbox`),
    answerPermission: (requestId: string, optionId: string) =>
      postJson(`${base}/permissions/${encodeURIComponent(requestId)}`, { optionId } satisfies PermissionAnswer),
    answerQuestion: (requestId: string, answer: QuestionAnswer) =>
      postJson(`${base}/questions/${encodeURIComponent(requestId)}`, answer),
    runCommand: (name: string, args: string) =>
      postJson(`${base}/commands/${encodeURIComponent(name)}`, { args } satisfies RunCommandRequest),
    setMode: (modeId: string) => putJson(`${base}/mode`, { modeId } satisfies SetModeRequest),
    setModel: (value: string) => putJson(`${base}/model`, { value } satisfies SetModelRequest),
    setEffort: (value: string) => putJson(`${base}/effort`, { value } satisfies SetEffortRequest),
  };
}

/** The actions on a space's agent, under /api/spaces/:id/agent. */
export function spaceAgentApi(spaceId: string) {
  const base = `/api/spaces/${encodeURIComponent(spaceId)}/agent`;
  const linked = linkedParts(spaceId);
  return {
    /** Starts the agent if the space has none; waits in its inbox while it works. `skipBriefing`: see PromptRequest. */
    prompt: (text: string, { skipBriefing = false, fast = false, conversation = false } = {}) =>
      // Over a link it's sent as any message there is: kept while it can't be reached, and marked as from here.
      linked
        ? sendLinked(linked.link, linked.space, text)
        : postJson(`${base}/prompt`, {
            text,
            ...(skipBriefing && { skipBriefing }),
            ...(fast && { fast }),
            ...(conversation && { conversation }),
          } satisfies PromptRequest),
    cancel: () => api(`${base}/cancel`, { method: "POST" }),
    /** A fresh agent takes over from the space's, with nothing of its conversation. */
    newConversation: () => postJson(`${base}/new-conversation`, {}),
    setMode: (modeId: string) => putJson(`${base}/mode`, { modeId } satisfies SetModeRequest),
    setModel: (value: string) => putJson(`${base}/model`, { value } satisfies SetModelRequest),
    setEffort: (value: string) => putJson(`${base}/effort`, { value } satisfies SetEffortRequest),
    /** Saves a file attached to a message in the space's folder; see Attachment. */
    attach: (req: AttachRequest) => postJson(`/api/spaces/${encodeURIComponent(spaceId)}/attachments`, req),
    /** Loads the agent again from its transcript (crashed, asleep or idle), with the config as it is now; resolves once it's back. */
    restart: () => api(`${base}/restart`, { method: "POST" }),
    answerPermission: (requestId: string, optionId: string) =>
      postJson(`${base}/permissions/${encodeURIComponent(requestId)}`, { optionId } satisfies PermissionAnswer),
    answerQuestion: (requestId: string, answer: QuestionAnswer) =>
      postJson(`${base}/questions/${encodeURIComponent(requestId)}`, answer),
    /** Replaces the text of a message still waiting for the agent. */
    editQueued: (entry: string, text: string) =>
      patchJson(`${base}/queue/${encodeURIComponent(entry)}`, { text } satisfies PromptRequest),
    /** Delivers a message still waiting for the agent into the turn it's running now (steering). */
    sendNow: (entry: string) => api(`${base}/queue/${encodeURIComponent(entry)}/send-now`, { method: "POST" }),
    /** Moves a message still waiting for the agent one place earlier or later in the queue. */
    moveQueued: (entry: string, direction: MoveQueuedRequest["direction"]) =>
      postJson(`${base}/queue/${encodeURIComponent(entry)}/move`, { direction } satisfies MoveQueuedRequest),
    /** Takes a message still waiting for the agent back out. */
    cancelQueued: (entry: string) => api(`${base}/queue/${encodeURIComponent(entry)}`, { method: "DELETE" }),
  };
}
