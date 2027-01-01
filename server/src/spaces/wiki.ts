import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type DocIndex,
  type DocRef,
  type DocTree,
  HOME_SPACE_ID,
  type LinkPlace,
  linkText,
  resolveLink,
  wikiLinksInText,
} from "@meatspace/shared";
import { HostError } from "../agents/host-exec";
import { isRemote, meatspaceHost } from "../agents/off-machine";
import { FolderError } from "../agents/registry";
import type { HostWork } from "../hosts/work";
import { type DocWatch, watchDocs } from "./doc-watch";
import { DocNotFoundError } from "./docs";
import type { SpaceFolders } from "./folders";
import type { SpaceFiles } from "./space-files";
import type { SpaceStore } from "./store";

type RewriteOptions = {
  namingSpaces?: boolean;
  localOnly?: boolean;
  within?: ((space: string) => boolean) | undefined;
  may?: DocMay | undefined;
};
/** Whether a doc's links may be rewritten, asked of one that has some to rewrite. */
export type DocMay = (space: string, doc: string) => boolean | Promise<boolean>;

/** A wiki link in a doc's Markdown: where its target is written (`start` to `end`), and the target. */
type Link = { start: number; end: number; target: string };

/** A space with a folder, wherever its host is, and its docs; `root` is its folder if it's on this machine. */
type SpaceDocs = { id: string; name: string; path: string; files: SpaceFiles; root?: string; docs: string[] };
type IndexedDoc = { space: string; doc: string; files: SpaceFiles; links: Link[] };
/**
 * A watched folder: `seen` is what was last read from it, good until `dirty`; `walks` counts the walks started.
 * A folder that can't be watched (a part of it is unreadable, or the system is out of watches) has no `watcher`
 * and goes `dirty` again at `recheckAt`, so a big one isn't walked on every call.
 */
type Watched = {
  watcher?: DocWatch;
  recheckAt?: number;
  refreshing?: boolean;
  dirty: boolean;
  walks: number;
  seen?: { docs: string[]; links?: Link[][] };
};
type Snapshot = { index: DocIndex; docs: IndexedDoc[] };

/**
 * Links between docs, across every space with a folder, on any host: the docs index the editor
 * follows links with, each doc's backlinks, and keeping links working when docs move or a space is
 * renamed. The files are the truth: each call walks the spaces' docs, reading again only the files
 * here that changed, and none at all in a folder with no change
 * since (another host's are read each time, all of its spaces in one run there). A space whose
 * docs can't be read now (its folder is gone, its host is down, or anything else) is left out.
 */
export class Wiki {
  private readonly cache = new Map<string, { stamp: string; links: Link[] }>();
  /** Folders here that are watched: until something in one changes, its docs and their links are as last read. */
  private readonly watched = new Map<string, Watched>();
  /** The rewriting of links after spaces' renames and moves, done in the order they were made. */
  private renaming = Promise.resolve();

  constructor(
    private readonly spaces: SpaceStore,
    private readonly folders: SpaceFolders,
  ) {}

  /** Reads every space's docs and their links, so the first call for them needn't. */
  async warm(): Promise<void> {
    await this.snapshot();
  }

  async index(): Promise<DocIndex> {
    return indexOf(await this.spacesWithDocs());
  }

  /** The docs with a link to `doc` in `space`, but itself. */
  async linkedFrom(space: string, doc: string): Promise<DocRef[]> {
    const { index, docs } = await this.snapshot();
    const pathOf = new Map(index.map((s) => [s.id, s.path]));
    // A link leads to `doc` only if it ends with its last part, which spares resolving the rest against every doc.
    const leaf = doc.slice(doc.lastIndexOf("/") + 1);
    return docs
      .filter((d) => !(d.space === space && d.doc === doc))
      .filter((d) =>
        d.links.some((l) => {
          if (!l.target.endsWith(leaf)) return false;
          const to = resolveLink(l.target, d.space, index);
          return to?.exists && to.space === space && to.doc === doc;
        }),
      )
      .map((d) => ({ space: d.space, spacePath: pathOf.get(d.space) ?? "", doc: d.doc }));
  }

  /**
   * Runs `change` (a move of docs), then rewrites every link that led to a doc before it so it
   * still does: to the doc's new name, `moved(space, doc)` (undefined if it didn't move). Where the docs
   * are now is worked out from where they were, so no space's docs are read again.
   */
  async keepLinks<T>(
    change: () => T | Promise<T>,
    moved: (space: string, doc: string) => string | undefined,
    /** Rewrites only docs on this machine: for an agent's change, which mustn't write on another. */
    localOnly = false,
    /** Which spaces' docs are rewritten, for an agent that administers only some. */
    within?: (space: string) => boolean,
    /** Which docs are, for a change made over a link. */
    may?: DocMay,
  ): Promise<T> {
    const before = await this.snapshot();
    const result = await change();
    const names = this.layout();
    await this.rewriteLinks(before, moved, () => afterMove(before.index, names, moved), { localOnly, within, may });
    return result;
  }

  /**
   * Runs `change` (a space's rename or move, which leaves every doc where it is), then rewrites the links
   * that named a space by its old path. Returns once `change` is applied; the docs are read after,
   * and only from what was last read of them where nothing changed.
   */
  async keepLinksToSpaces<T>(
    change: () => T | Promise<T>,
    localOnly = false,
    within?: (space: string) => boolean,
  ): Promise<T> {
    const was = this.layout();
    const result = await change();
    const now = this.layout();
    // Reads in chunks, yielding to the event loop, so the response and other requests aren't held up. One rename's
    // links at a time: the next one reads them as this one leaves them.
    this.renaming = this.renaming
      .then(async () => {
        const after = await this.snapshot();
        const before = { ...after, index: after.index.map((s) => ({ ...s, ...was.get(s.id) })) };
        await this.rewriteLinks(
          before,
          () => undefined,
          () => after.index.map((s) => ({ ...s, ...now.get(s.id) })),
          { localOnly, within },
        );
      })
      .catch((e) => console.error("keeping links after a change:", e));
    return result;
  }

  /** Every space's name and path as they are now. */
  private layout(): Map<string, { name: string; path: string }> {
    return new Map(this.nodes().map(({ id, name }) => [id, this.address(id, name)]));
  }

  /** What links call a space. Home, while named after its machine, is "Home" to them, so they outlive that name. */
  private address(id: string, name: string) {
    return id === HOME_SPACE_ID && name === meatspaceHost()
      ? { name: "Home", path: "Home" }
      : { name, path: this.spaces.path(id).join("/") };
  }

  private nodes(): ReturnType<SpaceStore["tree"]>[] {
    const nodes: ReturnType<SpaceStore["tree"]>[] = [];
    const visit = (node: ReturnType<SpaceStore["tree"]>) => {
      nodes.push(node);
      node.children.forEach(visit);
    };
    visit(this.spaces.tree());
    return nodes;
  }

  private async rewriteLinks(
    before: Snapshot | Promise<Snapshot>,
    moved: (space: string, doc: string) => string | undefined,
    indexAfter: () => DocIndex,
    /**
     * `namingSpaces`: only links that name a space (`Space:doc`) can lead elsewhere now, so for a change that moves no
     * docs the others are skipped unresolved. `localOnly`: docs on other machines are left as they are. `within`: and
     * those of the spaces it says no to.
     */
    { namingSpaces = false, localOnly = false, within, may }: RewriteOptions = {},
  ): Promise<void> {
    const { index, docs } = await before;
    const after = indexAfter();
    for (const [i, d] of docs.entries()) {
      if (i % CHUNK === CHUNK - 1) await yieldToLoop();
      if ((localOnly && d.files.remote) || (within && !within(d.space))) continue;
      const edits = d.links.flatMap((l) => {
        if (namingSpaces && !l.target.includes(":")) return [];
        const was = resolveLink(l.target, d.space, index);
        if (!was?.exists) return [];
        const want = { space: was.space, doc: moved(was.space, was.doc) ?? was.doc };
        // Its space is gone since the change: left as it is.
        if (!after.some((s) => s.id === want.space)) return [];
        if (same(resolveLink(l.target, d.space, after), want)) return [];
        return [[l.target, linkText(want.space, want.doc, d.space, after)] as const];
      });
      const doc = moved(d.space, d.doc) ?? d.doc;
      if (edits.length && (!may || (await may(d.space, doc)))) {
        await rewrite(d.files, doc, new Map(edits));
        // Not left to the watcher, which may not have told of it by the next read.
        for (const w of this.watched.values()) w.dirty = true;
      }
    }
  }

  /**
   * Every space with a folder that can be reached now, in tree order, with its docs. Another host's
   * spaces are read together, in one run on each host.
   */
  private async spacesWithDocs(): Promise<SpaceDocs[]> {
    const spaces = this.nodes().flatMap(({ id, name }) => {
      try {
        const files = this.folders.files(id);
        if (!files) return [];
        const here = !isRemote(this.spaces.get(id).settings);
        const root = here ? this.folders.folder(id) : undefined;
        return [{ id, ...this.address(id, name), files, ...(root && { root }) }];
      } catch (e) {
        return left(id, e);
      }
    });
    const trees = await onHosts(
      spaces,
      (s) => s.files.remote,
      (s) => this.docsOf(s),
      (work, group) => work.docTrees(group.map((s) => s.files.remote?.root ?? "")),
    );
    const roots = new Set(spaces.flatMap((s) => s.root ?? []));
    for (const root of this.watched.keys()) if (!roots.has(root)) this.unwatch(root);
    return spaces.flatMap((s, i) => {
      const tree = trees[i];
      return tree instanceof Error ? left(s.id, tree) : [{ ...s, docs: (tree as DocTree).docs }];
    });
  }

  private async snapshot(): Promise<Snapshot> {
    const spaces = await this.spacesWithDocs();
    const read = new Set<string>();
    const texts = await onHosts(
      spaces.filter((s) => !s.root),
      (s) => s.files.remote,
      (s) => s.files.readDocs(s.docs),
      (work, group) => work.readDocs(group.map((s) => ({ root: s.files.remote?.root ?? "", names: s.docs }))),
    );
    const remote = new Map(spaces.filter((s) => !s.root).map((s, i) => [s.id, texts[i]]));
    const docs: IndexedDoc[][] = [];
    for (const { id, root, files, docs: names } of spaces) {
      const links = root
        ? await this.localLinks(root, names, read)
        : textsOf(id, remote.get(id) ?? []).map(wikiLinksInMarkdown);
      docs.push(names.map((doc, i) => ({ space: id, doc, files, links: links[i] ?? [] })));
      await yieldToLoop();
    }
    for (const file of this.cache.keys()) if (!read.has(file)) this.cache.delete(file);
    return { index: indexOf(spaces), docs: docs.flat() };
  }

  /** The docs of a space's folder here: as last read if nothing in it changed since, else walked again. */
  private async docsOf(s: Omit<SpaceDocs, "docs">): Promise<DocTree> {
    const w = s.root ? this.watch(s.root) : undefined;
    if (w?.seen && !w.dirty) {
      // Out of date by now, but a caller never waits on a walk of a folder that can't be watched: it gets what was
      // last read while the folder is read again.
      if (!w.watcher && !w.refreshing && Date.now() >= (w.recheckAt ?? 0) && s.root) void this.refresh(s, w, s.root);
      return { docs: w.seen.docs, folders: [] };
    }
    const walk = w && ++w.walks;
    if (w) {
      // Before the walk, so a change during it counts.
      w.dirty = false;
      // What was read is out of date: a call made during this walk walks too, rather than take it for current.
      w.seen = undefined;
    }
    try {
      const tree = await s.files.docTree();
      // Only the latest walk is kept; an older one that finished later is out of date.
      if (w && w.walks === walk) w.seen = { docs: tree.docs };
      if (w && !w.watcher) w.recheckAt = Date.now() + UNWATCHED_MS;
      return tree;
    } catch (e) {
      // The folder may be gone, and a watch on it with it: the next call watches it afresh.
      if (w && s.root) this.unwatch(s.root);
      throw e;
    }
  }

  /** Reads an unwatched folder's docs and their links again, a bit at a time so the server stays responsive. */
  private async refresh(s: Omit<SpaceDocs, "docs">, w: Watched, root: string) {
    w.refreshing = true;
    const walk = ++w.walks;
    try {
      const { docs } = await s.files.docTree();
      const links: Link[][] = [];
      for (const [i, doc] of docs.entries()) {
        links.push(this.linksOf(join(root, `${doc}.md`)));
        if (i % 200 === 199) await new Promise((r) => setImmediate(r));
      }
      // Not if a move marked it dirty meanwhile, or a newer walk was started.
      if (w.walks === walk && !w.dirty) w.seen = { docs, links };
    } catch (e) {
      console.error(`reading the docs of ${root} again:`, e);
    } finally {
      w.recheckAt = Date.now() + UNWATCHED_MS;
      w.refreshing = false;
    }
  }

  /** The links of `docs`, which a folder's cache holds only if it was made for these very docs. */
  private async localLinks(root: string, docs: string[], read: Set<string>): Promise<Link[][]> {
    for (const doc of docs) read.add(join(root, `${doc}.md`));
    const seen = this.watched.get(root)?.seen;
    const mine = seen?.docs === docs;
    if (mine && seen.links && !this.watched.get(root)?.dirty) return seen.links;
    const links: Link[][] = [];
    for (const [i, doc] of docs.entries()) {
      links.push(this.linksOf(join(root, `${doc}.md`)));
      if (i % CHUNK === CHUNK - 1) await yieldToLoop();
    }
    if (mine) seen.links = links;
    return links;
  }

  private watch(root: string): Watched | undefined {
    const had = this.watched.get(root);
    if (had) return had;
    const w: Watched = { dirty: true, walks: 0 };
    this.watched.set(root, w);
    try {
      w.watcher = watchDocs(
        root,
        (file) => {
          if (!file || !NOT_A_DOC.test(file)) w.dirty = true;
        },
        (e) => {
          // Out of watches or the like: from now on its docs are read again every UNWATCHED_MS.
          console.error(
            `watching ${root} for doc changes, so its docs are read again every ${UNWATCHED_MS / 1000} s:`,
            e,
          );
          w.watcher = undefined;
          w.dirty = true;
        },
      );
    } catch (e) {
      console.error(`watching ${root} for doc changes, so its docs are read again every ${UNWATCHED_MS / 1000} s:`, e);
    }
    return w;
  }

  private unwatch(root: string) {
    this.watched.get(root)?.watcher?.close();
    this.watched.delete(root);
  }

  private linksOf(file: string): Link[] {
    try {
      const st = statSync(file);
      const stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
      const was = this.cache.get(file);
      if (was?.stamp === stamp) return was.links;
      const links = wikiLinksInMarkdown(readFileSync(file, "utf8"));
      this.cache.set(file, { stamp, links });
      return links;
    } catch (e) {
      // Gone since the walk.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }
}

/**
 * Rewrites the links in the doc `doc` whose targets are in `to` to what they map to, only over the
 * version read (else StaleDocError). The links are found again in the text read, since it may have
 * changed since they were listed (an edit, or another move's rewrite, already made): a link no longer
 * there is left alone.
 */
async function rewrite(files: SpaceFiles, doc: string, to: Map<string, string>) {
  let { text, version } = await files.readDoc(doc);
  for (const l of wikiLinksInMarkdown(text).reverse()) {
    const want = to.get(l.target);
    if (want !== undefined) text = text.slice(0, l.start) + want + text.slice(l.end);
  }
  await files.writeDoc(doc, text, version);
}

/** The index as it is once docs moved by `moved`, under the spaces' names and paths in `names` (a space gone is dropped). */
const afterMove = (
  index: DocIndex,
  names: Map<string, { name: string; path: string }>,
  moved: (space: string, doc: string) => string | undefined,
): DocIndex =>
  index.flatMap((s) => {
    const n = names.get(s.id);
    return n ? [{ ...s, ...n, docs: s.docs.map((d) => moved(s.id, d) ?? d) }] : [];
  });

const indexOf = (spaces: DocIndex): DocIndex => spaces.map(({ id, name, path, docs }) => ({ id, name, path, docs }));

const same = (a: LinkPlace | undefined, b: { space: string; doc: string }) =>
  !!a?.exists && a.space === b.space && a.doc === b.doc;

/**
 * The wiki links in Markdown, outside frontmatter and code: where each one's target is written (before
 * any label, header or position), and the target.
 */
export function wikiLinksInMarkdown(text: string): Link[] {
  const front = FRONTMATTER.exec(text)?.[0].length ?? 0;
  const code = [...text.matchAll(CODE)].map((m) => [m.index, m.index + m[0].length] as const);
  // Both are in order, so one pass over the code spans does.
  let next = 0;
  return wikiLinksInText(text).flatMap(({ start, inner, target }) => {
    while (next < code.length && (code[next] as readonly [number, number])[1] <= start) next++;
    const span = code[next];
    if (start < front || (span && span[0] <= start)) return [];
    const head = (/^[^|#@]*/.exec(inner) as RegExpExecArray)[0];
    return [{ start: start + 2, end: start + 2 + head.length, target }];
  });
}

/** How long a folder that can't be watched is taken as unchanged. */
const UNWATCHED_MS = 30_000;
/** A file with an extension other than `.md` (a log, say) is no doc, so a change to it leaves the docs and links as they were. */
const NOT_A_DOC = /[^\\/.]\.(?!md$)[^\\/.]+$/;
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
/** Fenced code blocks, to their closing fence or the end, and inline code. */
const CODE = /^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))|`[^`\n]*`/gm;

/** A space whose docs can't be read now: left out, and logged unless it's for a known reason (its folder is gone, its host is down). */
function left(id: string, e: unknown): [] {
  if (!(e instanceof FolderError || e instanceof HostError || e instanceof DocNotFoundError))
    console.error(`reading the docs of space ${id}:`, e);
  return [];
}

/** The texts of a space's docs on another host; none if they couldn't be read, so their links aren't followed or changed. */
function textsOf(id: string, texts: string[] | Error): string[] {
  if (!(texts instanceof Error)) return texts;
  console.error(`reading the docs of space ${id}, whose links are left out:`, texts.message);
  return [];
}

/**
 * `one` for each of `items` here, and `many` for those on each other host together (by `remote`),
 * in `items`' order; each its result or its failure. A host that can't be reached fails all of its own.
 */
async function onHosts<I, R>(
  items: I[],
  remote: (item: I) => { work: HostWork } | undefined,
  one: (item: I) => Promise<R>,
  many: (work: HostWork, group: I[]) => Promise<(R | Error)[]>,
): Promise<(R | Error)[]> {
  const out: (R | Error)[] = new Array(items.length);
  const hosts = new Map<HostWork, number[]>();
  const local: Promise<void>[] = [];
  items.forEach((item, i) => {
    const r = remote(item);
    if (!r) {
      local.push(
        one(item).then(
          (v) => {
            out[i] = v;
          },
          (e: Error) => {
            out[i] = e;
          },
        ),
      );
      return;
    }
    hosts.set(r.work, [...(hosts.get(r.work) ?? []), i]);
  });
  await Promise.all([
    ...local,
    ...[...hosts].map(async ([work, at]) => {
      try {
        const results = await many(
          work,
          at.map((i) => items[i] as I),
        );
        at.forEach((i, j) => {
          out[i] = results[j] as R | Error;
        });
      } catch (e) {
        for (const i of at) out[i] = e as Error;
      }
    }),
  ]);
  return out;
}

/** Docs handled between two turns of the event loop, so a big wiki never holds it for long. */
const CHUNK = 200;
/** Lets what is queued on the event loop (requests, a response being sent) run first. */
const yieldToLoop = () => new Promise<void>((r) => setImmediate(r));
