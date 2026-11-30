import { type FormEvent, useEffect, useState } from "react";
import { errorText } from "../../api";
import {
  createSkill,
  deleteSkill,
  FRONTMATTER,
  instructionUrl,
  useInstructionFile,
  useSkillFiles,
  useSkills,
} from "../../instructionFile";
import { MarkdownEditor } from "../../MarkdownEditor";

/**
 * The open file lives in the URL hash, so a reload comes back to it and other views can link to
 * one: `global` or `skill/<name>/<path>`.
 */
const HASH = "#instructions=";
export const openInstruction = () =>
  location.hash.startsWith(HASH) ? decodeURIComponent(location.hash.slice(HASH.length)) : undefined;
export const instructionHref = (key: string) => HASH + encodeURIComponent(key);

/** The global CLAUDE.md and skills, each file edited as text. */
export function Instructions() {
  const [open, setOpen] = useState(openInstruction);
  const { list: skills = [], error: listError, refresh } = useSkills();
  const [skill, setSkill] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    const onHash = () => setOpen(openInstruction());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const show = (key: string) => {
    location.hash = instructionHref(key);
  };

  // A skill file opened from the hash shows its skill's files too.
  useEffect(() => {
    if (open?.startsWith("skill/")) setSkill(open.split("/")[1]);
  }, [open]);

  const remove = async (name: string) => {
    if (!confirm(`Delete the skill "${name}" and every file in it?`)) return;
    setError(undefined);
    try {
      await deleteSkill(name);
      setSkill(undefined);
      if (open?.startsWith(`skill/${name}/`)) history.replaceState(null, "", location.pathname + location.search);
      setOpen(openInstruction());
    } catch (e) {
      setError(errorText(e));
    }
    await refresh();
  };

  return (
    <div className="debug-split">
      <div className="debug-tree">
        {(error ?? listError) && <p role="alert">{error ?? listError}</p>}
        <ul>
          <li>
            <button type="button" aria-current={open === "global" || undefined} onClick={() => show("global")}>
              Global CLAUDE.md
            </button>
          </li>
        </ul>
        <h4>Skills</h4>
        <ul>
          {skills.map((s) => (
            <li key={s.name}>
              <button
                type="button"
                aria-current={skill === s.name || undefined}
                title={s.description}
                onClick={() => setSkill(skill === s.name ? undefined : s.name)}
              >
                {s.name}
              </button>
              {skill === s.name && (
                <SkillFileList name={s.name} open={open} show={show} remove={() => void remove(s.name)} />
              )}
            </li>
          ))}
        </ul>
        <NewSkill
          created={async (name) => {
            await refresh();
            setSkill(name);
            show(`skill/${name}/SKILL.md`);
          }}
        />
      </div>
      <div>{open && <FileEditor key={open} url={instructionUrl(open)} markdown={open.endsWith(".md")} />}</div>
    </div>
  );
}

function SkillFileList({
  name,
  open,
  show,
  remove,
}: {
  name: string;
  open: string | undefined;
  show: (key: string) => void;
  remove: () => void;
}) {
  const { files, error } = useSkillFiles(name);
  return (
    <ul>
      {error && <li role="alert">{error}</li>}
      {files.map((f) => (
        <li key={f}>
          <button
            type="button"
            aria-current={open === `skill/${name}/${f}` || undefined}
            onClick={() => show(`skill/${name}/${f}`)}
          >
            {f}
          </button>
        </li>
      ))}
      <li>
        <button type="button" onClick={remove}>
          Delete skill
        </button>
      </li>
    </ul>
  );
}

function NewSkill({ created }: { created: (name: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string>();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(undefined);
    try {
      await createSkill(name, description);
      setName("");
      setDescription("");
      await created(name);
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)}>
      {error && <p role="alert">{error}</p>}
      <input
        aria-label="Skill name"
        placeholder="new-skill-name"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />{" "}
      <input
        aria-label="Description"
        placeholder="description"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />{" "}
      <button type="submit" disabled={!name || !description.trim()}>
        New skill
      </button>
    </form>
  );
}

/** One file as plain text, with a preview of a markdown file's body. */
function FileEditor({ url, markdown }: { url: string; markdown: boolean }) {
  const { file, text, setText, status, conflict, dirty, load, save, overwrite } = useInstructionFile(url);
  const [preview, setPreview] = useState(false);

  if (!file) return <p className="doc-status">{status}</p>;
  return (
    <div className="instruction-file">
      <p className="doc-status">
        <code>{file.path}</code>
      </p>
      <p className="doc-status" role={conflict ? "alert" : undefined}>
        {dirty && !conflict ? "Unsaved changes" : status}{" "}
        {conflict ? (
          <>
            <button type="button" onClick={() => void load()}>
              Load the disk version
            </button>{" "}
            <button type="button" onClick={() => void overwrite()}>
              Overwrite it with mine
            </button>
          </>
        ) : (
          <button type="button" disabled={!dirty} onClick={() => void save()}>
            Save
          </button>
        )}{" "}
        {markdown && (
          <button type="button" aria-pressed={preview} onClick={() => setPreview(!preview)}>
            Preview
          </button>
        )}
      </p>
      {preview ? (
        <MarkdownEditor key={text} initial={text.replace(FRONTMATTER, "")} readOnly onChange={() => {}} />
      ) : (
        <textarea aria-label="Contents" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
      )}
    </div>
  );
}
