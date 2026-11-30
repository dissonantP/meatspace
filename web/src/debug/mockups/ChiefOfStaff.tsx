import { type FormEvent, useState } from "react";
import { findNode, inbox, type MockNode } from "./fakeData";
import { Drill } from "./ItemView";

type Message = { from: "you" | "chief"; text: string; cards?: string[] };

const suggestions = [
  "What needs me?",
  "What's going on with meatspace?",
  "Start a builder on the board mockup",
  "Tagalog?",
];

/** Canned answers by keyword: this is a mockup, there's no agent behind it. */
function reply(text: string): Message {
  const t = text.toLowerCase();
  if (t.includes("start a builder")) {
    const what = text.replace(/.*start a builder( on)?/i, "").trim() || "that";
    return {
      from: "chief",
      text: `Started a builder on ${what}. It reports to the meatspace assistant; I'll tell you when it's done.`,
      cards: ["meatspace"],
    };
  }
  if (t.includes("meatspace"))
    return {
      from: "chief",
      text: "One builder is running the check; it's also waiting on you for a question and a sudo permission. The other builder merged build/010; the reviewer is idle.",
      cards: ["meatspace"],
    };
  if (t.includes("need") || t.includes("waiting"))
    return {
      from: "chief",
      text: `${inbox.filter((e) => e.kind === "question" || e.kind === "permission").length} things wait on you in meatspace, and the passport renewal has gone stale.`,
      cards: ["meatspace", "passport"],
    };
  if (t.includes("tagalog"))
    return {
      from: "chief",
      text: "The tutor is asleep; it printed lesson 42 this morning.",
      cards: ["lessons", "tagalog"],
    };
  return { from: "chief", text: `I can't answer that in a mockup. Try: ${suggestions.join(" · ")}` };
}

/** Concept 5: the site opens on a chat with one top agent; it answers with cards you drill into. */
export function ChiefOfStaff() {
  const [messages, setMessages] = useState<Message[]>([
    {
      from: "chief",
      text: "Morning. Two things wait on you in meatspace; everything else is quiet.",
      cards: ["meatspace"],
    },
  ]);
  const [draft, setDraft] = useState("");
  const [item, setItem] = useState<MockNode>();

  const send = (text: string) => {
    if (!text.trim()) return;
    setMessages((old) => [...old, { from: "you", text }, reply(text)]);
    setDraft("");
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send(draft);
  };

  return (
    <Drill
      item={item}
      open={setItem}
      close={() => setItem(undefined)}
      landing={
        <>
          <ul className="chat">
            {messages.map((m, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: messages are only ever appended
              <li key={i} data-role={m.from === "you" ? "user" : "agent"}>
                {m.text}
                {m.cards && (
                  <div className="mock-owns">
                    {m.cards.map((id) => {
                      const n = findNode(id);
                      return (
                        n && (
                          <button key={id} type="button" className="mock-chip" onClick={() => setItem(n)}>
                            {n.name} ›
                          </button>
                        )
                      );
                    })}
                  </div>
                )}
              </li>
            ))}
          </ul>
          <div className="mock-owns">
            {suggestions.map((s) => (
              <button key={s} type="button" className="mock-chip" onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
          <form onSubmit={submit}>
            <input
              className="mock-search"
              placeholder="Ask your chief of staff…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit">Send</button>
          </form>
        </>
      }
    />
  );
}
