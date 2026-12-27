import { useVoices } from "./voices";

type Props = {
  /** The chosen voice; empty for the device's own default. */
  voice: string;
  /** Picks a voice and says a sample in it. */
  onPick: (voice: string) => void;
  onDone: () => void;
  /** The last exchange's times. */
  times: string;
};

/** Conversation mode's set-up, for when you're parked: the voice replies are read in, tried by picking it. */
export function VoicePanel({ voice, onPick, onDone, times }: Props) {
  const voices = useVoices();
  // A voice that's gone is read in the default.
  const picked = voices.some((v) => v.id === voice) ? voice : "";
  return (
    <div className="ms-talk-panel">
      <fieldset className="ms-talk-voices">
        <legend className="sr-only">Voice</legend>
        {[{ id: "", label: "Device default" }, ...voices].map((v) => (
          <button key={v.id} type="button" aria-pressed={v.id === picked} onClick={() => onPick(v.id)}>
            {v.label}
          </button>
        ))}
      </fieldset>
      <p className="ms-talk-times">{times}</p>
      <button type="button" className="primary" onClick={onDone}>
        Done
      </button>
    </div>
  );
}
