import { isReady, type SpaceDefaults } from "@meatspace/shared";
import { useRef } from "react";
import { cliName, useAgentClis } from "../agentClis";
import { MODELS, onSwitch, optionsWith, startModes } from "../roles";
import { HearField } from "../spaces/HearField";
import { type HearDraft, hearingOf, toHearDraft } from "../spaces/hearing";
import { useAutosavedFile } from "../ui/autosave";
import { Select } from "../ui/Field";
import { RowMark } from "../ui/RowMark";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { AgentCliList } from "./AgentCliList";
import { ClaudeAccounts } from "./ClaudeAccounts";
import { Panel } from "./Panel";
import { RepliesPanel } from "./RepliesPanel";
import { getDefaults, saveDefaults } from "./spaceDefaults";
import { UsageLimitPanel } from "./UsageLimitPanel";

/** The defaults as the form holds them: the model is "" for the agent CLI's own. */
type Draft = Pick<SpaceDefaults, "agentCli" | "permissionMode"> & { model: string } & HearDraft;
const toDraft = ({ agentCli, permissionMode, model, hearAboutSubspaces }: SpaceDefaults): Draft => ({
  agentCli,
  permissionMode,
  model: model ?? "",
  ...toHearDraft(hearAboutSubspaces),
});
const hearingKey = (d: HearDraft) => JSON.stringify(hearingOf(d));

/** Saves the form, leaving "Hear about subspaces" as it is now unless it was changed here. */
function useDefaultsForm() {
  const heard = useRef<string>(undefined);
  return useAutosavedFile({
    load: async () => {
      const defaults = await getDefaults();
      heard.current = hearingKey(toDraft(defaults));
      return defaults;
    },
    save: async (d: Draft) => {
      const changed = hearingKey(d) !== heard.current;
      const saved = await saveDefaults(({ model: _, ...now }) => ({
        ...now,
        agentCli: d.agentCli,
        permissionMode: d.permissionMode,
        ...(changed && { hearAboutSubspaces: hearingOf(d) ?? now.hearAboutSubspaces }),
        ...(d.model && { model: d.model }),
      }));
      heard.current = hearingKey(d);
      return saved;
    },
    toDraft,
    valid: (d) => !!hearingOf(d),
  });
}

/**
 * Admin › Accounts & defaults: the Claude accounts; each agent CLI on this machine with its status, the default
 * starred, and Check again; what a new space starts with; the usage limit and the reply format.
 */
export function AgentClisSection() {
  const clis = useAgentClis();
  const defaults = useDefaultsForm();
  const { draft } = defaults;
  // Only a CLI that's ready can be picked; the default stays listed.
  const ready = (clis.list ?? []).filter(isReady).map((c) => c.id);
  const cliOptions = (current: string) =>
    [...new Set<string>([...ready, current])].map((id) => ({ value: id, label: cliName(id) }));
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    draft &&
    defaults.setDraft({
      ...draft,
      [key]: value,
      ...(key === "agentCli" && onSwitch(String(value), draft.permissionMode)),
    });

  return (
    <>
      <ClaudeAccounts />
      <Panel title="Agent CLIs">
        <AgentCliList
          clis={clis}
          mark={(cli) => <RowMark on={draft?.agentCli === cli.id} glyph="star" label="Default for new spaces" />}
        />
      </Panel>
      <Panel title="Defaults for new spaces" aside={<SaveStatus state={defaults.state} />}>
        {defaults.loadError ? (
          <ErrorState message={defaults.loadError} onRetry={defaults.reload} />
        ) : !draft ? (
          <LoadingState />
        ) : (
          <div className="ms-defaults">
            <Select
              label="Agent CLI"
              options={cliOptions(draft.agentCli)}
              value={draft.agentCli}
              onChange={(v) => set("agentCli", v)}
            />
            <div className="ms-field-pair">
              <Select
                label="Permission mode"
                hint="How much an agent may do without asking you."
                options={optionsWith(startModes(draft.agentCli), draft.permissionMode)}
                value={draft.permissionMode}
                onChange={(v) => set("permissionMode", v)}
              />
              {/* The named models are Claude's; Codex's are picked in the space's chat. */}
              {draft.agentCli !== "codex" && (
                <Select
                  label="Model"
                  options={optionsWith(MODELS, draft.model)}
                  value={draft.model}
                  onChange={(v) => set("model", v)}
                />
              )}
            </div>
            <HearField draft={draft} onChange={(hear) => defaults.setDraft({ ...draft, ...hear })} />
          </div>
        )}
      </Panel>
      <UsageLimitPanel />
      <RepliesPanel />
    </>
  );
}
