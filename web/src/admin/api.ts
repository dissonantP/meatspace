import {
  ClaudeFolder,
  type CreateOutputStyleRequest,
  DescribedFile,
  OutputStyleList,
  type SaveDescribedFileRequest,
} from "@meatspace/shared";
import { useEffect, useState } from "react";
import { api, postJson, putJson } from "../api";
import { useList } from "../useList";

/**
 * Admin's calls for the Claude folder: skills and output styles (Markdown files with a name and
 * description, edited as their description and instructions), and where the folder is.
 */

export const styleUrl = (id: string) => `/api/instructions/styles/${encodeURIComponent(id)}`;

export const getDescribed = async (url: string) => DescribedFile.parse(await (await api(url)).json());

/** Saves over the version it was loaded at; a change on disk since is a 412. */
export const saveDescribed = async (url: string, version: string, edit: SaveDescribedFileRequest) =>
  DescribedFile.parse(await (await putJson(url, edit, { "if-match": version })).json());

export const deleteDescribed = (url: string) => api(url, { method: "DELETE" });

export const createStyle = (style: CreateOutputStyleRequest) => postJson("/api/instructions/styles", style);
export const setActiveStyle = (name: string) => putJson("/api/instructions/styles/active", { name });

const parseStyles = (body: unknown) => OutputStyleList.parse(body);
export const useStyleList = () => useList("/api/instructions/styles", parseStyles);

/** The Claude folder as it's shown (e.g. `~/.claude`), once it's loaded; it's only a caption. */
export function useClaudeFolder() {
  const [path, setPath] = useState<string>();
  useEffect(() => {
    api("/api/instructions/folder")
      .then((res) => res.json())
      .then(
        (body) => setPath(ClaudeFolder.parse(body).path),
        () => {},
      );
  }, []);
  return path;
}
