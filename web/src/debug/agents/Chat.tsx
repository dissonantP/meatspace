import { type acp, type ChatItem, type QuestionAnswer, withoutQuietToken } from "@meatspace/shared";
import { type FormEvent, useState } from "react";
import { sessionApi } from "../../agentApi";
import { errorText } from "../../api";
import { useSessionStream } from "../../sessionStream";
import { Question } from "./Question";

/** One session's chat: every item as it arrives, a prompt box, slash commands, cancel, and answers. */
export function Chat({ id }: { id: string }) {
  const [generation, setGeneration] = useState(0);
  const { session, items, commands } = useSessionStream(
    `/api/agents/sessions/${encodeURIComponent(id)}/events`,
    generation,
  );
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const actions = sessionApi(id);

  const run = (action: () => Promise<unknown>) => {
    setError(undefined);
    action().catch((e) => setError(errorText(e)));
  };

  function send(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      await actions.prompt(text);
      setText("");
    });
  }

  const answer = (requestId: string, optionId: string) => run(() => actions.answerPermission(requestId, optionId));
  const answerQuestion = (requestId: string, body: QuestionAnswer) =>
    run(() => actions.answerQuestion(requestId, body));
  const runCommand = (name: string, args: string) => run(() => actions.runCommand(name, args));
  const setMode = (modeId: string) => run(() => actions.setMode(modeId));
  // A prompt or command to a sleeping session wakes it first.
  const ready = session?.state === "idle" || session?.state === "asleep";

  return (
    <section>
      <h3>
        {session?.title ?? id} ({session?.state ?? "opening"})
      </h3>
      {session?.modes && (
        <label>
          Permission mode{" "}
          <select value={session.modes.currentModeId} onChange={(e) => setMode(e.target.value)}>
            {session.modes.availableModes.map((m) => (
              <option key={m.id} value={m.id} title={m.description ?? undefined}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {session?.state === "asleep" && (
        <p>
          Asleep{session.error ? `: wake failed: ${session.error}` : ""}{" "}
          <button type="button" onClick={() => run(actions.wake)}>
            Wake
          </button>
        </p>
      )}
      {session?.state === "dead" && (
        <p role="alert">
          Dead: {session.error}{" "}
          <button type="button" onClick={() => run(() => actions.wake().then(() => setGeneration((g) => g + 1)))}>
            Reopen
          </button>
        </p>
      )}
      <ol className="chat">
        {items.map(({ history, item }, index) => (
          // Items are only ever replaced in place, so the index is a stable key.
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: see above.
            key={index}
            className={history ? "history" : undefined}
            data-kind={item.kind}
            data-role={item.kind === "message" ? item.role : undefined}
          >
            <Item item={item} onAnswer={answer} onAnswerQuestion={answerQuestion} />
          </li>
        ))}
      </ol>
      <form onSubmit={send}>
        <textarea aria-label="Prompt" rows={3} cols={80} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" disabled={!text || !ready}>
          Send
        </button>
        <button type="button" disabled={session?.state !== "running"} onClick={() => run(actions.cancel)}>
          Cancel turn
        </button>
      </form>
      <Commands commands={commands} disabled={!ready} onRun={runCommand} />
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

/** The session's slash commands: pick one, add arguments, run it. */
function Commands({
  commands,
  disabled,
  onRun,
}: {
  commands: acp.AvailableCommand[];
  disabled: boolean;
  onRun: (name: string, args: string) => void;
}) {
  const [name, setName] = useState("");
  const [args, setArgs] = useState("");
  const command = commands.find((c) => c.name === name);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onRun(name, args);
        setArgs("");
      }}
    >
      <select aria-label="Command" value={name} onChange={(e) => setName(e.target.value)}>
        <option value="">Slash command ({commands.length})</option>
        {commands.map((c) => (
          <option key={c.name} value={c.name}>
            /{c.name}: {c.description}
          </option>
        ))}
      </select>{" "}
      <input
        aria-label="Arguments"
        placeholder={command?.input?.hint ?? "arguments"}
        value={args}
        onChange={(e) => setArgs(e.target.value)}
      />{" "}
      <button type="submit" disabled={disabled || !command}>
        Run
      </button>
    </form>
  );
}

function Item({
  item,
  onAnswer,
  onAnswerQuestion,
}: {
  item: ChatItem;
  onAnswer: (requestId: string, optionId: string) => void;
  onAnswerQuestion: (requestId: string, answer: QuestionAnswer) => void;
}) {
  switch (item.kind) {
    case "message":
      return (
        <div>
          <b>{item.role}:</b> <Content blocks={item.content} />
        </div>
      );
    case "tool_call":
      return (
        <div>
          <b>tool</b> {item.toolCall.title} [{item.toolCall.status ?? "pending"}]
          {item.toolCall.content?.map((c, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: tool output is replaced as a whole.
            <pre key={i}>
              {c.type === "content" && c.content.type === "text" ? c.content.text : JSON.stringify(c, null, 2)}
            </pre>
          ))}
        </div>
      );
    case "plan":
      return (
        <div>
          <b>plan</b>
          <ul>
            {item.plan.entries.map((e, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the plan is replaced as a whole.
              <li key={i}>
                [{e.status}] {e.content}
              </li>
            ))}
          </ul>
        </div>
      );
    case "permission":
      return (
        <div>
          <b>permission</b> {item.toolCall.title ?? item.toolCall.toolCallId}:{" "}
          {item.outcome
            ? item.outcome.outcome === "selected"
              ? `answered ${item.outcome.optionId}`
              : "cancelled"
            : item.options.map((o) => (
                <button key={o.optionId} type="button" onClick={() => onAnswer(item.requestId, o.optionId)}>
                  {o.name}
                </button>
              ))}
        </div>
      );
    case "question":
      return <Question item={item} onAnswer={(answer) => onAnswerQuestion(item.requestId, answer)} />;
    case "notice":
      return (
        <div>
          <b>{item.notice.severity}</b> {item.notice.title} {item.notice.description}
        </div>
      );
    case "error":
      return (
        <div role="alert">
          <b>error</b> {item.message}
        </div>
      );
  }
}

function Content({ blocks }: { blocks: acp.ContentBlock[] }) {
  return (
    <span style={{ whiteSpace: "pre-wrap" }}>
      {withoutQuietToken(blocks.map((b) => (b.type === "text" ? b.text : `[${b.type}]`)).join(""))}
    </span>
  );
}
