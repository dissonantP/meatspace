import type { acp } from "@meatspace/shared";
import type { KeyboardEvent } from "react";
import { PickerList, usePicker } from "../ui/Picker";
import { matchCommands, slashQuery } from "./slash";
import "./slash-picker.css";

/** Command descriptions can come HTML-escaped ("&lt;app&gt;"); this reads them as text. */
const asText = (s: string) => new DOMParser().parseFromString(s, "text/html").documentElement.textContent ?? s;

/**
 * The slash-command picker for the message `text`: open while a "/" starts it and nothing follows the
 * command, listing the agent's commands that match; the chosen one goes in through `insert`.
 */
export function useSlashPicker(text: string, commands: acp.AvailableCommand[], insert: (text: string) => void) {
  const query = slashQuery(text);
  const picker = usePicker(
    query === undefined ? undefined : text,
    query === undefined ? [] : matchCommands(commands, query),
    (c) => insert(`/${c.name} `),
  );
  return { ...picker, onKeyDown: (e: KeyboardEvent) => picker.onKeyDown(e.nativeEvent) };
}

export type SlashPickerState = ReturnType<typeof useSlashPicker>;

/** The matching commands over the composer, each its name and description. */
export function SlashPicker({ picker, listId }: { picker: SlashPickerState; listId: string }) {
  return (
    <PickerList
      picker={picker}
      listId={listId}
      label="Commands and skills"
      className="ms-slash"
      keyOf={(c) => c.name}
      render={(c) => ({
        title: `/${c.name}`,
        text: (
          <>
            <span className="ms-slash-name">/{c.name}</span>
            {c._meta?.workflow === true && <span className="ms-slash-mark">workflow</span>}
            {c.description && <span className="ms-slash-desc">{asText(c.description)}</span>}
          </>
        ),
      })}
    />
  );
}
