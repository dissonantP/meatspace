import { type AgentSession, type acp, commandOf } from "@meatspace/shared";
import { type ClipboardEvent, type ReactNode, useId, useRef, useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { useWorkflowCommands } from "../flows/commands";
import { type DraftStore, useDraftText } from "../replies/draft";
import { Glyph, IconButton } from "../ui/Icon";
import { usePhone } from "../ui/phone";
import { ErrorState } from "../ui/StatePatterns";
import { AgentChips, HeldMode } from "./AgentChips";
import { AttachedFiles } from "./AttachedFiles";
import { withAttachments } from "./attachments";
import { BriefingChip, BriefingDialog, usePendingBriefing } from "./BriefingChip";
import { ContextMeter } from "./ContextMeter";
import { useComposerFocus } from "./composerFocus";
import { saveDraftText, useKeptDraft } from "./drafts";
import { MessageBox } from "./MessageBox";
import { SlashPicker, useSlashPicker } from "./SlashPicker";
import { isClearCommand } from "./slash";
import type { Attachments } from "./useAttachments";
import "./composer.css";

type Props = {
  spaceId: string;
  /** The box's text. */
  draft: DraftStore;
  /** The space's name, for the placeholder. */
  name: string;
  /** The agent is taking a turn: Stop shows beside Send. */
  busy: boolean;
  /** The space's agent, once it has one: its mode and model show as chips. */
  session?: AgentSession;
  /** The agent's slash commands and skills, for the picker "/" opens. */
  commands: acp.AvailableCommand[];
  /** The agent is on another machine, where the user's workflows don't run. */
  remote: boolean;
  /** The files attached to the message (Chat's, so a drop anywhere in it attaches). */
  attachments: Attachments;
  /** Off while the agent can't take a message: it crashed, or is restarting. */
  disabled?: boolean;
  /** A message was sent; the first one starts the space's agent. */
  onSent: () => void;
  /** A message is on its way to the agent (its briefing is written first), or failed to send. */
  onSending: (sending: boolean) => void;
  /** Shows the message in the chat at once and posts it; rejects if the post fails. */
  onSend: (message: string, post: () => Promise<Response>) => Promise<void>;
  /** Opens conversation mode, where speech recognition is installed. */
  onTalk?: () => void;
  /** What shows above the box: what waits for the agent. */
  children?: ReactNode;
};

/**
 * The message box under the chat. Enter sends on a desktop (Shift-Enter adds a line) and adds a line on a touch screen, Ctrl/Cmd-Enter sends on both; while the agent works,
 * the message waits in its queue. A "/" at the start opens the slash-command picker. Files come
 * from the paperclip or a paste, and show as removable chips over the text until it's sent, under
 * the chip for the briefing that goes with it (unless it's a slash command), which you can skip. One row
 * holds the paperclip, the text, the agent's mode and model chips, and Send, with Stop before it
 * while the agent works.
 */
export function Composer({
  spaceId,
  draft,
  name,
  busy,
  session,
  commands: agentCommands,
  remote,
  attachments,
  disabled = false,
  onSent,
  onSending,
  onSend,
  onTalk,
  children,
}: Props) {
  // The unsent text is kept per space, so it survives switching away, closing the tab or a restart.
  const text = useDraftText(draft);
  const setText = draft.set;
  useKeptDraft(text, (t) => saveDraftText(spaceId, t));
  // A phone has no room for the name (in the title right above) or the chips' choices.
  const phone = usePhone();
  const autoFocus = useComposerFocus();
  const commands = useWorkflowCommands(agentCommands, remote, text.startsWith("/"));
  const picker = useSlashPicker(text, commands, setText);
  const listId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string>();
  const pending = usePendingBriefing(spaceId, session?.id);
  const [skipBriefing, setSkipBriefing] = useState(false);
  const briefing = !commandOf(text, commands) && pending.briefing;
  const [showBriefing, setShowBriefing] = useState(false);
  const agent = spaceAgentApi(spaceId);
  const { files } = attachments;
  const empty = !text.trim() && !files.length;
  const shown = error ?? attachments.error;

  // Typing /clear does what the ⋯ menu's "New conversation" does, asking first while the agent works.
  const clear = async () => {
    if (busy && !confirm("Start a new conversation? Its current turn stops.")) return;
    setError(undefined);
    try {
      await agent.newConversation();
      setText("");
      onSent();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const send = async () => {
    if (empty || attachments.uploading || disabled) return;
    if (!files.length && isClearCommand(text)) return void clear();
    const sent = files;
    const message = withAttachments(
      text,
      sent.flatMap((f) => f.path ?? []),
    );
    setText("");
    setError(undefined);
    attachments.clearError();
    onSending(true);
    try {
      await onSend(message, () => agent.prompt(message, { skipBriefing: !!briefing && skipBriefing }));
      attachments.sent(sent);
      setSkipBriefing(false);
      void pending.refresh();
      onSent();
    } catch {
      // The chat shows it failed, with Retry; the box keeps what you wrote, unless you've started another message meanwhile.
      setText((now) => now || text);
      onSending(false);
    }
  };

  const stop = async () => {
    setError(undefined);
    await agent.cancel().catch((e) => setError(errorText(e)));
  };

  const paste = (e: ClipboardEvent) => {
    const pasted = [...e.clipboardData.files];
    if (!pasted.length) return;
    e.preventDefault();
    attachments.attach(pasted);
  };

  return (
    <div className="ms-composer">
      {children}
      {shown && <ErrorState message={shown} />}
      <SlashPicker picker={picker} listId={listId} />
      <MessageBox
        label="Message"
        placeholder={phone ? "Message" : `Message ${name}…`}
        value={text}
        onChange={setText}
        onSubmit={() => void send()}
        onKey={picker.onKeyDown}
        onPaste={paste}
        disabled={disabled}
        autoFocus={autoFocus}
        kept
        textarea={{
          "aria-controls": picker.matches.length ? listId : undefined,
          "aria-activedescendant": picker.matches.length ? `${listId}-${picker.active}` : undefined,
        }}
        above={
          <>
            {briefing && (
              <BriefingChip
                briefing={briefing}
                skipped={skipBriefing}
                onSkip={setSkipBriefing}
                onShow={() => setShowBriefing(true)}
              />
            )}
            <AttachedFiles attachments={attachments} />
            <HeldMode session={session} />
          </>
        }
        start={
          <>
            <IconButton
              name="clip"
              label="Attach files"
              className="ghost"
              disabled={disabled}
              onClick={() => fileInput.current?.click()}
            />
            {onTalk && (
              <IconButton
                name="talk"
                label="Conversation mode"
                className="ghost"
                disabled={disabled}
                onClick={onTalk}
              />
            )}
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                attachments.attach([...(e.currentTarget.files ?? [])]);
                e.currentTarget.value = "";
              }}
            />
          </>
        }
      >
        <AgentChips spaceId={spaceId} session={session} disabled={disabled} compact={phone} onError={setError} />
        <ContextMeter context={session?.context} />
        {busy && (
          <button type="button" className="danger ms-composer-stop" onClick={() => void stop()}>
            <Glyph name="stop" />
            Stop
          </button>
        )}
        <IconButton
          name="send"
          label="Send"
          className="primary"
          type="submit"
          disabled={empty || attachments.uploading || disabled}
        />
      </MessageBox>
      {/* Outside the message box: a dialog's form can't sit inside another. */}
      {showBriefing && <BriefingDialog spaceId={spaceId} onClose={() => setShowBriefing(false)} />}
    </div>
  );
}
