import {
  BackgroundMachine,
  type PromptId,
  ReportingPrompt,
  ReportingPromptList,
  RewriteEstimate,
  RewriteStatus,
  SummarizerSettings,
} from "@meatspace/shared";
import { api, postJson, putJson } from "../api";

/** Admin › Reporting's calls (see the server's chain/reporting-routes.ts). */

const BASE = "/api/reporting";

export const getSummarizer = async () => SummarizerSettings.parse(await (await api(`${BASE}/summarizer`)).json());
export const putSummarizer = async (s: SummarizerSettings) =>
  SummarizerSettings.parse(await (await putJson(`${BASE}/summarizer`, s)).json());

export const BACKGROUND_URL = `${BASE}/machine`;
export const parseBackground = (body: unknown) => BackgroundMachine.parse(body);
export const putBackgroundMachine = async (host: string) =>
  parseBackground(await (await putJson(BACKGROUND_URL, { host })).json());

export const parsePrompts = (body: unknown) => ReportingPromptList.parse(body);
export const PROMPTS_URL = `${BASE}/prompts`;
export const getPrompt = async (id: PromptId) => {
  const prompt = parsePrompts(await (await api(PROMPTS_URL)).json()).find((p) => p.id === id);
  if (!prompt) throw new Error(`no ${id} prompt`);
  return prompt;
};
export const putPrompt = async (id: PromptId, text: string) =>
  ReportingPrompt.parse(await (await putJson(`${PROMPTS_URL}/${id}`, { text })).json());

export const getEstimate = async () => RewriteEstimate.parse(await (await api(`${BASE}/rewrite/estimate`)).json());
export const getRewrite = async () => RewriteStatus.parse(await (await api(`${BASE}/rewrite`)).json());
export const startRewrite = async () => RewriteStatus.parse(await (await postJson(`${BASE}/rewrite`, {})).json());

/** Each prompt's name, and what its info card says about the concept. */
export const PROMPT_INFO: Record<PromptId, { name: string; info: string }> = {
  summary: {
    name: "Space summary",
    info: "A space summary is a running account of all the work in a space and its subspaces. Each agent's log is summarized as it grows, and a space's summary combines its own agent's with its subspaces'. Agents read them to find out what other spaces have done. This prompt says what the summarizer writes.",
  },
  briefing: {
    name: "Briefing",
    info: "A briefing says what changed in a space and its subspaces since someone last heard. A space's agent gets one as Hear about subspaces says, and a space's Summary tab shows you one since you last looked. This prompt says how the summarizer writes it.",
  },
  report: {
    name: "Report tool description",
    info: "Agents have a report tool for telling the agent of the space above theirs what they did. This is the tool's description, so it decides when and what they report. Agents started after a change get it.",
  },
};

export const CONCURRENT_INFO =
  "Each summary and briefing is a headless Claude run on your subscription. Past this many at once, the rest wait their turn, so a message waiting on its briefing starts later.";

export const REWRITE_INFO =
  "A prompt change applies the next time each summary is updated. Rewrite summaries writes every space summary again now, from each agent's whole log, with the current prompt.";
