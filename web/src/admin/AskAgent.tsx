import { useState } from "react";
import { z } from "zod";
import { errorText, postJson } from "../api";
import { ErrorState } from "../ui/StatePatterns";
import "./sharing.css";

const Answer = z.object({ text: z.string() });

type Props = {
  /** What the button says. */
  label: string;
  /** What it says while the agent is at it. */
  busy?: string;
  /** Answers a POST of `body`. */
  url: string;
  body: unknown;
  disabled?: boolean;
} & (
  | {
      /** What an answer in words (`{ text }`, shown as plain text) is headed with. */
      heading: string;
      onAnswer?: never;
    }
  | {
      heading?: never;
      /** Takes any other answer, which it checks itself; what it throws is shown. The button stays. */
      onAnswer: (answer: unknown) => void;
    }
);

/** A button that asks an agent about what's on screen. An answer in words takes the button's place. */
export function AskAgent({ label, busy = "An agent is reading…", heading, url, body, disabled, onAnswer }: Props) {
  const [asked, setAsked] = useState<{ text?: string; error?: string; busy?: boolean }>({});
  const ask = () => {
    setAsked({ busy: true });
    postJson(url, body)
      .then(async (res) => {
        const answer: unknown = await res.json();
        if (!onAnswer) return setAsked(Answer.parse(answer));
        onAnswer(answer);
        setAsked({});
      })
      .catch((e) => setAsked({ error: errorText(e) }));
  };
  if (asked.text !== undefined)
    return (
      <section className="ms-share-reading" aria-label={heading}>
        <p className="ms-row-detail">{heading}</p>
        <p className="ms-dialog-text">{asked.text}</p>
      </section>
    );
  return (
    <>
      <button type="button" disabled={asked.busy || disabled} onClick={ask}>
        {asked.busy ? busy : label}
      </button>
      {asked.error && <ErrorState message={asked.error} />}
    </>
  );
}
