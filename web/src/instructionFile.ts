import { ABSENT_VERSION, InstructionFile, SkillFiles, SkillSummary } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { ApiError, api, errorText, postJson, putJson } from "./api";
import { useList } from "./useList";

/**
 * An instruction file's key: `global` (the global CLAUDE.md) or `skill/<name>/<path>`. Its API URL.
 */
export function instructionUrl(key: string) {
  if (key === "global") return "/api/instructions/global";
  const [, name = "", ...rest] = key.split("/");
  return `/api/instructions/skills/${encodeURIComponent(name)}/file?path=${encodeURIComponent(rest.join("/"))}`;
}

/** Frontmatter at the top of a markdown file, left out of its preview. */
export const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * One instruction file as plain text (so frontmatter and scripts are kept exactly), saved with the
 * version it was loaded at: an edit made on disk since is a conflict to resolve, never silently
 * overwritten.
 */
export function useInstructionFile(url: string) {
  const [file, setFile] = useState<InstructionFile>();
  const [text, setText] = useState("");
  const [status, setStatus] = useState<string>("Loading...");
  const [conflict, setConflict] = useState(false);

  const load = useCallback(async () => {
    setConflict(false);
    try {
      const f = InstructionFile.parse(await (await api(url)).json());
      setFile(f);
      setText(f.body);
      setStatus(f.version === ABSENT_VERSION ? "Not on disk yet; saving creates it" : "Saved");
    } catch (e) {
      setStatus(`Can't load: ${errorText(e)}`);
    }
  }, [url]);
  useEffect(() => void load(), [load]);

  const save = async (version: string) => {
    setStatus("Saving...");
    try {
      const f = InstructionFile.parse(await (await putJson(url, { body: text }, { "if-match": version })).json());
      setFile(f);
      setConflict(false);
      setStatus("Saved");
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        setConflict(true);
        setStatus("The file changed on disk since you loaded it.");
      } else setStatus(`Not saved: ${errorText(e)}`);
    }
  };
  /** Keeps these edits: takes the disk version as the one to replace, and saves. */
  const overwrite = async () => {
    try {
      await save(InstructionFile.parse(await (await api(url)).json()).version);
    } catch (e) {
      setStatus(`Not saved: ${errorText(e)}`);
    }
  };

  return {
    file,
    text,
    setText,
    status,
    conflict,
    dirty: !!file && text !== file.body,
    load,
    save: () => file && save(file.version),
    overwrite,
  };
}

const SKILLS_URL = "/api/instructions/skills";
export const skillUrl = (name: string) => `${SKILLS_URL}/${encodeURIComponent(name)}`;

const parseSkills = (body: unknown) => SkillSummary.array().parse(body);
/** The skills (undefined until they load), with `refresh` to reload them. */
export const useSkills = () => useList(SKILLS_URL, parseSkills);

/** A skill's files, by path inside it. */
export function useSkillFiles(name: string) {
  const [files, setFiles] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    api(`${skillUrl(name)}/files`)
      .then((res) => res.json())
      .then((body) => setFiles(SkillFiles.parse(body)))
      .catch((e) => setError(errorText(e)));
  }, [name]);
  return { files, error };
}

export const createSkill = (name: string, description: string, body = "") =>
  postJson(SKILLS_URL, { name, description, body });
export const deleteSkill = (name: string) => api(skillUrl(name), { method: "DELETE" });
