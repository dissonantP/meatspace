import { useEffect, useRef, useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { api, postJson } from "../api";
import { Conversation, type Io, type Seen, type View } from "./controller";
import { blocked, chime, createRecorder, microphoneProblem } from "./recorder";
import { createSpeaker } from "./speech";
import { SAMPLE } from "./voices";

/** How often the server is looked for while the mode is open, to say when it's lost. */
const PING_MS = 4000;

const asleep = (byServer: boolean) =>
  `The screen may turn off: ${byServer ? "this page's server blocks keeping it on." : "this browser can't keep it on."}`;

/**
 * One conversation with a space's agent, over the chat as `seen`. `send` posts your message as the
 * composer does. It holds the screen awake, and says when the server can't be reached.
 */
export function useConversation(
  spaceId: string,
  seen: Seen,
  send: Io["send"],
  { rate, voice: picked }: { rate: number; voice: string },
) {
  const [view, setView] = useState<View>();
  const [lost, setLost] = useState(false);
  const conversation = useRef<Conversation>(undefined);
  const posting = useRef(send);
  const voice = useRef<ReturnType<typeof createSpeaker>>(undefined);
  posting.current = send;

  // Said as news, so it takes its turn with what's being read.
  const [losses, setLosses] = useState<Seen["news"]>([]);

  useEffect(() => {
    const speaker = createSpeaker();
    voice.current = speaker;
    const audio = new AudioContext();
    const recorder = createRecorder();
    speaker.unlock();
    void audio.resume();
    const agent = spaceAgentApi(spaceId);
    const made = new Conversation(
      {
        say: (text, started) => speaker.say(text, started),
        hush: () => speaker.stop(),
        chime: () => chime(audio),
        record: recorder.record,
        microphoneProblem,
        transcribe: async (pcm) => {
          const res = await api("/api/speech/transcribe", {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: pcm.buffer as ArrayBuffer,
          });
          return (await res.json()) as Awaited<ReturnType<Io["transcribe"]>>;
        },
        send: (text) => posting.current(text),
        timed: (timing) => void postJson("/api/speech/timings", { space: spaceId, ...timing }).catch(() => {}),
        answerPermission: agent.answerPermission,
        answerQuestion: agent.answerQuestion,
      },
      setView,
    );
    conversation.current = made;
    setView(made.view());
    void api("/api/speech/warm", { method: "POST" }).catch(() => {});

    let awake: WakeLockSentinel | undefined;
    let open = true;
    const stayAwake = () =>
      void navigator.wakeLock
        ?.request("screen")
        .then((lock) => {
          if (open) awake = lock;
          else void lock.release();
        })
        .catch(() => {});
    stayAwake();
    // Said once: the drive depends on knowing the screen may turn off.
    if (blocked("screen-wake-lock") || !navigator.wakeLock)
      setLosses((all) => [...all, { id: "wake", text: asleep(blocked("screen-wake-lock")) }]);
    // The lock goes with the page's visibility, and so may the microphone.
    const visibility = () => {
      made.hidden(document.hidden);
      if (!document.hidden) stayAwake();
    };
    document.addEventListener("visibilitychange", visibility);

    let misses = 0;
    let down = false;
    const ping = setInterval(async () => {
      const ok = await fetch("/api/health", { signal: AbortSignal.timeout(PING_MS) }).then(
        (r) => r.ok,
        () => false,
      );
      misses = ok ? 0 : misses + 1;
      if (misses < 2 && !ok) return;
      if (down === !ok) return;
      down = !ok;
      setLost(down);
    }, PING_MS);

    return () => {
      open = false;
      clearInterval(ping);
      document.removeEventListener("visibilitychange", visibility);
      void awake?.release();
      made.close();
      speaker.stop();
      void audio.close();
      recorder.close();
    };
  }, [spaceId]);

  // Before anything is said, since effects run in order.
  useEffect(() => voice.current?.setRate(rate), [rate]);
  useEffect(() => voice.current?.setVoice(picked), [picked]);

  const was = useRef(false);
  useEffect(() => {
    if (lost === was.current) return;
    was.current = lost;
    setLosses((all) => [...all, { id: `server ${all.length}`, text: lost ? "Connection lost." : "Connected again." }]);
  }, [lost]);

  useEffect(() => {
    conversation.current?.observe({ ...seen, stuck: seen.stuck || lost, news: [...seen.news, ...losses] });
  }, [seen, lost, losses]);

  /** Says a sample in the voice `id`, for trying it. */
  const tryVoice = (id: string) => {
    voice.current?.stop();
    voice.current?.setVoice(id);
    void voice.current?.say(SAMPLE);
  };
  /** Sets the conversation aside while its settings are open. */
  const park = (on: boolean) => {
    if (!on) voice.current?.stop();
    conversation.current?.park(on);
  };

  return { view, lost, conversation, tryVoice, park };
}
