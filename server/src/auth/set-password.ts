// `npm run set-password`: prompts for the password and stores its hash.
// When stdin isn't a terminal, the password is its first line.
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { PASSWORD_MIN_LENGTH, passwordLongEnough } from "@meatspace/shared";
import { loadConfig } from "../config";
import { Auth, authPath } from "./store";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function promptHidden(question: string): Promise<string> {
  // Readline echoes typed characters to its output, so give it one that discards them.
  const muted = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
  try {
    process.stdout.write(question);
    return await rl.question("");
  } finally {
    rl.close();
    process.stdout.write("\n");
  }
}

async function readPassword(): Promise<string> {
  if (!process.stdin.isTTY) return (await text(process.stdin)).split("\n")[0] ?? "";
  const password = await promptHidden("New password: ");
  if (password !== (await promptHidden("Repeat it: "))) fail("The passwords don't match.");
  return password;
}

const { configDir } = loadConfig();
const password = await readPassword();
if (!passwordLongEnough(password)) fail(`The password needs at least ${PASSWORD_MIN_LENGTH} characters.`);
await new Auth(configDir).setPassword(password);
console.log(`Saved to ${authPath(configDir)}`);
