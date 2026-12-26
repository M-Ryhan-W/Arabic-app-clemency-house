/* One microphone recording, from permission to finished audio. Everything that
   belongs to it (time limit, mic, screen lock) is released when it ends, so an
   old recording can never stop a new one. */

const MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
// People often tap stop while saying the last word.
const TAIL_MS = 300;
const SILENCE_LEVEL = 0.01;

const toBase64 = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

// Judged on the loudest moment, not the average: a short answer with pauses
// around it, or a quiet phone microphone, is still an answer.
async function isSilent(blob) {
  if (blob.size < 100) return true;
  const context = new (window.AudioContext || window.webkitAudioContext)();
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer());
    const samples = audio.getChannelData(0);
    const windowSize = Math.max(1, Math.round(audio.sampleRate / 10));
    for (let start = 0; start < samples.length; start += windowSize) {
      const end = Math.min(start + windowSize, samples.length);
      let sum = 0;
      for (let i = start; i < end; i++) sum += samples[i] * samples[i];
      if (Math.sqrt(sum / (end - start)) >= SILENCE_LEVEL) return false;
    }
    return true;
  } catch (error) {
    console.warn("Could not check the recording volume:", error);
    return false;
  } finally {
    context.close();
  }
}

/**
 * Starts recording. Resolves once the microphone is live.
 * onStopping: recording has ended (tapped, time limit, or the phone took the mic).
 * onFinished: the audio is ready. Neither is called after cancel().
 */
export async function startRecorder({ maxSeconds, onStopping, onFinished }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const releaseMic = () => stream.getTracks().forEach((track) => track.stop());

  let recorder;
  try {
    const mimeType = MIME_TYPES.find((type) => MediaRecorder.isTypeSupported?.(type));
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  } catch (error) {
    releaseMic();
    throw error;
  }

  const chunks = [];
  let ending = false;
  let released = false;
  let cancelled = false;
  let limitTimer = null;
  let screenLock = null;

  const markEnding = () => {
    if (ending) return;
    ending = true;
    clearTimeout(limitTimer);
    if (!cancelled) onStopping();
  };
  const stop = () => {
    if (ending) return;
    markEnding();
    setTimeout(() => { if (recorder.state !== "inactive") recorder.stop(); }, TAIL_MS);
  };
  // Android cuts the microphone when the app is hidden, so keep what was said.
  const onVisibility = () => { if (document.visibilityState === "hidden") stop(); };
  const release = () => {
    released = true;
    clearTimeout(limitTimer);
    document.removeEventListener("visibilitychange", onVisibility);
    releaseMic();
    screenLock?.release().catch(() => {});
  };

  recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
  recorder.onstop = async () => {
    markEnding();
    release();
    if (cancelled) return;
    const mimeType = (recorder.mimeType || "audio/webm").split(";")[0];
    const blob = new Blob(chunks, { type: mimeType });
    const silent = await isSilent(blob);
    const base64 = silent ? "" : await toBase64(blob).catch(() => "");
    if (!cancelled) onFinished({ base64, mimeType, silent });
  };

  try {
    recorder.start(); // no timeslice: one buffer keeps the WebM timestamps correct
  } catch (error) {
    release();
    throw error;
  }
  limitTimer = setTimeout(stop, maxSeconds * 1000);
  document.addEventListener("visibilitychange", onVisibility);
  // A phone that goes to sleep mid-answer also cuts the microphone.
  navigator.wakeLock?.request("screen").then((lock) => {
    if (released) lock.release().catch(() => {});
    else screenLock = lock;
  }).catch(() => {});

  return {
    stop,
    cancel() {
      cancelled = true;
      if (recorder.state !== "inactive") recorder.stop();
      release();
    },
  };
}

export function microphoneErrorMessage(error) {
  const detail = `${error?.name || ""} ${error?.message || ""}`;
  if (/NotAllowed|PermissionDenied/.test(detail)) return "Microphone access is off. Turn it on for this app in your phone's settings, then try again.";
  if (/NotFound/.test(detail)) return "No microphone found on this device.";
  if (/NotReadable|TrackStart/.test(detail)) return "Another app is using the microphone. Close it, then try again.";
  return "The microphone didn't start. Please try again.";
}
