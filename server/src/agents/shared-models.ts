import type { SessionModel } from "@meatspace/shared";
import type { SessionRecord } from "./registry";

type Offered = NonNullable<SessionRecord["offered"]>;

/** A model named by its full id, which is only listed for the sessions that run it. */
const isPinned = (value: string) => value.startsWith("claude-");

/**
 * `record`'s models and thinking levels brought up to date from `fresh`, what the host's agent has
 * just offered another session, keeping what `record` has selected. Undefined if it has none to update.
 */
export function withFreshModels(record: SessionRecord, fresh: Offered): Offered | undefined {
  const { offered } = record;
  if (!offered?.model || !fresh.model) return undefined;
  const selected = [offered.model.current, record.model];
  const shared = fresh.model.options.filter((o) => !isPinned(o.value));
  // Aliases it had stay too: a session resumed on a pinned model can list its family only by that id.
  const own = offered.model.options.filter(
    (o) => (!isPinned(o.value) || selected.includes(o.value)) && !shared.some((s) => s.value === o.value),
  );
  const model = { current: offered.model.current, options: [...shared, ...own] };
  // Thinking levels depend on the model, so only a session on the same one takes them.
  const sameModel = (record.model ?? offered.model.current) === fresh.model.current;
  return { ...offered, model, effort: sameModel ? freshEffort(offered.effort, fresh.effort) : offered.effort };
}

/** The levels of `fresh`, staying on the one `old` was on if it's still offered. */
function freshEffort(old: SessionModel | undefined, fresh: SessionModel | undefined): SessionModel | undefined {
  if (!fresh || !old) return fresh;
  const offers = (value: string) => fresh.options.some((o) => o.value === value);
  const fallback = offers("default") ? "default" : fresh.current;
  return { options: fresh.options, current: offers(old.current) ? old.current : fallback };
}
