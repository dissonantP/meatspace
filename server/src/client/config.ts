import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { LoosestMode } from "@meatspace/shared";
import { z } from "zod";
import { writeJsonFile } from "../json-file";

/** `at` (127.0.0.1:8466, [::1]:8466) as what a server listens on. */
export function addressOf(at: string): { host: string; port: number } {
  // The port of its own, as a URL leaves out the usual one; and the address as it's really meant (0 is 0.0.0.0).
  const [, port] = /:(\d{1,5})$/.exec(at) ?? [];
  return { host: new URL(`http://${at}`).hostname.replace(/^\[|\]$/g, ""), port: Number(port) };
}

/** Never all of the machine's addresses: anything that reaches this one can talk to the client. */
function isOneAddress(at: string): boolean {
  if (/[^\da-fx.:[\]]/i.test(at) || !URL.canParse(`http://${at}`)) return false;
  const { host, port } = addressOf(at);
  return isIP(host) !== 0 && port > 0 && port < 65536 && !["0.0.0.0", "::", "::ffff:0:0"].includes(host);
}

/**
 * What the machine's owner has set. Nothing here is ever changed by Meatspace. What a newer client wrote is kept, though
 * this one doesn't know it.
 */
export const ClientConfig = z.looseObject({
  /** The folders spaces here may use, with everything in them. */
  folders: z.array(z.string().startsWith("/")).min(1),
  /** Whether Meatspace may open terminals here, which can run anything. */
  terminals: z.boolean(),
  /** The loosest permission mode agents here may be put in. */
  loosestMode: LoosestMode.default("auto"),
  /** Whether Meatspace keeps the instructions, skills, roles and output styles in the Claude folder here in step with its own. */
  sharedInstructions: z.boolean().default(false),
  /** Whether it may keep hooks and workflows there too, which run code: only with the above. */
  sharedCode: z.boolean().default(false),
  /** Whether Meatspace may set which Claude account this machine is on: a login of its own, or one it's lent. */
  claudeAccounts: z.boolean().default(false),
  /** The config folder of a Meatspace on this machine, where it isn't in the usual place (see local-meatspace.ts). */
  meatspace: z.string().startsWith("/").optional(),
  /** Whether the Meatspace this client works for may link to that one: see its spaces and message their agents. */
  meatspaceLink: z.boolean().default(true),
  /** The address and port here at which Sites are served, for this machine's own web server to pass on. */
  sitesListen: z
    .string()
    .default("127.0.0.1:8466")
    .refine(isOneAddress, "not an IP address of this machine and a port"),
});
export type ClientConfig = z.infer<typeof ClientConfig>;

/** The client's own folder, for its owner's eyes only. */
export const clientDir = (env: NodeJS.ProcessEnv = process.env) =>
  resolve(env.MEATSPACE_CLIENT_DIR ?? join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "meatspace-client"));

export const configFile = (dir: string) => join(dir, "config.json");

export function loadClientConfig(dir: string): ClientConfig | undefined {
  const file = configFile(dir);
  if (!existsSync(file)) return undefined;
  try {
    return ClientConfig.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (e) {
    throw new Error(`${file} can't be used: ${e instanceof z.ZodError ? z.prettifyError(e) : (e as Error).message}`);
  }
}

export function saveClientConfig(dir: string, config: z.input<typeof ClientConfig>) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const checked = ClientConfig.safeParse(config);
  if (!checked.success) throw new Error(z.prettifyError(checked.error));
  writeJsonFile(configFile(dir), checked.data);
}

/** `folders` as real paths, so what's allowed can't be moved by changing a link. */
export const realFolders = (folders: string[]) => [...new Set(folders.map((f) => realpathSync(resolve(f))))];

/** Which Meatspace this machine belongs to: the first that connected (see ../machines/hello.ts). */
export const ownerFile = (dir: string) => join(dir, "owner.json");

/** Whom the agents that run here were started for (see held-agents.ts); without it they're nobody's, and end before anyone attaches. */
export const agentsForFile = (dir: string) => join(dir, "agents-for.json");

/** `left` is the one it belonged to before `forget`, which isn't let in again until then. */
const Owner = z.union([z.object({ id: z.string() }), z.object({ left: z.string(), until: z.string() })]);
type Owner = z.infer<typeof Owner>;

/** That one tries again within seconds, sooner than the user can add the machine to another. */
const LEFT_MS = 10 * 60_000;

/** Undefined if none has connected yet. A file that can't be read isn't none: that would let anyone in. */
function readOwner(dir: string): Owner | undefined {
  const file = ownerFile(dir);
  if (!existsSync(file)) return undefined;
  try {
    return Owner.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    throw new Error(`${file} can't be used: run meatspace-client forget`);
  }
}

/** Its id; undefined if there's none. */
export function ownerOf(dir: string): string | undefined {
  const owner = readOwner(dir);
  return owner && "id" in owner ? owner.id : undefined;
}

/** Whether the machine is, or can become, that Meatspace's. */
export function mayHave(dir: string, id: string): boolean {
  const owner = readOwner(dir);
  if (!owner) return true;
  return "id" in owner ? owner.id === id : owner.left !== id || Date.now() > Date.parse(owner.until);
}

const write = (dir: string, owner: Owner) => writeJsonFile(ownerFile(dir), owner);

export const keepOwner = (dir: string, id: string) => write(dir, { id });

/** Lets the next Meatspace that connects have this machine: another one, or after a while the same. */
export function forget(dir: string) {
  rmSync(agentsForFile(dir), { force: true });
  let left: string | undefined;
  try {
    left = ownerOf(dir);
  } catch {
    // Whose it was can't be told.
  }
  if (left === undefined) return rmSync(ownerFile(dir), { force: true });
  write(dir, { left, until: new Date(Date.now() + LEFT_MS).toISOString() });
}
