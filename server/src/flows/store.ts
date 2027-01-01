import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  type ChangeFlowRequest,
  type ChangeFlowStepRequest,
  type Flow,
  FlowDefinition,
  FlowId,
  type FlowSummary,
} from "@meatspace/shared";
import { hostIn } from "../agents/off-machine";
import { writeJsonFile } from "../json-file";
import { slug } from "../slug";
import { versionOf } from "../version";
import { FlowUses } from "./uses";

export class FlowNotFoundError extends Error {}
/** Another flow has that name. */
export class FlowExistsError extends Error {}
/** An agent last changed it, so it can't run on another machine until the user saves it. */
export class FlowUnreviewedError extends Error {}
/** The version sent isn't the file's current one: someone else changed it since it was loaded. */
export class StaleFlowError extends Error {}

/** Who's saving: the user unless `byAgent`; `fromHost` for an agent on a machine without full access. */
export type Writer = { byAgent?: boolean; fromHost?: string | undefined };

/**
 * The user's flows, one JSON file each in `<data>/flows`. A flow's id is its file's name and never
 * changes; its name is what people call it, and no two share one. Files that don't parse are left
 * out. One an agent saved is marked `byAgent` until the user saves it (see `SessionFlows`). Each check-then-write is synchronous, so two requests can't interleave inside one.
 */
export class FlowStore {
  private readonly dir: string;
  /** Which spaces have used which. */
  readonly uses: FlowUses;
  /**
   * What a session on a machine without full access followed. Its prompts are partly its own words, so these give it
   * nothing: they keep the workflow from being changed by others (agent-api/own-space.ts) and list it in its space.
   */
  readonly follows: FlowUses;

  constructor(dataDir: string) {
    this.uses = new FlowUses(dataDir);
    this.follows = new FlowUses(dataDir, "flow-follows.json");
    this.dir = join(dataDir, "flows");
  }

  list(): FlowSummary[] {
    return this.ids()
      .flatMap((id) => this.read(id) ?? [])
      .map(({ id, version, definition: { name, description, autoStart, fromHost } }) => ({
        id,
        ...(fromHost ? { fromHost: hostIn(fromHost) } : {}),
        version,
        name,
        ...(description ? { description } : {}),
        ...(autoStart === false ? { autoStart } : {}),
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

  /** Whether a file has the id, readable or not. */
  taken(id: string): boolean {
    return existsSync(this.file(id));
  }

  /** A flow as it comes, marks and all, under an id no file has: a handed space's. */
  add(id: string, definition: FlowDefinition) {
    if (this.taken(id)) return;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.write(id, definition);
  }

  /** A new flow: just Start joined to End, or a copy of `from`. */
  create(name: string, from?: string, { byAgent = false, fromHost }: Writer = {}, named: string[] = []): Flow {
    this.checkName(name);
    const definition = from ? this.get(from).definition : empty();
    // A schedule of a deleted one would count as a use of the new one.
    const taken = new Set([...this.ids(), ...named]);
    const base = slug(name, "workflow");
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    return this.write(id, {
      // A copy of another's stays theirs.
      ...marked(definition, {
        byAgent: byAgent || !!definition.byAgent,
        fromHost: fromHost ?? definition.fromHost,
      }),
      name,
      createdAt: new Date().toISOString(),
    });
  }

  /**
   * Saves the definition as the user's, or as an agent's; what it says about that itself doesn't count.
   * A description or `autoStart` it leaves out stays: the editor's saves have neither.
   */
  update(id: string, version: string, definition: FlowDefinition, writer: Writer = {}): Flow {
    const old = this.current(id, version).definition;
    const { description, autoStart } = old;
    this.checkName(definition.name, id);
    // Only the user's save takes off where it's from.
    const fromHost = writer.byAgent ? (writer.fromHost ?? old.fromHost) : undefined;
    return this.write(id, marked({ description, autoStart, ...definition }, { byAgent: writer.byAgent, fromHost }));
  }

  change(id: string, version: string, changes: ChangeFlowRequest, writer: Writer = {}): Flow {
    const { definition } = this.get(id);
    // Changing these alone doesn't make an agent's workflow the user's.
    return this.update(id, version, { ...definition, ...changes }, kept(definition, writer));
  }

  /** Changes one step's fields, checked as a whole definition is. */
  changeStep(
    id: string,
    version: string,
    step: string,
    { name, data = {} }: ChangeFlowStepRequest,
    writer: Writer = {},
  ): Flow {
    const { definition } = this.current(id, version);
    if (!definition.nodes.some((n) => n.id === step)) throw new FlowNotFoundError(`no step ${step} in workflow ${id}`);
    const nodes = definition.nodes.map((n) => {
      if (n.id !== step) return n;
      const merged = Object.entries({ ...n.data, ...data }).filter(([, value]) => value !== null);
      return { ...n, ...(name !== undefined && { name }), data: Object.fromEntries(merged) };
    });
    const changed = FlowDefinition.parse({ ...definition, nodes });
    return this.update(id, version, changed, kept(definition, writer));
  }

  delete(id: string, version: string) {
    this.current(id, version);
    unlinkSync(this.file(id));
    this.uses.forget(id);
    this.follows.forget(id);
  }

  private write(id: string, definition: FlowDefinition): Flow {
    writeJsonFile(this.file(id), { ...definition, id, updatedAt: new Date().toISOString() });
    return this.get(id);
  }

  private current(id: string, version: string) {
    const flow = this.get(id);
    if (flow.version !== version) throw new StaleFlowError("the workflow has changed since it was loaded");
    return flow;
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

/** A change to part of an agent's workflow leaves it an agent's, whoever makes it. */
const kept = (definition: FlowDefinition, writer: Writer): Writer => ({
  ...writer,
  byAgent: writer.byAgent || !!definition.byAgent,
});

/** The definition as `writer` saves it: what it says itself about who wrote it doesn't count. */
const marked = ({ byAgent: _, fromHost: _from, ...definition }: FlowDefinition, { byAgent, fromHost }: Writer) =>
  ({ ...definition, ...(byAgent && { byAgent }), ...(fromHost && { fromHost }) }) as FlowDefinition;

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
