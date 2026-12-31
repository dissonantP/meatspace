import { CreateDocFolderRequest, MoveDocRequest, SpaceId, WriteSpaceDocRequest } from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { idParam, ifMatch, withBody, withEtag, withQuery } from "../http";
import { DocNotFoundError } from "./docs";
import { fileHeaders } from "./files";

import type { SpaceFolders } from "./folders";
import { readVersioned, writeVersioned } from "./space-files";
import type { DocMay, Wiki } from "./wiki";

/** Which docs the user of the link `link` may have wiki links rewritten in. */
export type LinkMay = (link: string) => DocMay;

/**
 * A space's docs under /api/spaces/:id: the docs tree, each doc (with its version as ETag; a save
 * with If-Match is refused if the doc changed since), docs folders, moving and deleting either, and
 * the entries of any folder in the space's folder for Files › All, any file's bytes for its viewer (or as a download, with ?download),
 * and any file as text with its version, saved like a doc but only with If-Match.
 * The folder can be on any host (see SpaceFolders.files). Reading an Auto space with no
 * folder yet finds nothing; writing makes its folder first. Moving docs keeps links to them working,
 * in every space (see Wiki).
 */
export const docRoutes = (folders: SpaceFolders, wiki: Wiki, linkMay?: LinkMay) => {
  /** For a move over a link, the docs whose links it may rewrite: none, with nothing to say which. */
  const overLink = (c: Context): DocMay | undefined => {
    const link = c.get("linkUser");
    return link === undefined ? undefined : (linkMay?.(link) ?? (() => false));
  };
  const space = (c: Context) => idParam(c, SpaceId, "space");
  /** The space's files, with its machine up: opening them is one of the things that wakes it. */
  const awake = async (c: Context) => {
    await folders.wake(space(c));
    return folders;
  };
  /** The space's files if it has a folder yet. */
  const found = async (c: Context) => (await awake(c)).files(space(c));
  /** The space's files, its folder made first if it's Auto and has none yet. */
  const made = async (c: Context) => (await awake(c)).ensureFiles(space(c));
  /** The space's files, to find something in; an Auto space with no folder yet has nothing in it. */
  const readIn = async (c: Context) => {
    const files = await found(c);
    if (!files) throw new DocNotFoundError("the space has no folder yet");
    return files;
  };
  /** What `fileResponse` takes to serve the request's file. */
  const served = (c: Context) => {
    const path = c.req.param("path") as string;
    // `?download` serves it as a download of its raw bytes, whatever it is.
    const download = c.req.query("download") !== undefined;
    return [path, c.req.method, fileHeaders(path, download)] as const;
  };
  const done = (c: Context) => c.body(null, 204);
  return (
    new Hono()
      .get("/:id/docs", async (c) => c.json(await folders.docs(space(c))))
      .get("/:id/doc-tree", async (c) => c.json((await (await found(c))?.docTree()) ?? { docs: [], folders: [] }))
      .get("/:id/docs/:name{.+}", async (c) => withEtag(c, await (await readIn(c)).readDoc(c.req.param("name"), true)))
      // The docs that link to it, in any space.
      .get("/:id/linked-from/:name{.+}", async (c) => {
        const linking = await wiki.linkedFrom(space(c), c.req.param("name"));
        // Another machine's docs aren't an agent's to read.
        return c.json(c.get("agentSession") ? linking.filter((d) => !folders.onAnotherHost(d.space)) : linking);
      })
      .put("/:id/docs/:name{.+}", withBody(WriteSpaceDocRequest), async (c) => {
        const { text } = c.var.body;
        const version = c.req.header("if-match")?.replace(/^"(.*)"$/, "$1");
        return withEtag(c, await (await made(c)).writeDoc(c.req.param("name"), text, version));
      })
      .delete("/:id/docs/:name{.+}", async (c) => {
        await (await readIn(c)).removeDoc(c.req.param("name"));
        return done(c);
      })
      .post("/:id/move-doc", withBody(MoveDocRequest), async (c) => {
        const { from, to } = c.var.body;
        const id = space(c);
        await wiki.keepLinks(
          async () => (await readIn(c)).moveDoc(from, to),
          (s, doc) => (s === id && doc === from ? to : undefined),
          !!c.get("agentSession") && !c.get("ownOnly"),
          c.get("ownOnly")?.has,
          overLink(c),
        );
        return done(c);
      })
      .post("/:id/doc-folders", withBody(CreateDocFolderRequest), async (c) => {
        await (await made(c)).makeDocFolder(c.var.body.name);
        return c.body(null, 201);
      })
      .get("/:id/doc-folders/:name{.+}", async (c) =>
        c.json(await (await readIn(c)).docFolderContents(c.req.param("name"))),
      )
      .delete("/:id/doc-folders/:name{.+}", async (c) => {
        await (await readIn(c)).removeDocFolder(c.req.param("name"));
        return done(c);
      })
      .post("/:id/move-doc-folder", withBody(MoveDocRequest), async (c) => {
        const { from, to } = c.var.body;
        const id = space(c);
        await wiki.keepLinks(
          async () => (await readIn(c)).moveDocFolder(from, to),
          (s, doc) => (s === id && doc.startsWith(`${from}/`) ? to + doc.slice(from.length) : undefined),
          !!c.get("agentSession") && !c.get("ownOnly"),
          c.get("ownOnly")?.has,
          overLink(c),
        );
        return done(c);
      })
      .get("/:id/files", withQuery(z.object({ dir: z.string().optional() })), async (c) =>
        c.json((await (await found(c))?.listFiles(c.var.query.dir ?? "")) ?? []),
      )
      .get("/:id/text/:path{.+}", async (c) =>
        withEtag(c, await readVersioned(await readIn(c), c.req.param("path"), true)),
      )
      .put("/:id/text/:path{.+}", withBody(WriteSpaceDocRequest), async (c) =>
        withEtag(c, await writeVersioned(await readIn(c), c.req.param("path"), c.var.body.text, ifMatch(c, "file"))),
      )
      // A file's bytes, for the plain viewer: an image as itself, anything else as plain text. The
      // sandbox keeps a file opened on its own (an SVG, say) from running anything as the app. A symlink
      // in the folder that is the file is followed, read-only (docs/SECURITY.md).
      .get("/:id/file/:path{.+}", async (c) => (await readIn(c)).fileResponse(...served(c), true))
      // The same for a file attached to a message, which is kept outside the space's folder.
      .get("/:id/attachment/:path{.+}", async (c) =>
        (await (await awake(c)).attachmentFiles(space(c))).fileResponse(...served(c)),
      )
  );
};
