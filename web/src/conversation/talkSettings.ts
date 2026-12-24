import type { AgentSession } from "@meatspace/shared";
import { useState } from "react";
import { useStoredFlag } from "../ui/storedFlag";

const RATES = [0.8, 1, 1.2, 1.4, 1.7, 2];
const RATE_KEY = "meatspace.talk.rate";
const VOICE_KEY = "meatspace.talk.voice";

const storedRate = () => {
  const rate = Number(localStorage.getItem(RATE_KEY));
  return RATES.includes(rate) ? rate : 1;
};

/**
 * Conversation mode's own settings, kept for next time in this browser: whether messages go at low
 * effort (`fast`, only where the agent's model has it), and the voice and speed replies are read in.
 */
export function useTalkSettings(session?: AgentSession) {
  const [wanted, setWanted] = useStoredFlag("meatspace.talk.fast");
  const [rate, setRate] = useState(storedRate);
  const [voice, setVoice] = useState(() => localStorage.getItem(VOICE_KEY) ?? "");
  // Before there's an agent, what its model offers isn't known.
  const canFast = !session?.model || !!session.effort?.options.some((o) => o.value === "low");
  const step = (by: number) => {
    const next = RATES[RATES.indexOf(rate) + by];
    if (next === undefined) return undefined;
    return () => {
      localStorage.setItem(RATE_KEY, String(next));
      setRate(next);
    };
  };
  return {
    fast: wanted && canFast,
    canFast,
    toggleFast: () => setWanted(!wanted),
    rate,
    slower: step(-1),
    faster: step(1),
    voice,
    pickVoice: (next: string) => {
      localStorage.setItem(VOICE_KEY, next);
      setVoice(next);
    },
  };
}
