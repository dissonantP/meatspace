import { ShortcutsEditor } from "../shortcuts/ShortcutsEditor";
import { Panel } from "./Panel";

/** Admin › Keyboard shortcuts: the same editor as the overlay. */
export function ShortcutsSection() {
  return (
    <Panel title="Shortcuts" wide>
      <ShortcutsEditor />
    </Panel>
  );
}
