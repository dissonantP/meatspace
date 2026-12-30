import { useState } from "react";
import { z } from "zod";
import { errorText, postJson } from "../api";
import { ErrorState } from "../ui/StatePatterns";
import "./sharing.css";

const Answer = z.object({ text: z.string() });

type Props = {
  /** What the button says. */
  label: string;
  /** What the answer is headed with. */
  heading: string;
  /** Answers a POST of `body` with `{ text }`, plain text. */
  url: string;
  body: unknown;
};

/** A button that asks an agent about what's on screen, and its answer in its place. */
export function AskAgent({ label, heading, url, body }: Props) {
  const [asked, setAsked] = useState<{ text?: string; error?: string; busy?: boolean }>({});
  const ask = () => {
    setAsked({ busy: true });
    postJson(url, body)
      .then(async (res) => setAsked(Answer.parse(await res.json())))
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
      <button type="button" disabled={asked.busy} onClick={ask}>
        {asked.busy ? "An agent is reading…" : label}
      </button>
      {asked.error && <ErrorState message={asked.error} />}
    </>
  );
}
