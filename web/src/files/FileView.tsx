import { imageType } from "@meatspace/shared";
import { type ReactNode, useEffect, useState } from "react";
import { ApiError, api } from "../api";
import { CodeEditor } from "../CodeEditor";
import { languageOf } from "../codeHighlight";
import { linkedParts } from "../linked/address";
import { useVersionedFile } from "../ui/autosave";
import { RETRY_MS } from "../ui/autosaver";
import { IconButton } from "../ui/Icon";
import { ReloadButton, SaveStatus } from "../ui/SaveStatus";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { downloadFile, fileUrl, getTextFile, leaf, saveTextFile } from "./docs";
import { MarkdownBody, MarkdownTools, useRawMarkdown } from "./MarkdownBody";

type Props = { space: string; path: string; crumbs: ReactNode };

/**
 * A file that isn't a doc: an image as a preview with its size; any other text in the code editor (Markdown with the rendered/source switch, as a doc has),
 * highlighted for its language and saved as you type, like a doc (only over the version loaded, and
 * loaded again on coming back if it changed meanwhile); anything else (the server says it isn't text) as its size.
 */
export function FileView({ space, path, crumbs }: Props) {
  return imageType(path) ? (
    <FilePage space={space} path={path} crumbs={crumbs}>
      <ImageFile key={path} space={space} path={path} />
    </FilePage>
  ) : (
    // Its own per file, so another file never shows (or saves) this one's text.
    <TextFile key={path} space={space} path={path} crumbs={crumbs} />
  );
}

function FilePage({ space, path, crumbs, status, children }: Props & { status?: ReactNode; children: ReactNode }) {
  return (
    <article className="ms-doc ms-file">
      <header className="ms-doc-head">
        {crumbs}
        <div className="ms-doc-titlebar">
          <h2 className="ms-doc-title">{leaf(path)}</h2>
          {status}
          <IconButton name="download" label="Download" className="ghost" onClick={() => downloadFile(space, path)} />
        </div>
      </header>
      {children}
    </article>
  );
}

function TextFile({ space, path, crumbs }: Props) {
  // A file the server finds isn't text (415) isn't for editing: saving would change its bytes.
  const [notText, setNotText] = useState(false);
  const { draft, setDraft, loadError, state, loads, reload } = useVersionedFile({
    load: () =>
      getTextFile(space, path).catch((e) => {
        if (e instanceof ApiError && e.status === 415) setNotText(true);
        throw e;
      }),
    save: (text: string, f) => saveTextFile(space, path, text, f.version),
    toDraft: (f) => f.text,
  });
  const [raw, setRaw] = useRawMarkdown();
  const markdown = path.toLowerCase().endsWith(".md");
  const tools = markdown && draft !== undefined && <MarkdownTools raw={raw} onRaw={setRaw} text={draft} />;
  return (
    <FilePage
      space={space}
      path={path}
      crumbs={crumbs}
      status={
        <>
          {tools}
          {draft !== undefined && <SaveStatus state={state} action={<ReloadButton onClick={reload} />} />}
        </>
      }
    >
      {notText ? (
        <BinaryFile space={space} path={path} />
      ) : loadError ? (
        <ErrorState message={loadError} onRetry={reload} />
      ) : draft === undefined ? (
        <LoadingState />
      ) : markdown ? (
        <MarkdownBody text={draft} raw={raw} loads={loads} label={leaf(path)} onChange={setDraft} />
      ) : (
        <CodeEditor
          key={loads}
          initial={draft}
          language={languageOf(path)}
          label={leaf(path)}
          className="ms-code"
          onChange={setDraft}
        />
      )}
    </FilePage>
  );
}

/** A file that's neither text nor an image, as its size. */
function BinaryFile({ space, path }: { space: string; path: string }) {
  const size = useHeadSize(space, path);
  return <EmptyState icon="file" label={`Not text or an image${size === undefined ? "" : ` · ${bytes(size)}`}`} />;
}

function ImageFile({ space, path }: { space: string; path: string }) {
  const [dims, setDims] = useState<string>();
  // Asked again once the image is in, as it may not have been reachable before.
  const size = useHeadSize(space, path, dims);
  const [failed, setFailed] = useState(false);
  const name = leaf(path);
  // A linked space's may only be out of reach: tried again.
  useEffect(() => {
    if (!failed || !linkedParts(space)) return;
    const timer = setTimeout(() => setFailed(false), RETRY_MS);
    return () => clearTimeout(timer);
  }, [failed, space]);
  if (failed) return <ErrorState message={`${name} couldn't be shown as an image`} />;
  // Straight from its URL, never as a blob of this page's: opened on its own (an SVG, say), it's
  // the server's sandboxed response, so nothing in it runs as the app.
  return (
    <figure className="ms-file-image">
      <img
        src={fileUrl(space, path)}
        alt={name}
        onError={() => setFailed(true)}
        onLoad={(e) => setDims(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight} · `)}
      />
      <figcaption>
        {dims}
        {size !== undefined && bytes(size)}
      </figcaption>
    </figure>
  );
}

/** The file's size in bytes, from a HEAD request; undefined until it's known (or if that fails). */
function useHeadSize(space: string, path: string, again?: string) {
  const [size, setSize] = useState<number>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is when to ask again.
  useEffect(() => {
    let live = true;
    setSize(undefined);
    api(fileUrl(space, path), { method: "HEAD" }).then(
      (head) => {
        const length = head.headers.get("content-length");
        if (live && length !== null) setSize(Number(length));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [space, path, again]);
  return size;
}

/** A file's size as people read it: bytes, KB or MB. */
export function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
