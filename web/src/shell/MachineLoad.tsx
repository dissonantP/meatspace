import { formatBytes } from "@meatspace/shared";
import { useState } from "react";
import { parseHosts } from "../admin/hosts";
import { meatspaceHost } from "../meatspaceHost";
import { Menu } from "../ui/Menu";
import { usePolled } from "../usePolled";
import { loadUrl, NO_LOAD, parseReading } from "./load";
import { percent } from "./numbers";

/** Which machine the task manager is for; `named` when there are several, so it says which. */
export type Managed = { host: string; named: boolean };

/** The machine picked, kept per browser. */
const KEY = "meatspace.loadMachine";

/** The machine whose load shows: the one picked, while there's still such a machine. */
function usePickedMachine() {
  const { value: hosts } = usePolled("/api/hosts", parseHosts, 60_000);
  const [picked, setPicked] = useState(() => localStorage.getItem(KEY) ?? meatspaceHost());
  const names = hosts?.map((h) => h.name);
  const pick = (name: string) => {
    localStorage.setItem(KEY, name);
    setPicked(name);
  };
  // Before the machines are known, the one picked is taken on trust.
  return { names: names ?? [], host: !names || names.includes(picked) ? picked : meatspaceHost(), pick };
}

/**
 * The bar's CPU and memory, which open the task manager, of the machine picked in the drop-down beside them; without
 * other machines there's no drop-down.
 */
export function MachineLoad({ onOpen }: { onOpen: (machine: Managed) => void }) {
  const { names, host, pick } = usePickedMachine();
  const several = names.length > 1;
  return (
    <div className="ms-statusbar-machine">
      {several && (
        <Menu
          label="Machine"
          icon="server"
          chip={host}
          items={names.map((name) => ({ label: name, checked: name === host, onSelect: () => pick(name) }))}
        />
      )}
      {/* Made anew for each machine, so one's numbers never show under another's name. */}
      <Load key={host} host={host} onOpen={() => onOpen({ host, named: several })} />
    </div>
  );
}

function Load({ host, onOpen }: { host: string; onOpen: () => void }) {
  const { value: load, error } = usePolled(loadUrl(host), parseReading, 5_000);
  // Old numbers would pass for now's if the server stopped answering about a machine.
  if (!load && !error) return null;
  const numbers = !error && load && !("unavailable" in load) ? load : undefined;
  return (
    <button
      type="button"
      className="ms-statusbar-load"
      title="Open the task manager"
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      {numbers ? (
        <>
          <span>CPU {percent(numbers.cpu)}</span>
          <span aria-hidden>·</span>
          <span>
            RAM {formatBytes(numbers.memory.used)}
            <span className="ms-statusbar-used"> used</span>
            <span className="ms-statusbar-total"> of {formatBytes(numbers.memory.total)}</span>
          </span>
        </>
      ) : (
        <span>{load && "unavailable" in load ? NO_LOAD[load.unavailable] : NO_LOAD.failed}</span>
      )}
    </button>
  );
}
