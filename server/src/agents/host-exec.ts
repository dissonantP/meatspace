import { spawn } from "node:child_process";
import { HostError } from "./host-error";

export { HostError };

/**
 * How to run a command on a host: the words put before it, e.g. `ssh -T <host>` or
 * `sprite exec -s <sprite>`; none for this machine. The command's stdio must be the host's own.
 */
export type CommandPrefix = readonly string[];

/**
 * Runs `script` with the `sh` of the host `prefix` reaches, on its stdin, so no shell on the way
 * parses it (ssh joins its arguments into one command line), and returns how it exited. Fails
 * (HostError) only if the prefix's command can't be started, or is ended for taking longer than `ms`.
 */
export async function runOnHost(
  prefix: CommandPrefix,
  script: string,
  ms?: number,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const { stdout, ...rest } = await runOnHostBytes(prefix, script, ms);
  return { ...rest, stdout: stdout.toString() };
}

/** runOnHost, with what the script printed as bytes (a file's, say). */
export function runOnHostBytes(
  prefix: CommandPrefix,
  script: string,
  ms?: number,
): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
  const [bin, ...args] = [...prefix, "sh"];
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], timeout: ms });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", (e) => reject(new HostError(`can't run ${bin}: ${e.message}`)));
    child.on("close", (code) => {
      if (child.killed) return reject(new HostError(`${script} took too long`));
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() });
    });
    // A command that exits without reading its stdin closes the pipe; how it exited is what counts.
    child.stdin.on("error", () => undefined);
    child.stdin.end(script);
  });
}

/**
 * Runs `script` as runOnHost does and returns its trimmed output. If it exits non-zero it fails with its stderr as a
 * plain Error: the host ran it, so it isn't the host's failure (HostError).
 */
export async function sh(prefix: CommandPrefix, script: string): Promise<string> {
  const { code, stdout, stderr } = await runOnHost(prefix, script);
  if (code !== 0) throw new Error(stderr.trim() || `${prefix[0] ?? "sh"} exited with ${code}`);
  return stdout.trim();
}

/** `s` as one single-quoted word for sh. */
export const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
