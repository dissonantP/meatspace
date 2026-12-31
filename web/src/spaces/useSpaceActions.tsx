import { HOME_SPACE_ID } from "@meatspace/shared";
import { useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { useAgentClis } from "../agentClis";
import type { NavigatorState } from "../navigator/useNavigator";
import { navigate } from "../route";
import type { MenuItem } from "../ui/Menu";
import { RenameDialog } from "../ui/RenameDialog";
import { AgentActionDialog } from "./AgentActionDialog";
import { DeleteSpaceDialog } from "./DeleteSpaceDialog";
import { DropMove } from "./DropMove";
import { MoveSpaceDialog } from "./MoveSpaceDialog";
import { NewSpaceForm } from "./NewSpaceForm";
import { needsYouItem } from "./needsYouItem";
import { SpaceColorPopover } from "./SpaceColorPopover";
import { SpaceSettingsDialog } from "./SpaceSettingsDialog";
import { updateSpace } from "./spaceSettings";
import type { Space, Spaces } from "./spaces";
import { TagsDialog } from "./TagsDialog";

/** A space's id and those of everything under it. */
const idsUnder = (spaces: Spaces, space: Space): string[] => [
  space.id,
  ...spaces.childrenOf(space.id).flatMap((child) => idsUnder(spaces, child)),
];

/**
 * What can be done to a space, wherever it shows: the ⋯ menu that navigator rows and the space
 * title share, and the dialogs those actions open (render `dialogs` once).
 */
export function useSpaceActions(spaces: Spaces, nav: Pick<NavigatorState, "mode" | "routeTo" | "expansion">) {
  // Finding the agent CLIs takes a moment: found now, the Agent field of settings and the new-space form has them at once.
  useAgentClis();
  /** The parent the new-space form is open with. */
  const [toMachine, setToMachine] = useState<{ space: Space; host: string }>();
  const [newSpaceIn, setNewSpaceIn] = useState<string>();
  /** The space the Move to… picker is open for. */
  const [moving, setMoving] = useState<Space>();
  /** The space the new-conversation confirmation is open for. */
  const [newConversationFor, setNewConversationFor] = useState<Space>();
  /** The space the restart confirmation is open for. */
  const [restartFor, setRestartFor] = useState<Space>();
  /** The space the delete confirmation is open for. */
  const [deleting, setDeleting] = useState<Space>();
  /** Whether it was asked for together with its environment. */
  const [withEnvironment, setWithEnvironment] = useState(false);
  /** The space the rename dialog is open for. */
  const [renaming, setRenaming] = useState<Space>();
  /** The space whose tags are being edited. */
  const [tagging, setTagging] = useState<Space>();
  /** The space whose settings are open. */
  const [settingsOf, setSettingsOf] = useState<string>();
  /** The space whose color popover is open, and the button it opens beside. */
  const [coloring, setColoring] = useState<{ space: Space; anchor: HTMLElement | null }>();

  const askDelete = (space: Space, environmentToo = false) => {
    setWithEnvironment(environmentToo);
    setDeleting(space);
  };

  const menuFor = (s: Space) => {
    const items: MenuItem[] = [
      { label: "New subspace", icon: "plus", onSelect: () => setNewSpaceIn(s.id) },
      { label: "Rename", icon: "rename", onSelect: () => setRenaming(s) },
      needsYouItem(s.needsYou, async (needsYou) => {
        await updateSpace(s.id, { settings: { needsYou } });
        void spaces.refresh();
      }),
      { label: "Tags…", icon: "tag", onSelect: () => setTagging(s) },
      { label: "Color…", icon: "palette", onSelect: (anchor) => setColoring({ space: s, anchor }) },
      { label: "Settings", icon: "sliders", onSelect: () => setSettingsOf(s.id) },
    ];
    if (s.agentId)
      items.push(
        { label: "New conversation", icon: "edit", onSelect: () => setNewConversationFor(s) },
        // Not mid-turn or waiting on you, which the server refuses.
        ...(s.state === "working" || s.state === "blocked"
          ? []
          : [{ label: "Restart agent", icon: "reset" as const, onSelect: () => setRestartFor(s) }]),
      );
    // Home can't be moved or deleted.
    if (s.id !== HOME_SPACE_ID)
      items.push(
        { label: "Move to…", icon: "move", onSelect: () => setMoving(s) },
        { label: "Delete", icon: "trash", danger: true, onSelect: () => askDelete(s) },
      );
    return items;
  };

  const newSpaceForm = newSpaceIn && (
    <NewSpaceForm
      spaces={spaces}
      parent={newSpaceIn}
      onClose={() => setNewSpaceIn(undefined)}
      onCreated={async ({ id }) => {
        // The navigator shows the new space under its parent.
        await spaces.refresh();
        setNewSpaceIn(undefined);
        navigate({ view: "space", space: id, nav: { mode: nav.mode } });
      }}
    />
  );

  const machineDialog = toMachine && (
    <DropMove
      key={`${toMachine.space.id}/${toMachine.host}`}
      space={toMachine.space}
      host={toMachine.host}
      onChanged={() => void spaces.refresh()}
      onClose={() => setToMachine(undefined)}
    />
  );

  const moveDialog = moving && (
    <MoveSpaceDialog
      key={moving.id}
      spaces={spaces}
      space={moving}
      onClose={() => setMoving(undefined)}
      onMoved={async () => {
        await spaces.refresh();
        setMoving(undefined);
      }}
    />
  );

  const deleteDialog = deleting && (
    <DeleteSpaceDialog
      key={deleting.id}
      space={deleting}
      within={idsUnder(spaces, deleting)}
      withEnvironment={withEnvironment}
      onClose={() => setDeleting(undefined)}
      onDeleted={() => {
        setDeleting(undefined);
        navigate(nav.routeTo(deleting.parent));
        void spaces.refresh();
      }}
    />
  );

  const newConversationDialog = newConversationFor && (
    <AgentActionDialog
      key={newConversationFor.id}
      title="Start a new conversation?"
      primary="New conversation"
      running="Starting…"
      run={() => spaceAgentApi(newConversationFor.id).newConversation()}
      onClose={() => setNewConversationFor(undefined)}
      onDone={() => {
        setNewConversationFor(undefined);
        void spaces.refresh();
      }}
    >
      {(newConversationFor.state === "working" || newConversationFor.state === "blocked") && (
        <div>Its current turn stops.</div>
      )}
    </AgentActionDialog>
  );

  // Loaded again from its transcript, the agent picks up CLAUDE.md, skills and settings as they are now.
  const restartDialog = restartFor && (
    <AgentActionDialog
      key={restartFor.id}
      title="Restart the agent?"
      primary="Restart"
      running="Restarting…"
      run={() => spaceAgentApi(restartFor.id).restart()}
      onClose={() => setRestartFor(undefined)}
      onDone={() => {
        setRestartFor(undefined);
        void spaces.refresh();
      }}
    >
      <div>It starts again with its current instructions and settings, and keeps the chat.</div>
    </AgentActionDialog>
  );

  const renameDialog = renaming && (
    <RenameDialog
      key={renaming.id}
      title={`Rename ${renaming.name}`}
      name={renaming.name}
      onRename={async (name) => {
        await updateSpace(renaming.id, { name });
        void spaces.refresh();
      }}
      onClose={() => setRenaming(undefined)}
    />
  );

  const settingsDialog = settingsOf && (
    <SpaceSettingsDialog
      key={settingsOf}
      spaceId={settingsOf}
      onSaved={() => void spaces.refresh()}
      onClose={() => setSettingsOf(undefined)}
    />
  );

  const colorDialog = coloring && (
    <SpaceColorPopover
      key={coloring.space.id}
      space={coloring.space}
      anchor={coloring.anchor}
      onSaved={() => void spaces.refresh()}
      onClose={() => setColoring(undefined)}
    />
  );

  const tagsDialog = tagging && (
    <TagsDialog
      key={tagging.id}
      space={tagging}
      known={spaces.tags}
      onSaved={() => void spaces.refresh()}
      onClose={() => setTagging(undefined)}
    />
  );

  const dialogs = (
    <>
      {tagsDialog}
      {colorDialog}
      {settingsDialog}
      {renameDialog}
      {newConversationDialog}
      {restartDialog}
      {newSpaceForm}
      {moveDialog}
      {machineDialog}
      {deleteDialog}
    </>
  );

  return {
    moveToMachine: (space: Space, host: string) => setToMachine({ space, host }),
    newSpace: setNewSpaceIn,
    deleteSpace: (space: Space) => askDelete(space, true),
    menuFor,
    dialogs,
  };
}

export type SpaceActions = ReturnType<typeof useSpaceActions>;
