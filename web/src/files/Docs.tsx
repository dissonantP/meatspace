import type { DocIndex } from "@meatspace/shared";
import { type ReactNode, useCallback, useEffect, useMemo, useRef } from "react";
import { IconButton } from "../ui/Icon";
import { Menu } from "../ui/Menu";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { Crumbs } from "./Crumbs";
import { DeleteEntry } from "./DeleteEntry";
import { DocPage } from "./DocPage";
import { childrenOf, DocTreeRows, docsIn, type Entry, same } from "./DocTreeRows";
import { leaf, useDocIndex, useDocTree } from "./docs";
import { FolderPage } from "./FolderPage";
import { MoveDocDialog } from "./MoveDocDialog";
import { TreeSide } from "./TreeSide";
import { type DocsPlace, useDocEdits } from "./useDocEdits";
import { useNarrow } from "./useNarrow";

type Props = {
  space: string;
  /** What the top of the docs is called: the space's folder. */
  rootName: string;
  /** The Docs/Site/All picker: it heads the tree, and an open doc's crumbs while the two take turns. */
  picker: ReactNode;
  place: DocsPlace;
  onPlace: (place: DocsPlace, replace?: boolean) => void;
  /** Opens a doc in another space. */
  openElsewhere: (space: string, doc: string) => void;
};

/** The doc to open when none is: a README at the top, else the first doc at the top, else the first. */
const firstDoc = (docs: string[]) =>
  docs.find((d) => d.toLowerCase() === "readme") ?? docs.find((d) => !d.includes("/")) ?? docs[0];

/**
 * Files › Docs: the space's docs as a tree beside the open doc or folder, or taking turns with it
 * when the tab is narrow; side by side, a doc is always open if there is one. What a failed move or
 * delete says lies over the top. A new doc opens with its title ready to type over; Enter there goes
 * on to its body.
 */
export function Docs({ space, rootName, picker, place, onPlace, openElsewhere }: Props) {
  const { list: tree, error, refresh: refreshTree } = useDocTree(space);
  const docIndex = useDocIndex(space);
  const refreshIndex = docIndex.refresh;
  const refresh = useCallback(() => Promise.all([refreshTree(), refreshIndex()]), [refreshTree, refreshIndex]);
  // This space's docs as the tree has them, which is fresher (and there before the index is).
  const withOwn = useCallback(
    (all: DocIndex | undefined) => {
      const own = { id: space, name: "", path: "", docs: tree?.docs ?? [] };
      const others = all ?? [];
      if (!others.some((s) => s.id === space)) return [own, ...others];
      return others.map((s) => (s.id === space ? { ...s, docs: own.docs } : s));
    },
    [space, tree],
  );
  const index = useMemo(() => withOwn(docIndex.list), [withOwn, docIndex.list]);
  const { ref, narrow } = useNarrow();
  const edits = useDocEdits({ space, place, onPlace, refresh, narrow: !!narrow, openElsewhere });
  const { open, go, renaming, menuFor } = edits;
  // A link clicked before the index is in is followed once it is: the last one clicked meanwhile,
  // with the tree as it is then, and only while the same doc is still open here.
  const now = useRef({ withOwn, edits, open: open?.name });
  now.current = { withOwn, edits, open: open?.name };
  const waiting = useRef<{ target: string; from?: string }>(undefined);
  useEffect(
    () => () => {
      waiting.current = undefined;
    },
    [],
  );
  const follow = async (target: string) => {
    if (docIndex.list) return edits.followLink(index, target);
    const loading = waiting.current;
    waiting.current = { target, from: open?.name };
    if (loading) return;
    const all = await refreshIndex();
    const wanted = waiting.current;
    waiting.current = undefined;
    if (all && wanted && wanted.from === now.current.open)
      await now.current.edits.followLink(now.current.withOwn(all), wanted.target);
  };
  const byFolder = useMemo(() => (tree ? childrenOf(tree) : new Map<string, Entry[]>()), [tree]);
  const first = tree && firstDoc(tree.docs);
  // Side by side, the page beside the tree shows a doc rather than the tree again.
  const showFirst = narrow === false && !open && first;
  useEffect(() => {
    if (showFirst) go({ kind: "doc", name: showFirst }, true);
  }, [showFirst, go]);

  if (error) return <ErrorState message={error} onRetry={() => void refresh()} />;
  if (!tree) return <LoadingState />;
  const newDoc = () => void edits.newDoc(tree);
  if (!tree.docs.length && !tree.folders.length)
    return (
      <>
        <div className="ms-docs-head">{picker}</div>
        {edits.failed && <ErrorState message={edits.failed} />}
        <EmptyState
          icon="page"
          label="No docs"
          action={
            <button type="button" onClick={newDoc}>
              New doc
            </button>
          }
        />
      </>
    );

  const into = edits.target ? ` in ${leaf(edits.target)}` : "";
  const newButtons = (
    <>
      <IconButton tip name="pageplus" label={`New doc${into}`} className="ghost" onClick={newDoc} />
      <IconButton
        tip
        name="dirplus"
        label={`New folder${into}`}
        className="ghost"
        onClick={() => void edits.newFolder(tree)}
      />
    </>
  );
  /** The rows of the list `where`, whose names are edited in place there. */
  const rows = (where: "tree" | "page") => ({
    open,
    onOpen: (e: Entry) => go(e),
    menuFor: (e: Entry) => menuFor(e, where),
    renaming: renaming?.in === where ? renaming.entry : undefined,
    onRename: (e: Entry, to: string) => edits.rename(e, to),
    onRenameDone: edits.doneRenaming,
  });
  const title = open && {
    crumbs: (
      <Crumbs
        name={open.name}
        rootName={rootName}
        narrow={!!narrow}
        picker={narrow ? picker : undefined}
        onOpen={(f) => go(f ? { kind: "folder", name: f } : undefined)}
      />
    ),
    menu: <Menu label="More" items={menuFor(open, "title")} />,
    editTitle: renaming?.in === "title" && same(renaming.entry, open),
    onRename: (to: string) => edits.rename(open, to),
    onTitleDone: edits.doneRenaming,
  };
  return (
    <div className="ms-docs-view">
      {edits.failed && (
        <div className="ms-docs-failed">
          <ErrorState message={edits.failed} />
        </div>
      )}
      <div ref={ref} className="ms-docs" data-show={open ? "page" : "tree"}>
        <TreeSide>
          {(collapse) => (
            <nav className="ms-docs-tree" aria-label="Docs">
              <div className="ms-docs-head">
                {picker}
                {/* One set of New buttons on screen: an open folder's page has its own. */}
                <span className="ms-docs-new">
                  {open?.kind !== "folder" && newButtons}
                  {collapse}
                </span>
              </div>
              <DocTreeRows {...rows("tree")} byFolder={byFolder} expanded={edits.expanded} onToggle={edits.toggle} />
            </nav>
          )}
        </TreeSide>
        <section className="ms-docs-page">
          {open?.kind === "doc" && title ? (
            <DocPage
              key={edits.docKey.of(open.name)}
              {...title}
              space={space}
              name={open.name}
              index={index}
              // Only once every space's docs are known, so a link to another space isn't taken for one here.
              onFollow={(target) => void follow(target)}
              onOpenLinking={(r) =>
                r.space === space ? go({ kind: "doc", name: r.doc }) : openElsewhere(r.space, r.doc)
              }
              flushRef={edits.flushOpen}
            />
          ) : (
            <FolderPage
              key={open?.name ?? ""}
              {...rows("page")}
              folder={open?.name}
              rootName={rootName}
              crumbs={title?.crumbs}
              editTitle={title?.editTitle}
              onRenameFolder={title?.onRename}
              onTitleDone={edits.doneRenaming}
              entries={byFolder.get(open?.name ?? "") ?? []}
              docsIn={(f) => docsIn(tree, f)}
              actions={
                <>
                  {newButtons}
                  {title?.menu}
                </>
              }
              onNewDoc={newDoc}
            />
          )}
        </section>
      </div>
      {edits.dialog?.action === "move" && (
        <MoveDocDialog
          entry={edits.dialog.entry}
          folders={tree.folders}
          rootName={rootName}
          move={async (to) => {
            if (edits.dialog) await edits.move(edits.dialog.entry, to);
            edits.closeDialog();
          }}
          onClose={edits.closeDialog}
        />
      )}
      {edits.dialog?.action === "delete" && (
        <DeleteEntry
          space={space}
          entry={edits.dialog.entry}
          onDelete={async () => {
            if (edits.dialog) await edits.remove(edits.dialog.entry);
            edits.closeDialog();
          }}
          onClose={edits.closeDialog}
        />
      )}
    </div>
  );
}
