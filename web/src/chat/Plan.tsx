import type { acp } from "@meatspace/shared";
import { Icon } from "../ui/Icon";
import type { IconName } from "../ui/icons";
import { Row } from "../ui/Row";
import "./plan.css";

const STATUS: Record<acp.PlanEntryStatus, { icon: IconName; word: string }> = {
  pending: { icon: "pending", word: "to do" },
  in_progress: { icon: "doing", word: "in progress" },
  completed: { icon: "done", word: "done" },
};

/** The agent's plan (its to-do list): a row per entry, marked with its status. */
export function Plan({ plan }: { plan: acp.Plan }) {
  return (
    <ul className="ms-plan" aria-label="Plan">
      {plan.entries.map((entry, i) => (
        // The plan is replaced as a whole, so the position is a stable key.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above.
        <li key={i} data-status={entry.status}>
          <Row icons={<Icon name={STATUS[entry.status].icon} label={STATUS[entry.status].word} />}>{entry.content}</Row>
        </li>
      ))}
    </ul>
  );
}
