import { isReady, type SpaceDefaults } from "@meatspace/shared";
import { cliName, useAgentClis } from "../agentClis";
import { MODELS, onSwitch, optionsWith, startModes } from "../roles";
import { useAutosavedFile } from "../ui/autosave";
import { Select } from "../ui/Field";
import { RowMark } from "../ui/RowMark";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { AgentCliList } from "./AgentCliList";
import { ClaudeAccounts } from "./ClaudeAccounts";
import { Panel } from "./Panel";
import { getDefaults, saveDefaults } from "./spaceDefaults";

/** The defaults as the form holds them: the model is "" for the agent CLI's own. */
type Draft = Pick<SpaceDefaults, "agentCli" | "permissionMode"> & { model: string };
const toDraft = ({ agentCli, permissionMode, model }: SpaceDefaults): Draft => ({
  agentCli,
  permissionMode,
  model: model ?? "",
});
/** This panel's fields from the form, over the defaults as they are now (Admin › Reporting has the rest). */
const fromDraft =
  ({ agentCli, permissionMode, model }: Draft) =>
  ({ model: _, ...now }: SpaceDefaults): SpaceDefaults => ({
    ...now,
    agentCli,
    permissionMode,
    ...(model && { model }),
  });

/**
 * Admin › Agent CLIs: each agent CLI on this machine with its status, the default starred, and
 * Check again; the Claude accounts; then the agent CLI, permission mode and model new spaces start with.
 */
export function AgentClisSection() {
  const clis = useAgentClis();
  const defaults = useAutosavedFile({
    load: getDefaults,
    save: (d: Draft) => saveDefaults(fromDraft(d)),
    toDraft,
  });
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
      <Panel title="Installed">
        <AgentCliList
          clis={clis}
          mark={(cli) => <RowMark on={draft?.agentCli === cli.id} glyph="star" label="Default for new spaces" />}
        />
      </Panel>
      <ClaudeAccounts />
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
          </div>
        )}
      </Panel>
    </>
  );
}
