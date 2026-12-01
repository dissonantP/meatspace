import { execFileSync } from "node:child_process";

/** The `hc-hold-*` units' names and `--socket` paths, from `systemctl --user show` output. */
export function parseHolders(show: string): { unit: string; socket: string }[] {
  return show
    .split(/\n\s*\n/)
    .map((block) => ({
      unit: block.match(/^Id=(hc-hold-\S+)$/m)?.[1],
      socket: block.match(/argv\[\]=.*? hold --socket (\S+?) ;/m)?.[1],
    }))
    .filter((h): h is { unit: string; socket: string } => !!h.unit && !!h.socket);
}

/** The holder units of the herdr-core session `session` only (its sockets are `<session>.holder.<id>.sock`). */
export function holderUnitsOf(show: string, session: string): string[] {
  return parseHolders(show)
    .filter((h) => (h.socket.split("/").pop() ?? "").startsWith(`${session}.holder.`))
    .map((h) => h.unit);
}

/**
 * Stops the herdr-core a test or QA run started in `session` (its `hc-serve-*` unit and its
 * `hc-hold-*` units), also one left by an earlier run that was killed. Never takes `default`.
 */
export function stopCoreUnits(session: string, env: NodeJS.ProcessEnv): void {
  if (!session || session === "default") throw new Error("refusing to stop the default herdr-core");
  const run = (cmd: string, args: string[]) => {
    try {
      return execFileSync(cmd, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return "";
    }
  };
  run("hc", ["server", "stop"]);
  const units = holderUnitsOf(
    run("systemctl", ["--user", "show", "hc-hold-*", "-p", "Id", "-p", "ExecStart"]),
    session,
  );
  if (units.length > 0) run("systemctl", ["--user", "stop", ...units]);
}
