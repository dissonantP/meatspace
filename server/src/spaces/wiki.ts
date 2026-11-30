import { type FSWatcher, readFileSync, statSync, watch } from "node:fs";
import { join } from "node:path";
import {
  type DocIndex,
  type DocRef,
  type DocTree,
  type LinkPlace,
  LOCAL_HOST,
  linkText,
  resolveLink,
  wikiLinksInText,
} from "@meatspace/shared";
import { type CommandPrefix, HostError } from "../agents/host-exec";
import { FolderError } from "../agents/registry";
import { DocNotFoundError } from "./docs";
import type { SpaceFolders } from "./folders";
import { docTreesOn, readDocsOn } from "./remote-files";
import type { SpaceFiles } from "./space-files";
import type { SpaceStore } from "./store";

/** A wiki link in a doc's Markdown: where its target is written (`start` to `end`), and the target. */
type Link = { start: number; end: number; target: string };

/** A space with a folder, wherever its host is, and its docs; `root` is its folder if it's on this machine. */
type SpaceDocs = { id: string; name: string; path: string; files: SpaceFiles; root?: string; docs: string[] };
type IndexedDoc = { space: string; doc: string; files: SpaceFiles; links: Link[] };
/** A watched folder: `seen` is what was last read from it, good until `dirty`; `walks` counts the walks started. */
type Watched = { watcher: FSWatcher; dirty: boolean; walks: number; seen?: { docs: string[]; links?: Link[][] } };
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

  constructor(
    private readonly spaces: SpaceStore,
    private readonly folders: SpaceFolders,
  ) {}

  async index(): Promise<DocIndex> {
    return indexOf(await this.spacesWithDocs());
  }

  /** The docs with a link to `doc` in `space`, but itself. */
  async linkedFrom(space: string, doc: string): Promise<DocRef[]> {
    const { index, docs } = await this.snapshot();
    const pathOf = new Map(index.map((s) => [s.id, s.path]));
    return docs
      .filter((d) => !(d.space === space && d.doc === doc))
      .filter((d) =>
        d.links.some((l) => {
          const to = resolveLink(l.target, d.space, index);
          return to?.exists && to.space === space && to.doc === doc;
        }),
      )
      .map((d) => ({ space: d.space, spacePath: pathOf.get(d.space) ?? "", doc: d.doc }));
  }

  /**
   * Runs `change` (a move of docs, or a space's rename), then rewrites every link that led to a doc
   * before it so it still does: to the doc's new name, `moved(space, doc)` (undefined if it didn't move).
   */
  async keepLinks<T>(
    change: () => T | Promise<T>,
    moved: (space: string, doc: string) => string | undefined = () => undefined,
  ): Promise<T> {
    const before = await this.snapshot();
    const result = await change();
    // A watcher reports a change only when the OS gets to it, which under load can be after this
    // reads the docs again; so every folder is read afresh, whatever the watchers have said yet.
    for (const w of this.watched.values()) w.dirty = true;
    // Where docs are now is enough: their links are the ones read before.
    const after = { index: indexOf(await this.spacesWithDocs()) };
    for (const d of before.docs) {
      const edits = d.links.flatMap((l) => {
        const was = resolveLink(l.target, d.space, before.index);
        if (!was?.exists) return [];
        const want = { space: was.space, doc: moved(was.space, was.doc) ?? was.doc };
        // Its space can't be reached since the change (its host dropped out, say): left as it is.
        if (!after.index.some((s) => s.id === want.space)) return [];
        if (same(resolveLink(l.target, d.space, after.index), want)) return [];
        return [[l.target, linkText(want.space, want.doc, d.space, after.index)] as const];
      });
      if (edits.length) await rewrite(d.files, moved(d.space, d.doc) ?? d.doc, new Map(edits));
    }
    return result;
  }

  /**
   * Every space with a folder that can be reached now, in tree order, with its docs. Another host's
   * spaces are read together, in one run on each host.
   */
  private async spacesWithDocs(): Promise<SpaceDocs[]> {
    const nodes: ReturnType<SpaceStore["tree"]>[] = [];
    const visit = (node: ReturnType<SpaceStore["tree"]>) => {
      nodes.push(node);
      node.children.forEach(visit);
    };
    visit(this.spaces.tree());
    const spaces = nodes.flatMap(({ id, name }) => {
      try {
        const files = this.folders.files(id);
        if (!files) return [];
        const here = (this.spaces.get(id).settings.host ?? LOCAL_HOST) === LOCAL_HOST;
        const root = here ? this.folders.folder(id) : undefined;
        return [{ id, name, path: this.spaces.path(id).join("/"), files, ...(root && { root }) }];
      } catch (e) {
        return left(id, e);
      }
    });
    const trees = await onHosts(
      spaces,
      (s) => s.files.remote,
      (s) => this.docsOf(s),
      (prefix, group) =>
        docTreesOn(
          prefix,
          group.map((s) => s.files.remote?.root ?? ""),
        ),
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
      (prefix, group) =>
        readDocsOn(
          prefix,
          group.map((s) => ({ root: s.files.remote?.root ?? "", names: s.docs })),
        ),
    );
    const remote = new Map(spaces.filter((s) => !s.root).map((s, i) => [s.id, texts[i]]));
    const docs = spaces.map(({ id, root, files, docs }) => {
      const links = root ? this.localLinks(root, docs, read) : textsOf(remote.get(id) ?? []).map(wikiLinksInMarkdown);
      return docs.map((doc, i) => ({ space: id, doc, files, links: links[i] ?? [] }));
    });
    for (const file of this.cache.keys()) if (!read.has(file)) this.cache.delete(file);
    return { index: indexOf(spaces), docs: docs.flat() };
  }

  /** The docs of a space's folder here: as last read if nothing in it changed since, else walked again. */
  private async docsOf(s: Omit<SpaceDocs, "docs">): Promise<DocTree> {
    const w = s.root ? this.watch(s.root) : undefined;
    if (w?.seen && !w.dirty) return { docs: w.seen.docs, folders: [] };
    const walk = w && ++w.walks;
    // Before the walk, so a change during it counts.
    if (w) w.dirty = false;
    try {
      const tree = await s.files.docTree();
      // Only the latest walk is kept; an older one that finished later is out of date.
      if (w && w.walks === walk) w.seen = { docs: tree.docs };
      return tree;
    } catch (e) {
      // The folder may be gone, and a watch on it with it: the next call watches it afresh.
      if (w && s.root) this.unwatch(s.root);
      throw e;
    }
  }

  /** The links of `docs`, which a folder's cache holds only if it was made for these very docs. */
  private localLinks(root: string, docs: string[], read: Set<string>): Link[][] {
    for (const doc of docs) read.add(join(root, `${doc}.md`));
    const seen = this.watched.get(root)?.seen;
    const mine = seen?.docs === docs;
    if (mine && seen.links && !this.watched.get(root)?.dirty) return seen.links;
    const links = docs.map((doc) => this.linksOf(join(root, `${doc}.md`)));
    if (mine) seen.links = links;
    return links;
  }

  private watch(root: string): Watched | undefined {
    const had = this.watched.get(root);
    if (had) return had;
    try {
      const w: Watched = {
        watcher: watch(root, { recursive: true }, (_, file) => {
          if (!file || !IGNORED.test(file)) w.dirty = true;
        }),
        dirty: true,
        walks: 0,
      };
      w.watcher.unref();
      w.watcher.on("error", () => this.unwatch(root));
      this.watched.set(root, w);
      return w;
    } catch (e) {
      console.error(`watching ${root} for doc changes, so its docs are read every time:`, e);
      return undefined;
    }
  }

  private unwatch(root: string) {
    this.watched.get(root)?.watcher.close();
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

/** Paths the docs walk skips, so a change in them leaves the docs as they were. */
const IGNORED = /(^|[\\/])(\.[^\\/]*|node_modules)([\\/]|$)/;
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
/** Fenced code blocks, to their closing fence or the end, and inline code. */
const CODE = /^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))|`[^`\n]*`/gm;

/** A space whose docs can't be read now: left out, and logged unless it's for a known reason (its folder is gone, its host is down). */
function left(id: string, e: unknown): [] {
  if (!(e instanceof FolderError || e instanceof HostError || e instanceof DocNotFoundError))
    console.error(`reading the docs of space ${id}:`, e);
  return [];
}

/** Docs' texts as read, or the failure that stops links being followed (as reading one space's would). */
function textsOf(texts: string[] | Error): string[] {
  if (texts instanceof Error) throw texts;
  return texts;
}

/**
 * `one` for each of `items` here, and `many` for those on each other host together (by `remote`),
 * in `items`' order; each its result or its failure. A host that can't be reached fails all of its own.
 */
async function onHosts<I, R>(
  items: I[],
  remote: (item: I) => { prefix: CommandPrefix } | undefined,
  one: (item: I) => Promise<R>,
  many: (prefix: CommandPrefix, group: I[]) => Promise<(R | Error)[]>,
): Promise<(R | Error)[]> {
  const out: (R | Error)[] = new Array(items.length);
  const hosts = new Map<string, { prefix: CommandPrefix; at: number[] }>();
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
    const key = JSON.stringify(r.prefix);
    const host = hosts.get(key) ?? { prefix: r.prefix, at: [] };
    host.at.push(i);
    hosts.set(key, host);
  });
  await Promise.all([
    ...local,
    ...[...hosts.values()].map(async ({ prefix, at }) => {
      try {
        const results = await many(
          prefix,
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
