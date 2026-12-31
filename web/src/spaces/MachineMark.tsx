import { Glyph } from "../ui/Icon";
import { machineOf } from "./machine";
import type { Space } from "./spaces";
import "./machine.css";

/**
 * In a sidebar row, for a space on another machine than Meatspace's: the machine's short code, in or beside the state
 * slot and out of the row's flow, so nothing moves for it. Its name in full is the tooltip and what a screen reader says.
 */
export function MachineMark({ space }: { space: Pick<Space, "host" | "machineCode"> }) {
  if (!space.machineCode) return null;
  const label = `On ${machineOf(space)}`;
  return (
    <span className="ms-machine" role="img" title={label} aria-label={label}>
      {space.machineCode}
    </span>
  );
}

/** The machine a space runs on, named after its title in a header, unless the title says it (a machine's own space). */
export function MachineChip({ space }: { space: Pick<Space, "host"> & { name?: string } }) {
  const name = machineOf(space);
  if (space.name === name) return null;
  return (
    <span className="ms-machine-chip" title={`On ${name}`}>
      <Glyph name="server" />
      <span className="ms-machine-name">{name}</span>
    </span>
  );
}
