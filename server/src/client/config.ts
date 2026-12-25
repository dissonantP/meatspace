import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { LoosestMode } from "@meatspace/shared";
import { z } from "zod";
import { writeJsonFile } from "../json-file";

/**
 * What the machine's owner has set, and the server it's paired with. Nothing here is ever changed by the server. What a
 * newer client wrote is kept, though this one doesn't know it.
 */
export const ClientConfig = z.looseObject({
  /** The Meatspace server's address, as the user opens it. */
  server: z.url(),
  /** The server's public key, from when this machine was paired. */
  serverKey: z.string(),
  /** This machine's own private key, made anew for each pairing. */
  key: z.string(),
  /** This machine's name on the server. */
  name: z.string(),
  /** The folders spaces here may use, with everything in them. */
  folders: z.array(z.string().startsWith("/")).min(1),
  /** Whether the server may open terminals here, which can run anything. */
  terminals: z.boolean(),
  /** The loosest permission mode agents here may be put in. */
  loosestMode: LoosestMode.default("auto"),
  /** Whether the client gets a newer one from the server by itself. Off: that's letting the server supply what runs here. */
  autoUpdate: z.boolean().default(false),
});
export type ClientConfig = z.infer<typeof ClientConfig>;

/** The client's own folder: its config, with its key, for its owner's eyes only. */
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
  writeJsonFile(configFile(dir), ClientConfig.parse(config));
}

/** Forgets the server, and this machine's key with it. */
export const forgetServer = (dir: string) => rmSync(configFile(dir), { force: true });

/** `folders` as real paths, so what's allowed can't be moved by changing a link. */
export const realFolders = (folders: string[]) => [...new Set(folders.map((f) => realpathSync(resolve(f))))];
