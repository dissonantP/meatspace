import { homedir } from "node:os";
import { sep } from "node:path";
import {
  type ClaudeFolder,
  CreateOutputStyleRequest,
  CreateSkillRequest,
  SaveDescribedFileRequest,
  SaveInstructionFileRequest,
  SetActiveOutputStyleRequest,
  SetSkillVisibilityRequest,
  SkillName,
} from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError, z } from "zod";
import { ifMatch, withBody, withEtag, withQuery } from "../http";
import type { SkillOverridesSetting } from "./overrides";
import {
  BadFileError,
  BadPathError,
  BadSettingsError,
  ExistsError,
  type InstructionsStore,
  NotFoundError,
  StaleFileError,
} from "./store";

/** The `?path=` of a skill file, relative to the skill's folder. */
const pathQuery = () =>
  withQuery(z.object({ path: z.string({ error: "a ?path= is required" }).min(1, "a ?path= is required") }));

/** A path as people write it: `~` for the home folder. */
const shownPath = (path: string) => {
  const home = homedir();
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
};

/** Skill visibility, under /api/settings/skill-overrides (Admin › Skills). */
export const skillOverrideRoutes = (overrides: SkillOverridesSetting) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      throw e;
    })
    .get("/", (c) => c.json(overrides.get()))
    .put("/:name", withBody(SetSkillVisibilityRequest), async (c) =>
      c.json(overrides.set(SkillName.parse(c.req.param("name")), c.var.body.visibility)),
    );

/** What the store and its routes throw, as answers. */
export const instructionError = (e: Error, c: Context) => {
  if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
  if (e instanceof BadPathError) return c.json({ error: e.message }, 400);
  if (e instanceof BadSettingsError) return c.json({ error: e.message }, 409);
  if (e instanceof BadFileError) return c.json({ error: e.message }, 422);
  if (e instanceof NotFoundError) return c.json({ error: e.message }, 404);
  if (e instanceof ExistsError) return c.json({ error: e.message }, 409);
  if (e instanceof StaleFileError) return c.json({ error: e.message }, 412);
  if ((e as NodeJS.ErrnoException).code === "ENAMETOOLONG") return c.json({ error: "the name is too long" }, 400);
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
  throw e;
};

/**
 * CLAUDE.md files and skills under /api/instructions. Each file comes with its version as ETag,
 * and a save needs it as If-Match (`absent` for a file not there yet), so an edit made on disk
 * since (by an agent, say) is a 412 rather than lost.
 */
export const instructionRoutes = (store: InstructionsStore) => {
  return new Hono()
    .onError(instructionError)
    .get("/folder", (c) => c.json({ path: shownPath(store.claudeDir) } satisfies ClaudeFolder))
    .get("/global", (c) => withEtag(c, store.global()))
    .put("/global", withBody(SaveInstructionFileRequest), async (c) =>
      withEtag(c, store.saveGlobal(ifMatch(c, "file"), c.var.body.body)),
    )
    .get("/skills", (c) => c.json(store.skills()))
    .post("/skills", withBody(CreateSkillRequest), async (c) => {
      const { name, description, body } = c.var.body;
      return withEtag(c, store.createSkill(name, description, body), 201);
    })
    .get("/skills/:name", (c) => withEtag(c, store.skill(c.req.param("name"))))
    .put("/skills/:name", withBody(SaveDescribedFileRequest), async (c) => {
      const edit = c.var.body;
      return withEtag(c, store.saveSkill(c.req.param("name"), ifMatch(c, "file"), edit));
    })
    .delete("/skills/:name", (c) => {
      store.deleteSkill(c.req.param("name"));
      return c.body(null, 204);
    })
    .get("/styles", (c) => c.json(store.outputStyles()))
    .post("/styles", withBody(CreateOutputStyleRequest), async (c) =>
      withEtag(c, store.createOutputStyle(c.var.body), 201),
    )
    .put("/styles/active", withBody(SetActiveOutputStyleRequest), async (c) => {
      store.setActiveStyle(c.var.body.name);
      return c.body(null, 204);
    })
    .get("/styles/:id", (c) => withEtag(c, store.outputStyle(c.req.param("id"))))
    .put("/styles/:id", withBody(SaveDescribedFileRequest), async (c) => {
      const edit = c.var.body;
      return withEtag(c, store.saveOutputStyle(c.req.param("id"), ifMatch(c, "file"), edit));
    })
    .delete("/styles/:id", (c) => {
      store.deleteOutputStyle(c.req.param("id"));
      return c.body(null, 204);
    })
    .get("/skills/:name/files", (c) => c.json(store.skillFiles(c.req.param("name"))))
    .get("/skills/:name/file", pathQuery(), (c) => withEtag(c, store.skillFile(c.req.param("name"), c.var.query.path)))
    .put("/skills/:name/file", pathQuery(), withBody(SaveInstructionFileRequest), async (c) => {
      const [name, path] = [c.req.param("name"), c.var.query.path];
      return withEtag(c, store.saveSkillFile(name, path, ifMatch(c, "file"), c.var.body.body));
    });
};
