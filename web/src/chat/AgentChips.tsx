import type { AgentSession } from "@meatspace/shared";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { Menu } from "../ui/Menu";

/** Why a message of another Meatspace has the agent in its asking mode, over the mode's chip. */
export function HeldMode({ session }: { session?: AgentSession }) {
  const { modes, askFrom } = session ?? {};
  const mode = modes?.availableModes.find((m) => m.id === modes.currentModeId);
  if (!askFrom || mode?.id !== "default") return null;
  return (
    <p className="ms-held-mode">
      {mode.name} until you write: message from {askFrom}
    </p>
  );
}

/**
 * Chips on the composer for the running agent's permission mode, model and thinking level, each a menu of what the
 * agent offers; picking one switches the session. Nothing shows for what isn't known (before the
 * agent has loaded). `onError` gets why a switch failed.
 */
export function AgentChips({
  spaceId,
  session,
  disabled,
  compact,
  onError,
}: {
  spaceId: string;
  session?: AgentSession;
  disabled: boolean;
  /** Just their icons (on a phone). */
  compact?: boolean;
  onError: (message: string) => void;
}) {
  const { modes, model, effort } = session ?? {};
  const agent = spaceAgentApi(spaceId);
  const failed = (e: unknown) => onError(errorText(e));
  const mode = modes?.availableModes.find((m) => m.id === modes.currentModeId);
  const current = model?.options.find((o) => o.value === model.current);
  const level = effort?.options.find((o) => o.value === effort.current);
  return (
    <>
      {modes && (
        <Menu
          label="Permission mode"
          icon="shield"
          chip={mode?.name ?? modes.currentModeId}
          disabled={disabled}
          compact={compact}
          items={modes.availableModes.map((m) => ({
            label: m.name,
            checked: m.id === modes.currentModeId,
            onSelect: () => void agent.setMode(m.id).catch(failed),
          }))}
        />
      )}
      {model && (
        <Menu
          label="Model"
          icon="cpu"
          chip={current?.name ?? model.current}
          disabled={disabled}
          compact={compact}
          items={model.options.map((o) => ({
            label: o.name,
            checked: o.value === model.current,
            onSelect: () => void agent.setModel(o.value).catch(failed),
          }))}
        />
      )}
      {effort && (
        <Menu
          label="Thinking level"
          icon="think"
          chip={level?.name ?? effort.current}
          disabled={disabled}
          compact={compact}
          items={effort.options.map((o) => ({
            label: o.name,
            checked: o.value === effort.current,
            onSelect: () => void agent.setEffort(o.value).catch(failed),
          }))}
        />
      )}
    </>
  );
}
