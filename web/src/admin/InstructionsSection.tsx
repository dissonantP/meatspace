import { type OutputStyleSummary, SkillOverrides, type SkillSummary, type SkillVisibility } from "@meatspace/shared";
import { useState } from "react";
import { errorText, putJson } from "../api";
import { createSkill, deleteSkill, skillUrl, useSkills } from "../instructionFile";
import { idFrom } from "../roles";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { SelectControl, Switch } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { InfoCard } from "../ui/InfoCard";
import { Row } from "../ui/Row";
import { RowMark } from "../ui/RowMark";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { createStyle, deleteDescribed, setActiveStyle, styleUrl, useClaudeFolder, useStyleList } from "./api";
import { ClaudeMd } from "./ClaudeMd";
import { EditDescribed, NewDescribed } from "./DescribedDialog";
import { MachineInstructions } from "./MachineInstructions";
import { Panel } from "./Panel";

/** Admin › Instructions & skills: the files in the Claude folder that every agent reads. */
export function InstructionsSection() {
  const folder = useClaudeFolder();
  return (
    <>
      <ClaudeMd folder={folder} />
      <MachineInstructions />
      <Skills folder={folder} />
      <OutputStyles folder={folder} />
    </>
  );
}

/** A row's name, then its description muted after it. */
const described = (name: string, description?: string) =>
  description ? (
    <>
      {name} <span className="ms-row-detail">· {description}</span>
    </>
  ) : (
    name
  );

const OVERRIDES_URL = "/api/settings/skill-overrides";
const parseOverrides = (body: unknown) => SkillOverrides.parse(body);
/** "" is no override: the skill is as its own settings and Claude Code's defaults have it. */
const VISIBILITY = [
  { value: "", label: "Default" },
  { value: "on", label: "On" },
  { value: "name-only", label: "Name only" },
  { value: "user-invocable-only", label: "You only" },
  { value: "off", label: "Off" },
];

type Open<T> = { edit: T | "new" } | { remove: T };

function Skills({ folder }: { folder?: string }) {
  const { list, error, refresh } = useSkills();
  const overrides = useList(OVERRIDES_URL, parseOverrides);
  const [overrideError, setOverrideError] = useState<string>();
  const setVisibility = (name: string, value: string) => {
    setOverrideError(undefined);
    const visibility: SkillVisibility | null = value ? (value as SkillVisibility) : null;
    putJson(`${OVERRIDES_URL}/${name}`, { visibility }).then(overrides.refresh, (e) => setOverrideError(errorText(e)));
  };
  const [open, setOpen] = useState<Open<SkillSummary>>();
  const close = () => {
    setOpen(undefined);
    refresh();
  };
  const SKILL = {
    descriptionLabel: "When to use it",
    descriptionHint: "Agents read this to decide whether to load the skill.",
    descriptionRequired: true,
  };
  return (
    <>
      <Panel
        title="Skills"
        path={folder && `${folder}/skills/`}
        aside={
          <InfoCard label="Skills">
            The menu on a skill sets what agents are told of it. On: its name and description. Name only: no
            description. You only: nothing, until you type /name. Off: hidden. Default: as the skill says.
          </InfoCard>
        }
        about="Instructions an agent loads only when a task needs them."
      >
        <Listed list={list} error={error} refresh={refresh} empty="No skills">
          {(s) => (
            <Row
              key={s.name}
              icons={<span className="ms-icon" />}
              title={s.description ? `${s.name}: ${s.description}` : s.name}
              onOpen={() => setOpen({ edit: s })}
              actions={
                <span className={overrides.list?.[s.name] ? "ms-skill-vis" : "ms-skill-vis default"}>
                  <SelectControl
                    id={`skill-visibility-${s.name}`}
                    options={VISIBILITY}
                    value={overrides.list?.[s.name] ?? ""}
                    onChange={(v) => setVisibility(s.name, v)}
                  />
                </span>
              }
            >
              {described(s.name, s.description)}
            </Row>
          )}
        </Listed>
        {(overrideError ?? overrides.error) && <ErrorState message={overrideError ?? overrides.error ?? ""} />}
        <Row icons={<Icon name="plus" />} muted onOpen={() => setOpen({ edit: "new" })}>
          New skill
        </Row>
      </Panel>
      {open && "edit" in open && open.edit === "new" && (
        <NewDescribed
          title="New skill"
          namePattern="[a-z0-9]+(-[a-z0-9]+)*"
          nameHint="Lowercase with dashes, like release-notes."
          {...SKILL}
          create={(name, d) => createSkill(name, d.description, d.body)}
          onClose={close}
        />
      )}
      {open && "edit" in open && open.edit !== "new" && (
        <EditDescribed
          url={skillUrl(open.edit.name)}
          name={open.edit.name}
          {...SKILL}
          onDelete={() => open.edit !== "new" && setOpen({ remove: open.edit })}
          onClose={close}
        />
      )}
      {open && "remove" in open && (
        <ConfirmDelete
          name={open.remove.name}
          what="Its whole folder goes, with any other files in it."
          onDelete={async () => {
            await deleteSkill(open.remove.name);
            close();
          }}
          onClose={close}
        />
      )}
    </>
  );
}

function OutputStyles({ folder }: { folder?: string }) {
  const { list, error, refresh } = useStyleList();
  const [open, setOpen] = useState<Open<OutputStyleSummary>>();
  const [activeError, setActiveError] = useState<string>();
  // The style just made active, shown at once while the server saves it.
  const [activating, setActivating] = useState<string>();
  const close = () => {
    setOpen(undefined);
    setActiveError(undefined);
    refresh();
  };
  const active = activating ?? list?.active;
  const isActive = (s: OutputStyleSummary) => s.name.toLowerCase() === active?.toLowerCase();
  /** Makes it the active style, or with `on` false goes back to Default. */
  const activate = (s: OutputStyleSummary, on: boolean) => {
    const name = on ? s.name : "Default";
    setActiveError(undefined);
    setActivating(name);
    setActiveStyle(name)
      .then(refresh, (e) => setActiveError(errorText(e)))
      .finally(() => setActivating(undefined));
  };
  const activeSwitch = (s: OutputStyleSummary) => (
    <>
      <Switch label="Active" checked={isActive(s)} onChange={(on) => activate(s, on)} />
      {activeError && <ErrorState message={activeError} />}
    </>
  );
  const STYLE = { descriptionLabel: "Description" };
  const [makeActive, setMakeActive] = useState(false);

  return (
    <>
      <Panel
        title="Output styles"
        path={folder && `${folder}/output-styles/`}
        about="Each changes how Claude behaves and writes. Only one can be active."
      >
        <Listed list={list?.styles} error={error} refresh={refresh} empty="No output styles">
          {(s) => (
            <Row
              key={s.id}
              icons={
                s.error ? (
                  <Icon name="alert" label="Doesn't parse" />
                ) : (
                  <RowMark on={isActive(s)} glyph="check" label="Active" />
                )
              }
              title={s.description ? `${s.name}: ${s.description}` : s.name}
              onOpen={() => setOpen({ edit: s })}
            >
              {described(s.name, s.error ?? s.description)}
            </Row>
          )}
        </Listed>
        <Row icons={<Icon name="plus" />} muted onOpen={() => setOpen({ edit: "new" })}>
          New output style
        </Row>
      </Panel>
      {open && "edit" in open && open.edit === "new" && (
        <NewDescribed
          title="New output style"
          {...STYLE}
          create={async (name, d) => {
            await createStyle({ id: idFrom(name), name, ...d });
            if (makeActive) await setActiveStyle(name);
          }}
          onClose={() => {
            setMakeActive(false);
            close();
          }}
        >
          <Switch label="Active" checked={makeActive} onChange={setMakeActive} />
        </NewDescribed>
      )}
      {open && "edit" in open && open.edit !== "new" && open.edit.builtin && (
        <Dialog title={open.edit.name} narrow onClose={close}>
          <p className="ms-dialog-text">{open.edit.description}</p>
          {activeSwitch(open.edit)}
        </Dialog>
      )}
      {open && "edit" in open && open.edit !== "new" && !open.edit.builtin && (
        <EditDescribed
          url={styleUrl(open.edit.id)}
          name={open.edit.name}
          {...STYLE}
          onDelete={() => open.edit !== "new" && setOpen({ remove: open.edit })}
          onClose={close}
        >
          {activeSwitch(open.edit)}
        </EditDescribed>
      )}
      {open && "remove" in open && (
        <ConfirmDelete
          name={open.remove.name}
          onDelete={async () => {
            await deleteDescribed(styleUrl(open.remove.id));
            close();
          }}
          onClose={close}
        />
      )}
    </>
  );
}

/** A loaded list's rows, or its loading, error or empty state. */
function Listed<T>({
  list,
  error,
  refresh,
  empty,
  children,
}: {
  list?: T[];
  error?: string;
  refresh: () => void;
  empty: string;
  children: (item: T) => React.ReactNode;
}) {
  if (error) return <ErrorState message={error} onRetry={refresh} />;
  if (!list) return <LoadingState />;
  if (!list.length) return <EmptyState label={empty} />;
  return <>{list.map(children)}</>;
}
