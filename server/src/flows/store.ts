import { mkdirSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { type Flow, FlowDefinition, FlowId, type FlowSummary } from "@meatspace/shared";
import { writeJsonFile } from "../json-file";
import { slug } from "../slug";
import { versionOf } from "../version";

export class FlowNotFoundError extends Error {}
/** Another flow has that name. */
export class FlowExistsError extends Error {}
/** An agent last changed it, so it can't run on another machine until the user saves it. */
export class FlowUnreviewedError extends Error {}
/** The version sent isn't the file's current one: someone else changed it since it was loaded. */
export class StaleFlowError extends Error {}

/**
 * The user's flows, one JSON file each in `<data>/flows`. A flow's id is its file's name and never
 * changes; its name is what people call it, and no two share one. Files that don't parse are left
 * out. One an agent saved is marked `byAgent` until the user saves it (see `runnableWorkflow`). Each check-then-write is synchronous, so two requests can't interleave inside one.
 */
export class FlowStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, "flows");
  }

  list(): FlowSummary[] {
    return this.ids()
      .flatMap((id) => this.read(id) ?? [])
      .map(({ id, version, definition: { name, description } }) => ({
        id,
        version,
        name,
        ...(description ? { description } : {}),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id: string): Flow {
    const flow = this.read(id);
    if (!flow) throw new FlowNotFoundError(`no workflow ${id}`);
    return flow;
  }

  /** The flow with that name or, failing that, that id: a renamed flow's id is its old name. */
  find(idOrName: string): Flow {
    const named = this.list().find((f) => f.name === idOrName);
    return this.get(named?.id ?? idOrName);
  }

  /** A new flow: just Start joined to End, or a copy of `from`. */
  create(name: string, from?: string, { byAgent = false } = {}): Flow {
    this.checkName(name);
    const definition = from ? this.get(from).definition : empty();
    const taken = new Set(this.ids());
    const base = slug(name, "workflow");
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    return this.write(id, {
      ...marked(definition, byAgent || !!definition.byAgent),
      name,
      createdAt: new Date().toISOString(),
    });
  }

  /** Saves the definition as the user's, or as an agent's; what it says about that itself doesn't count. */
  update(id: string, version: string, definition: FlowDefinition, { byAgent = false } = {}): Flow {
    this.current(id, version);
    this.checkName(definition.name, id);
    return this.write(id, marked(definition, byAgent));
  }

  rename(id: string, version: string, name: string, { byAgent = false } = {}): Flow {
    const { definition } = this.get(id);
    // A new name alone doesn't make an agent's workflow the user's.
    return this.update(id, version, { ...definition, name }, { byAgent: byAgent || !!definition.byAgent });
  }

  delete(id: string, version: string) {
    this.current(id, version);
    unlinkSync(this.file(id));
  }

  private write(id: string, definition: FlowDefinition): Flow {
    writeJsonFile(this.file(id), { ...definition, id, updatedAt: new Date().toISOString() });
    return this.get(id);
  }

  private current(id: string, version: string) {
    if (this.get(id).version !== version) throw new StaleFlowError("the workflow has changed since it was loaded");
  }

  private checkName(name: string, own?: string) {
    if (this.list().some((f) => f.name === name && f.id !== own))
      throw new FlowExistsError(`there's already a workflow named ${name}`);
  }

  private ids(): string[] {
    try {
      return readdirSync(this.dir)
        .filter((n) => n.endsWith(".json"))
        .map((n) => n.slice(0, -5))
        .filter((id) => FlowId.safeParse(id).success);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }

  private read(id: string): Flow | undefined {
    if (!FlowId.safeParse(id).success) return undefined;
    try {
      const text = readFileSync(this.file(id), "utf8");
      return { id, version: versionOf(text), definition: FlowDefinition.parse(JSON.parse(text)) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error(`workflow ${id} can't be read:`, e);
      return undefined;
    }
  }

  private file(id: string) {
    return join(this.dir, `${id}.json`);
  }
}

const marked = ({ byAgent: _, ...definition }: FlowDefinition, byAgent: boolean) =>
  ({ ...definition, ...(byAgent && { byAgent }) }) as FlowDefinition;

/** The editor's smallest flow. */
const empty = (): FlowDefinition => ({
  id: "",
  name: "workflow",
  version: "1.0.0",
  schemaVersion: "1.0.0",
  nodes: [
    { id: "start", type: "start", name: "start", position: { x: 0, y: 0 }, data: { label: "Start" } },
    { id: "end", type: "end", name: "end", position: { x: 400, y: 0 }, data: { label: "End" } },
  ],
  connections: [{ id: "start-end", from: "start", to: "end", fromPort: "output", toPort: "input" }],
});
