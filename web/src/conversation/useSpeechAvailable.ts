import { useEffect, useState } from "react";
import { api } from "../api";

/** Whether this browser can record and speak, and the server can turn speech into text. */
export function useSpeechAvailable() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!window.speechSynthesis || !window.MediaRecorder || !navigator.mediaDevices) return;
    api("/api/speech")
      .then(async (res) => setAvailable(((await res.json()) as { available: boolean }).available))
      .catch(() => {});
  }, []);
  return available;
}
