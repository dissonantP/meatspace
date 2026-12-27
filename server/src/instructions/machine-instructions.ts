import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { HostId, type InstructionFile, MACHINE_HEADING, MACHINE_RULE } from "@meatspace/shared";
import { isMeatspaceHost } from "../agents/off-machine";
import { excludeFromGit } from "./git-exclude";
import { read, save } from "./store";

const HEADING = `${MACHINE_HEADING}\n\n`;
const withoutHeading = (file: InstructionFile) => ({
  ...file,
  body: file.body.startsWith(HEADING) ? file.body.slice(HEADING.length) : file.body,
});

/**
 * Each machine's own instructions, on top of the shared ones. Another machine's are kept in
 * `<config>/machine-instructions/` and sent to it alone; this machine's are the file in its Claude folder itself.
 */
export class MachineInstructions {
  private readonly others: string;

  constructor(
    private readonly claudeDir: string,
    configDir: string,
  ) {
    this.others = join(configDir, "machine-instructions");
  }

  get(name: string): InstructionFile {
    const [root, path] = this.file(name);
    return withoutHeading(read(root, path, { mayBeAbsent: true }));
  }

  save(name: string, version: string, body: string): InstructionFile {
    const [root, path] = this.file(name);
    mkdirSync(dirname(join(root, path)), { recursive: true });
    if (isMeatspaceHost(name)) excludeFromGit(root, path);
    // Another machine's client puts the heading there itself.
    const headed = isMeatspaceHost(name) && body.trim() ? `${HEADING}${body}` : body;
    return withoutHeading(save(root, path, version, headed));
  }

  private file(name: string): [root: string, path: string] {
    return isMeatspaceHost(name) ? [this.claudeDir, MACHINE_RULE] : [this.others, `${HostId.parse(name)}.md`];
  }
}
