import type { MachineMoveStatus } from "@meatspace/shared";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "../api";
import { HostFolderBrowser } from "../folders/FolderBrowser";
import { FolderField } from "../folders/FolderField";
import { hostOf, isMeatspaceHost } from "../meatspaceHost";
import { MODELS, onSwitch, optionsWith, startModes } from "../roles";
import { SiteFolderBrowser } from "../site/SiteFolderBrowser";
import { siteFolderError } from "../site/site";
import { useAutosavedFile } from "../ui/autosave";
import { Dialog } from "../ui/Dialog";
import { Select, TextArea, TextField, withValue } from "../ui/Field";
import { InfoCard } from "../ui/InfoCard";
import { SaveStatus } from "../ui/SaveStatus";
import { SpaceColorField } from "../ui/SpaceColorField";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { HearField } from "./HearField";
import { MachineMoveDialog, MachineMoveProgress } from "./MachineMoveDialog";
import { moveStatus } from "./machineMove";
import { loadChoices, type NewSpaceChoices, useAgentOptions } from "./newSpace";
import { useSpaceLevel } from "./SpaceLevelField";
import {
  changesFrom,
  getSpace,
  missingFolder,
  type SettingsDraft,
  toSettingsDraft,
  updateSpace,
  validDraft,
} from "./spaceSettings";

const MOVE_STATUS_MS = 1000;

type Props = {
  spaceId: string;
  /** After each save, so the navigator, pins and breadcrumb show it. */
  onSaved: () => void;
  onClose: () => void;
};

const DESCRIPTION_INFO =
  "What the space is for, in a paragraph at most. Agents see it when they look for a space to message. Left empty, it's written automatically from the space's summaries; what you write here replaces that until you clear it.";

const PREAMBLE_INFO =
  "Context for the agent, sent with the first message you send the space, when its agent starts. It's used once and then cleared, so for a space with no agent yet, e.g. queued work.";

/** A space's settings, saved as you change them; the space and the choices load together. */
export function SpaceSettingsDialog({ spaceId, onSaved, onClose }: Props) {
  const [choices, setChoices] = useState<NewSpaceChoices | { error: string }>();
  const loadChoicesNow = () => {
    setChoices(undefined);
    loadChoices().then(setChoices, (e) => setChoices({ error: errorText(e) }));
  };
  useEffect(loadChoicesNow, []);
  const { file, draft, setDraft, loadError, state, reload, flush } = useAutosavedFile({
    load: () => getSpace(spaceId),
    save: async (d: SettingsDraft, saved) => {
      const space = await updateSpace(spaceId, changesFrom(d, toSettingsDraft(saved)));
      onSaved();
      return space;
    },
    toDraft: toSettingsDraft,
    valid: validDraft,
  });
  /** Which folder Browse is picking, if any. */
  const [browsing, setBrowsing] = useState<"folder" | "site">();
  /** The space's last move to another machine. */
  const [move, setMove] = useState<MachineMoveStatus>(null);
  /** The host a move is being offered to, or whether the last one is shown. */
  const [offer, setOffer] = useState<{ host: string } | "last">();
  const readMove = useCallback(() => void moveStatus(spaceId).then(setMove, () => {}), [spaceId]);
  useEffect(readMove, [readMove]);
  const moving = move?.state === "moving";
  const wasMoving = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when a move starts or ends
  useEffect(() => {
    // It has another host and folder now.
    if (wasMoving.current && move?.state === "done")
      void flush().finally(() => {
        reload();
        onSaved();
      });
    wasMoving.current = moving;
    if (!moving) return;
    const timer = setInterval(readMove, MOVE_STATUS_MS);
    return () => clearInterval(timer);
  }, [moving]);
  // A folder is on one host: another host starts from Auto.
  const startEmpty = (host: string) => draft && setDraft({ ...draft, host, folder: { kind: "auto" } });
  /** A space that has something says what becomes of it, and can take it along. */
  const chooseHost = (host: string) => {
    if (!file?.settings.folder?.path && !file?.agentId) return startEmpty(host);
    void flush().finally(() => setOffer({ host }));
  };
  const switchTo = (host: string) => {
    startEmpty(host);
    setOffer(undefined);
  };
  const from = hostOf(file?.settings);
  // Only a space on another machine can have a level of its own, and only there once it's saved as on it.
  const level = useSpaceLevel({
    spaceId,
    name: file?.name ?? "",
    host: file && draft?.host === from && !isMeatspaceHost(from) ? from : undefined,
  });
  const close = () => void flush().finally(onClose);
  const error = loadError ?? (choices && "error" in choices ? choices.error : undefined);

  return (
    <>
      <Dialog wide title={file?.name ?? "Space settings"} onClose={close} footer={<SaveStatus state={state} />}>
        {error ? (
          <ErrorState
            message={error}
            onRetry={() => {
              reload();
              loadChoicesNow();
            }}
          />
        ) : !draft || !choices || "error" in choices ? (
          <LoadingState />
        ) : (
          <Fields
            draft={draft}
            level={level.field}
            // What the server made of a change of host: the folder the space had there.
            folderPath={draft.folder?.path ?? (draft.host === from ? file?.settings.folder?.path : undefined)}
            onChange={setDraft}
            onHost={chooseHost}
            move={move}
            onMove={() => setOffer("last")}
            choices={choices}
            onBrowse={setBrowsing}
          />
        )}
      </Dialog>
      {level.confirm}
      {browsing === "folder" && draft && (
        <HostFolderBrowser
          host={draft.host}
          onChoose={(path) => {
            setDraft({ ...draft, folder: { kind: "existing", path } });
            setBrowsing(undefined);
          }}
          onClose={() => setBrowsing(undefined)}
        />
      )}
      {offer && offer !== "last" && file && (
        <MachineMoveDialog
          space={{ id: spaceId, name: file.name }}
          from={from}
          host={offer.host}
          folderThere={file.settings.folders?.[offer.host]?.path}
          onStartEmpty={() => switchTo(offer.host)}
          onStarted={(status) => {
            setMove(status);
            setOffer("last");
          }}
          onClose={() => setOffer(undefined)}
        />
      )}
      {offer === "last" && move && file && (
        <MachineMoveProgress
          name={file.name}
          status={move}
          onAgain={() => setOffer({ host: move.host })}
          onClose={() => setOffer(undefined)}
        />
      )}
      {/* The saved folder, the one the server lists, even while a changed one is being saved. */}
      {browsing === "site" && draft && file?.settings.folder?.path && (
        <SiteFolderBrowser
          space={{ id: spaceId, folder: file.settings.folder.path }}
          onChoose={(siteFolder) => {
            setDraft({ ...draft, siteFolder });
            setBrowsing(undefined);
          }}
          onClose={() => setBrowsing(undefined)}
        />
      )}
    </>
  );
}

const AGENT_INFO =
  "Switching starts a new conversation: the chat doesn't carry over, and your first message takes the space's summary with it.";

const SITE_INFO =
  "Where this space's agent builds its site: pages that show its work, with handlers behind them. It shows in the Site tab and at its permalink. Changing it points the site at another folder; nothing is moved.";

const moveLabel = ({ state, host }: NonNullable<MachineMoveStatus>) =>
  state === "moving" ? `Moving to ${host}` : state === "failed" ? `Couldn't move to ${host}` : "Show the old copy";

function Fields({
  draft,
  level,
  folderPath,
  onChange,
  onHost,
  move,
  onMove,
  choices,
  onBrowse,
}: {
  draft: SettingsDraft;
  /** What its agent may do there, for a space on another machine. */
  level: ReactNode;
  folderPath: string | undefined;
  onChange: (d: SettingsDraft) => void;
  onHost: (host: string) => void;
  move: MachineMoveStatus;
  /** Opens how the move goes, or went. */
  onMove: () => void;
  choices: NewSpaceChoices;
  onBrowse: (which: "folder" | "site") => void;
}) {
  const set = <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) =>
    onChange({ ...draft, [key]: value, ...(key === "agentCli" && onSwitch(String(value), draft.permissionMode)) });
  const agentOptions = useAgentOptions(draft.agentCli);
  const roles = withValue([{ value: "", label: "None" }, ...choices.roles], draft.role);
  return (
    <>
      <TextField
        label="Name"
        required
        value={draft.name}
        onChange={(e) => set("name", e.currentTarget.value)}
        invalid={!draft.name.trim()}
      />
      <SpaceColorField value={draft.color} onChange={(c) => set("color", c)} />
      <Select
        label="Agent"
        aside={<InfoCard label="Agent">{AGENT_INFO}</InfoCard>}
        options={agentOptions}
        value={draft.agentCli}
        onChange={(v) => set("agentCli", v)}
      />
      <Select label="Role" options={roles} value={draft.role} onChange={(v) => set("role", v)} />
      <Select
        label="Machine"
        options={withValue(choices.hosts, draft.host)}
        value={draft.host}
        onChange={(host) => host !== draft.host && onHost(host)}
      />
      {move && (
        <button type="button" className="ms-move-button" onClick={onMove}>
          {moveLabel(move)}
        </button>
      )}
      {level}
      <FolderField
        label="Folder"
        path={folderPath}
        placeholder={draft.folder?.kind === "existing" ? undefined : "Auto"}
        invalid={missingFolder(draft)}
        onCommit={(path) => set("folder", { kind: "existing", path })}
        onBrowse={() => onBrowse("folder")}
      />
      {draft.siteFolder !== undefined && (
        <FolderField
          label="Site folder"
          aside={<InfoCard label="Site folder">{SITE_INFO}</InfoCard>}
          path={draft.siteFolder}
          onCommit={(folder) => set("siteFolder", folder)}
          onBrowse={() => onBrowse("site")}
          error={siteFolderError(draft.siteFolder)}
        />
      )}
      <div className="ms-field-pair">
        <Select
          label="Permission mode"
          options={optionsWith(startModes(draft.agentCli), draft.permissionMode)}
          value={draft.permissionMode}
          onChange={(v) => set("permissionMode", v)}
        />
        {draft.agentCli !== "codex" && (
          <Select
            label="Model"
            options={optionsWith(MODELS, draft.model)}
            value={draft.model}
            onChange={(v) => set("model", v)}
          />
        )}
      </div>
      <HearField draft={draft} onChange={(h) => onChange({ ...draft, ...h })} />
      <TextArea
        label="Description"
        aside={<InfoCard label="Description">{DESCRIPTION_INFO}</InfoCard>}
        rows={4}
        value={draft.description}
        placeholder={draft.autoDescription}
        onChange={(e) => set("description", e.currentTarget.value)}
      />
      <TextArea
        label="First-prompt preamble"
        aside={<InfoCard label="First-prompt preamble">{PREAMBLE_INFO}</InfoCard>}
        rows={4}
        value={draft.preamble}
        onChange={(e) => set("preamble", e.currentTarget.value)}
      />
    </>
  );
}
