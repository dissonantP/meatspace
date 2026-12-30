import type { PromptId, SpaceDefaults, SummarizerSettings } from "@meatspace/shared";
import { useState } from "react";
import { cliName } from "../agentClis";
import { MODELS, optionsWith } from "../roles";
import { HearField } from "../spaces/HearField";
import { type HearDraft, hearingOf, toHearDraft } from "../spaces/hearing";
import { useAutosavedFile } from "../ui/autosave";
import { Select, TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { InfoCard } from "../ui/InfoCard";
import { Row } from "../ui/Row";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { usePolled } from "../usePolled";
import { BackgroundMachinePanel } from "./BackgroundMachine";
import { Panel } from "./Panel";
import { PromptDialog } from "./PromptDialog";
import { RewriteDialog } from "./RewriteDialog";
import {
  BACKGROUND_URL,
  CONCURRENT_INFO,
  getSummarizer,
  PROMPT_INFO,
  PROMPTS_URL,
  parseBackground,
  parsePrompts,
  putSummarizer,
  REWRITE_INFO,
} from "./reporting";
import { getDefaults, saveDefaults } from "./spaceDefaults";

/**
 * Admin › Reporting: Hear about subspaces for new spaces; the summarizer's model, timeout and
 * concurrency; the three prompts, each opening its dialog; and Rewrite summaries.
 */
export function ReportingSection() {
  const [rewriting, setRewriting] = useState(false);
  return (
    <>
      <DefaultsPanel />
      <BackgroundPanel />
      <SummarizerPanel />
      <PromptsPanel />
      <Panel>
        <Row
          icons={<Icon name="reset" />}
          onOpen={() => setRewriting(true)}
          actions={<InfoCard label="Rewrite summaries">{REWRITE_INFO}</InfoCard>}
        >
          Rewrite summaries
        </Row>
      </Panel>
      {rewriting && <RewriteDialog onClose={() => setRewriting(false)} />}
    </>
  );
}

/** Hear about subspaces, as new spaces get it; the rest of the defaults is Agent CLIs'. */
function DefaultsPanel() {
  const defaults = useAutosavedFile({
    load: getDefaults,
    save: (d: HearDraft) =>
      saveDefaults((now) => ({ ...now, hearAboutSubspaces: hearingOf(d) ?? now.hearAboutSubspaces })),
    toDraft: (f: SpaceDefaults) => toHearDraft(f.hearAboutSubspaces),
    valid: (d) => !!hearingOf(d),
  });
  return (
    <Panel title="Defaults for new spaces" aside={<SaveStatus state={defaults.state} />}>
      {defaults.loadError ? (
        <ErrorState message={defaults.loadError} onRetry={defaults.reload} />
      ) : !defaults.draft ? (
        <LoadingState />
      ) : (
        <HearField draft={defaults.draft} onChange={defaults.setDraft} />
      )}
    </Panel>
  );
}

/** How often it's looked at again: the machine may connect, or be logged in. */
const POLL_MS = 15_000;

function BackgroundPanel() {
  const { value, error, refresh } = usePolled(BACKGROUND_URL, parseBackground, POLL_MS);
  if (error) return <ErrorState message={error} onRetry={() => void refresh()} />;
  return value ? <BackgroundMachinePanel value={value} onChanged={refresh} /> : null;
}

/** The summarizer's settings as the form holds them: the numbers as typed. */
type SummarizerDraft = {
  cli: "claude" | "codex";
  /** Whether it was picked here: what's shown may be the fallback, which saving mustn't make the choice. */
  picked: boolean;
  model: string;
  codexModel: string;
  timeout: string;
  concurrency: string;
};
const positive = (typed: string, integer = false) => {
  const n = Number(typed);
  return typed.trim() !== "" && n > 0 && (!integer || Number.isInteger(n)) ? n : undefined;
};
const fromSummarizerDraft = (d: SummarizerDraft): SummarizerSettings | undefined => {
  const timeoutSeconds = positive(d.timeout);
  const concurrency = positive(d.concurrency, true);
  const { cli, picked, model, codexModel } = d;
  return timeoutSeconds && concurrency && codexModel.trim()
    ? { ...(picked && { cli }), model, codexModel: codexModel.trim(), timeoutSeconds, concurrency }
    : undefined;
};

/** The summarizer's model and models to pick from: Claude's, without "Default", which isn't one for a headless run. */
const { "": _, ...SUMMARIZER_MODELS } = MODELS;

function SummarizerPanel() {
  const summarizer = useAutosavedFile({
    load: getSummarizer,
    save: (d: SummarizerDraft) => putSummarizer(fromSummarizerDraft(d) as SummarizerSettings),
    toDraft: (s: SummarizerSettings): SummarizerDraft => ({
      cli: s.cli ?? "claude",
      picked: false,
      model: s.model,
      codexModel: s.codexModel ?? "",
      timeout: String(s.timeoutSeconds),
      concurrency: String(s.concurrency),
    }),
    valid: (d) => !!fromSummarizerDraft(d),
  });
  const { draft, setDraft } = summarizer;
  const set = (change: Partial<SummarizerDraft>) => draft && setDraft({ ...draft, ...change });
  return (
    <Panel
      title="Summarizer"
      aside={<SaveStatus state={summarizer.state} />}
      about="The agent that writes summaries and briefings in the background."
    >
      {summarizer.loadError ? (
        <ErrorState message={summarizer.loadError} onRetry={summarizer.reload} />
      ) : !draft ? (
        <LoadingState />
      ) : (
        <div className="ms-defaults">
          <Select
            label="Agent"
            options={(["claude", "codex"] as const).map((id) => ({ value: id, label: cliName(id) }))}
            value={draft.cli}
            onChange={(cli) => set({ cli: cli === "codex" ? "codex" : "claude", picked: true })}
          />
          {draft.cli === "codex" ? (
            <TextField
              label="Model"
              value={draft.codexModel}
              error={draft.codexModel.trim() ? undefined : "Enter a model name."}
              onChange={(e) => set({ codexModel: e.currentTarget.value })}
            />
          ) : (
            <Select
              label="Model"
              options={optionsWith(SUMMARIZER_MODELS, draft.model)}
              value={draft.model}
              onChange={(model) => set({ model })}
            />
          )}
          <div className="ms-field-pair">
            <TextField
              label="Timeout in seconds"
              type="number"
              min={1}
              value={draft.timeout}
              error={positive(draft.timeout) ? undefined : "Enter a number above 0."}
              onChange={(e) => set({ timeout: e.currentTarget.value })}
            />
            <TextField
              label="Concurrent runs"
              aside={<InfoCard label="Concurrent runs">{CONCURRENT_INFO}</InfoCard>}
              type="number"
              min={1}
              step={1}
              value={draft.concurrency}
              error={positive(draft.concurrency, true) ? undefined : "Enter a whole number above 0."}
              onChange={(e) => set({ concurrency: e.currentTarget.value })}
            />
          </div>
        </div>
      )}
    </Panel>
  );
}

/** The prompts, each a row with its info card and "edited" when it isn't the default; a row opens its dialog. */
function PromptsPanel() {
  const { list: prompts, error, refresh } = useList(PROMPTS_URL, parsePrompts);
  const [open, setOpen] = useState<PromptId>();
  return (
    <>
      <Panel title="Prompts" about="The instructions behind summaries, briefings and reports. Open one to change it.">
        {error ? (
          <ErrorState message={error} onRetry={refresh} />
        ) : !prompts ? (
          <LoadingState />
        ) : (
          prompts.map((p) => (
            <Row
              key={p.id}
              icons={<Icon name="page" />}
              onOpen={() => setOpen(p.id)}
              actions={
                <>
                  <InfoCard label={PROMPT_INFO[p.id].name}>{PROMPT_INFO[p.id].info}</InfoCard>
                  {p.edited && <span className="ms-row-detail">edited</span>}
                </>
              }
            >
              {PROMPT_INFO[p.id].name}
            </Row>
          ))
        )}
      </Panel>
      {open && (
        <PromptDialog
          id={open}
          onClose={() => {
            setOpen(undefined);
            void refresh();
          }}
        />
      )}
    </>
  );
}
