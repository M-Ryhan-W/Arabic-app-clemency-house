/* The voice behind every Listen button: Google's AI voice, saved on the phone
   after the first play, with the phone's own voice as the backup. */
import { useSyncExternalStore } from "react";
import { Capacitor } from "@capacitor/core";
import { TextToSpeech } from "@capacitor-community/text-to-speech";
import { releaseSoundEffects } from "./audioContext";
import { supabase } from "./supabaseClient";

const RATE = 0.85; // a little slower, for learners
const MAX_WAIT_MS = 4000; // then the phone's own voice takes over
const MAX_CHARACTERS = 1000; // also set in scenario-chat
const STORE = "arabic-voice-v1";
const STORE_MAX = 500;

const memory = new Map();
const pending = new Map();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The older store held 40 phrases and had to be rewritten on every play.
try { localStorage.removeItem("tts_cache_v1"); } catch { /* storage is blocked */ }

// Browsers load their voices late, so ask early.
window.speechSynthesis?.getVoices();

// ---------- Saved audio ----------

const storeKey = (text) => `/arabic-voice/${encodeURIComponent(text)}`;

async function readSaved(text) {
  try {
    const saved = await (await caches.open(STORE)).match(storeKey(text));
    return saved ? await saved.text() : null;
  } catch {
    return null;
  }
}

async function save(text, audio) {
  try {
    const store = await caches.open(STORE);
    await store.put(storeKey(text), new Response(audio));
    const keys = await store.keys(); // oldest first
    await Promise.all(keys.slice(0, Math.max(0, keys.length - STORE_MAX)).map((key) => store.delete(key)));
  } catch { /* no room, or storage is blocked: it still plays */ }
}

export function rememberVoice(text, audio) {
  const key = text?.trim();
  if (!key || !audio || memory.get(key) === audio) return;
  memory.set(key, audio);
  save(key, audio);
}

async function fetchVoice(text, writeback) {
  const { data, error } = await supabase.functions.invoke("scenario-chat", {
    body: { action: "generate-tts", text, ...(writeback && { writeback }) },
  });
  if (error) throw error;
  const reply = typeof data === "string" ? JSON.parse(data) : data;
  if (!reply?.audioBase64) throw new Error("No audio returned");
  rememberVoice(text, reply.audioBase64);
  return reply.audioBase64;
}

function loadVoice(text, writeback) {
  if (memory.has(text)) return Promise.resolve(memory.get(text));
  if (!pending.has(text)) {
    const request = readSaved(text)
      .then((saved) => {
        if (!saved) return fetchVoice(text, writeback);
        memory.set(text, saved);
        return saved;
      })
      .finally(() => pending.delete(text));
    pending.set(text, request);
  }
  return pending.get(text);
}

/** Fetches a phrase ahead of time, so that it plays at once. */
export function prepareVoice(text, writeback) {
  const key = text?.trim();
  if (key) loadVoice(key, writeback).catch(() => {});
}

// ---------- Playing ----------

let current = null; // { text, status: "loading" | "playing" }
let requestId = 0;
let player = null;
let deviceIsSpeaking = false;
const listeners = new Set();

const setCurrent = (next) => {
  current = next;
  listeners.forEach((listener) => listener());
};

function silence() {
  player?.pause();
  player = null;
  if (!deviceIsSpeaking) return;
  deviceIsSpeaking = false;
  if (Capacitor.isNativePlatform()) TextToSpeech.stop().catch(() => {});
  else window.speechSynthesis?.cancel();
}

/** Resolves when the audio ends or is stopped; rejects if it can't play. */
function playAudio(audio) {
  return new Promise((resolve, reject) => {
    player = new Audio(`data:audio/mp3;base64,${audio}`);
    player.defaultPlaybackRate = RATE;
    player.playbackRate = RATE;
    player.onended = resolve;
    player.onpause = resolve;
    player.onerror = () => reject(new Error("The audio could not be played"));
    player.play().catch(reject);
  });
}

async function speakOnDevice(text, isStale) {
  await wait(70); // let the button's click sound finish
  if (isStale()) return;
  releaseSoundEffects();
  deviceIsSpeaking = true;

  if (Capacitor.isNativePlatform()) {
    for (const lang of ["ar-SA", "ar"]) {
      try {
        await TextToSpeech.speak({ text, lang, rate: RATE, volume: 1.0 });
        return;
      } catch (error) {
        if (isStale()) return;
        console.warn(`The phone's ${lang} voice failed:`, error?.message || error);
      }
    }
  }

  if (!window.speechSynthesis) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "ar-SA";
  utterance.rate = RATE;
  const voices = window.speechSynthesis.getVoices();
  utterance.voice = voices.find((voice) => voice.lang === "ar-SA") || voices.find((voice) => voice.lang.startsWith("ar")) || null;
  const ended = new Promise((resolve) => { utterance.onend = resolve; utterance.onerror = resolve; });
  window.speechSynthesis.speak(utterance);
  // Some browsers never report the end
  await Promise.race([ended, wait(3000 + text.length * 200)]);
}

/** Says a phrase. A newer tap always replaces the one before it. */
export async function speakArabic(phrase) {
  const text = phrase?.trim();
  if (!text) return;
  if (current?.text === text && current.status === "loading") return;

  silence();
  const id = ++requestId;
  const isStale = () => id !== requestId;
  setCurrent({ text, status: "loading" });
  try {
    if (text.length <= MAX_CHARACTERS) {
      try {
        const audio = await Promise.race([
          loadVoice(text),
          wait(MAX_WAIT_MS).then(() => { throw new Error("The voice took too long"); }),
        ]);
        if (isStale()) return;
        setCurrent({ text, status: "playing" });
        await playAudio(audio);
        return;
      } catch (error) {
        if (isStale()) return;
        console.warn("Using the phone's voice instead:", error?.message || error);
      }
    }
    setCurrent({ text, status: "playing" });
    await speakOnDevice(text, isStale);
  } finally {
    if (!isStale()) {
      deviceIsSpeaking = false;
      setCurrent(null);
    }
  }
}

/** Stops the voice, or only `phrase` if one is given. */
export function stopSpeaking(phrase) {
  if (phrase && current?.text !== phrase.trim()) return;
  requestId += 1;
  silence();
  if (current) setCurrent(null);
}

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** "loading", "playing" or null for this phrase. */
export function useSpeechStatus(phrase) {
  const speech = useSyncExternalStore(subscribe, () => current);
  return speech && speech.text === phrase?.trim() ? speech.status : null;
}
