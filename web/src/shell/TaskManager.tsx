import { formatBytes, type Program, type ProgramKind } from "@meatspace/shared";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import type { IconName } from "../ui/icons";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { type Column, Table } from "../ui/Table";
import { usePolled } from "../usePolled";
import { loadUrl, NO_LOAD, parseReading } from "./load";
import { percent } from "./numbers";

const KINDS: Record<ProgramKind, { label: string; icon?: IconName }> = {
  agent: { label: "Agent", icon: "role" },
  terminal: { label: "Terminal", icon: "term" },
  server: { label: "Server", icon: "server" },
  other: { label: "Program" },
};

const COLUMNS: Column<Program>[] = [
  // Only Meatspace's own programs get a mark.
  {
    key: "kind",
    kind: "slot",
    cell: (p) => {
      const { icon, label } = KINDS[p.kind];
      return icon && <Icon name={icon} label={label} />;
    },
  },
  { key: "name", kind: "main", header: "Program", cell: (p) => p.name },
  { key: "what", kind: "secondary", header: "Kind", cell: (p) => KINDS[p.kind].label },
  { key: "cpu", header: "CPU", kind: "num", cell: (p) => percent(p.cpu), sortValue: (p) => p.cpu },
  { key: "memory", header: "Memory", kind: "num", cell: (p) => formatBytes(p.memory), sortValue: (p) => p.memory },
];

/** Biggest first, so programs at the same CPU keep this order when sorted by it (the sort is stable). */
const byMemory = (programs: Program[]) => [...programs].sort((a, b) => b.memory - a.memory);

/** What runs on a machine and how much CPU and memory each program takes, refreshed live; busiest first, by CPU or memory. */
export function TaskManager({ host, named, onClose }: { host: string; named: boolean; onClose: () => void }) {
  const { value: load, error, refresh } = usePolled(loadUrl(host, { programs: true }), parseReading, 2_000);
  return (
    <Dialog title={named ? `Task manager: ${host}` : "Task manager"} onClose={onClose}>
      {error && !load ? (
        <ErrorState message={error} onRetry={refresh} />
      ) : !load ? (
        <LoadingState />
      ) : "unavailable" in load ? (
        // Trying again helps only where the machine may answer; the rest takes something done to it.
        load.unavailable === "no-client" || load.unavailable === "old-client" ? (
          <EmptyState label={NO_LOAD[load.unavailable]} />
        ) : (
          <ErrorState message={NO_LOAD[load.unavailable]} onRetry={refresh} />
        )
      ) : (
        <>
          <p className="ms-taskmanager-total">
            <span className="ms-taskmanager-part">
              CPU {percent(load.cpu)} of {load.cores} cores
            </span>{" "}
            ·{" "}
            <span className="ms-taskmanager-part">
              RAM {formatBytes(load.memory.used)} used of {formatBytes(load.memory.total)}
            </span>
          </p>
          <Table
            columns={COLUMNS}
            rows={byMemory(load.programs ?? [])}
            initialSort="cpu"
            rowKey={(p) => p.id}
            rowLabel={(p) => p.name}
          />
        </>
      )}
    </Dialog>
  );
}
