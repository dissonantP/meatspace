import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hookFolders, itemOf, NEED_KINDS, type Need, type Overview as OverviewInfo } from "@meatspace/shared";
import { z } from "zod";
import { writeJsonFile } from "../json-file";
import type { Facts } from "./facts";
import { machineNeeds } from "./machine-needs";
import { otherNeeds } from "./other-needs";
import { working } from "./working";

const Stored = z.object({ dismissed: z.array(z.string()).default([]) });

/** What keeping a machine's own version writes to (see Sharing.keepOwn). */
type Keep = (id: string, machine: string, keep: boolean) => void;

/**
 * The one list of what needs the user, made from what the server knows when it's asked, and what they chose to leave as
 * it is, in `<config>/overview.json`.
 */
export class Overview {
  private readonly file: string;

  constructor(
    configDir: string,
    private readonly facts: () => Promise<Facts>,
    private readonly keep: Keep = () => {},
  ) {
    this.file = join(configDir, "overview.json");
  }

  async list(): Promise<OverviewInfo> {
    const facts = await this.facts();
    const needs = needsOf(facts);
    const dismissed = new Set(this.dismissed());
    return {
      needs: needs.map((n) => (dismissed.has(n.id) ? { ...n, dismissed: true } : n)),
      working: working(facts, needs),
    };
  }

  /**
   * Leaves the need as it is from now on: a machine's own files are no longer sent over; anything else isn't brought up
   * again. False if there's no such need to leave.
   */
  async dismiss(id: string): Promise<boolean> {
    const facts = await this.facts();
    const need = needsOf(facts).find((n) => n.id === id);
    if (!need?.actions.some((a) => a.do === "dismiss")) return false;
    const own = need.actions.find((a) => a.do === "use-shared");
    const machine = facts.machines.find((m) => m.info.name === need.machine);
    if (own && machine) {
      const kept = machine.info.shared?.kept?.map((k) => k.path).filter((p) => machine.sent.has(p)) ?? [];
      const hooks = hookFolders(machine.sent);
      for (const item of new Set(kept.map((path) => itemOf(path, hooks).id))) this.keep(item, machine.info.name, true);
      return true;
    }
    writeJsonFile(this.file, { dismissed: [...new Set([...this.dismissed(), id])] });
    return true;
  }

  private dismissed(): string[] {
    return Stored.parse(existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {}).dismissed;
  }
}

const needsOf = (facts: Facts): Need[] =>
  [machineNeeds, ...otherNeeds]
    .flatMap((of) => of(facts))
    .sort((a, b) => NEED_KINDS.indexOf(a.kind) - NEED_KINDS.indexOf(b.kind));
