// A stand-in for `claude -p`, for tests and QA: reads the prompt on stdin and writes a summary of
// it on stdout. It appends one line per run to $FAKE_SUMMARIZER_LOG, if set, so callers can count
// runs. A prompt containing FAIL_SUMMARY makes it exit with an error; SLOW_SUMMARY makes it wait
// a second first. The `--model <model>` it's given goes into its reply.
import { appendFileSync } from "node:fs";
import { text } from "node:stream/consumers";

const prompt = await text(process.stdin);
const model = process.argv[process.argv.indexOf("--model") + 1];
const kind = prompt.startsWith("You brief") ? "briefing" : prompt.startsWith("You combine") ? "branch" : "session";
if (process.env.FAKE_SUMMARIZER_LOG) appendFileSync(process.env.FAKE_SUMMARIZER_LOG, `${kind}\n`);
if (prompt.includes("FAIL_SUMMARY")) {
  console.error("fake summarizer: told to fail");
  process.exit(3);
}
if (prompt.includes("SLOW_SUMMARY")) await new Promise((r) => setTimeout(r, 1000));
// The last lines of the prompt, which are its data, so a test can see what it was given.
console.log(`fake ${kind} summary (${model}) of: ${prompt.split("\n").slice(-12).join(" | ")}`);
