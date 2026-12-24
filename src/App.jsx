import { useEffect, useLayoutEffect, useState, useRef, useMemo } from "react";
import AuthScreen from './components/AuthScreen';
import PrimaryNavigation from './components/PrimaryNavigation';
import ScenarioChat from "./ScenarioChat";
import PreBookLesson from "./PreBookLesson";
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from "./supabaseClient";
import { Leapfrog } from 'ldrs/react';
import 'ldrs/react/Leapfrog.css';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { Share } from '@capacitor/share';
import { StatusBar, Style } from '@capacitor/status-bar';
import { VoiceRecorder } from '@independo/capacitor-voice-recorder';
import {
  ActivityBadge, AudioPlayer, Badge, Button, CarouselActions, Dialog, IconButton, IconTile, ListRow, Loading,
  MicButton, PhraseCard, ProgressBar, Screen, ScreenHeader, SectionTitle, Segmented, StatTile, StatusMessage, TabHeader,
} from './components/ui';
import { Icon } from "@iconify/react";
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import "./App.css";

// Initialize status bar for edge-to-edge design
const initStatusBar = async () => {
  if (Capacitor.isNativePlatform()) {
    try {
      // Light status-bar text on the app's dark background.
      await StatusBar.setStyle({ style: Style.Dark });
      // Match the navy web surface on Android versions that support this API.
      await StatusBar.setBackgroundColor({ color: '#0D1B2A' });
    } catch (e) {
      console.log('StatusBar not available');
    }
  }
};

// Call on app start
initStatusBar();

// ===== UK TIMEZONE HELPERS =====
// All "daily" rotations and completion checks are anchored to Europe/London midnight,
// so BST vs GMT never causes 1 AM drift.
const UK_TZ = 'Europe/London';
const REAUTH_AFTER_UNOPENED_MS = 30 * 24 * 60 * 60 * 1000;
const LAST_APP_OPENED_STORAGE_KEY = 'ihya_last_app_opened_at';

function getUkDateString(date = new Date()) {
  // Returns YYYY-MM-DD for the given instant in UK local time.
  return new Intl.DateTimeFormat('en-CA', { timeZone: UK_TZ }).format(date);
}

function getUkDaysSince(startIso) {
  const startStr = getUkDateString(new Date(startIso));
  const todayStr = getUkDateString();
  const [y1, m1, d1] = startStr.split('-').map(Number);
  const [y2, m2, d2] = todayStr.split('-').map(Number);
  return Math.floor((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

function getCycleOffset(daysDiff, total) {
  if (!total) return 0;
  return ((daysDiff % total) + total) % total;
}

function getUkMidnightUtcIso(date = new Date()) {
  // Returns the UTC ISO string representing UK-local midnight of the given date's UK day.
  const [y, m, d] = getUkDateString(date).split('-').map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  const ukHour = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: UK_TZ, hour: '2-digit', hour12: false
  }).format(guess));
  return new Date(guess.getTime() - ukHour * 3600000).toISOString();
}

// ===== SOUND SYSTEM — Layered Feedback =====

// Shared AudioContext — reuse to avoid Android throttling
let _sharedAudioCtx = null;
const getAudioCtx = () => {
  if (!_sharedAudioCtx || _sharedAudioCtx.state === 'closed') {
    _sharedAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (_sharedAudioCtx.state === 'suspended') _sharedAudioCtx.resume();
  return _sharedAudioCtx;
};

// Debounce to prevent double-fire
let _lastClickTime = 0;

// Tap sound (existing bubbly pop — kept)
const playClickSound = () => {
  const now = Date.now();
  if (now - _lastClickTime < 80) return; // debounce 80ms
  _lastClickTime = now;
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(600, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(200, ctx.currentTime + 0.05);
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.06);
    osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.06);
  } catch (e) { }
};

// Selection sound (slightly higher pitch for quiz picks)
const playSelectSound = () => {
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(700, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(300, ctx.currentTime + 0.05);
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05);
    osc.start(); osc.stop(ctx.currentTime + 0.05);
  } catch (e) { }
};

// Success chime (rising C5 → E5 two-tone)
const playSuccessSound = () => {
  try {
    const ctx = getAudioCtx();
    const o1 = ctx.createOscillator(); const g1 = ctx.createGain();
    o1.connect(g1); g1.connect(ctx.destination);
    o1.frequency.value = 523; o1.type = 'sine';
    g1.gain.setValueAtTime(0.08, ctx.currentTime);
    g1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
    o1.start(ctx.currentTime); o1.stop(ctx.currentTime + 0.15);
    const o2 = ctx.createOscillator(); const g2 = ctx.createGain();
    o2.connect(g2); g2.connect(ctx.destination);
    o2.frequency.value = 659; o2.type = 'sine';
    g2.gain.setValueAtTime(0.08, ctx.currentTime + 0.08);
    g2.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
    o2.start(ctx.currentTime + 0.08); o2.stop(ctx.currentTime + 0.2);
  } catch (e) { }
};

// Error tone (descending low)
const playErrorSound = () => {
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator(); const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(250, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(150, ctx.currentTime + 0.1);
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.07, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.start(); osc.stop(ctx.currentTime + 0.12);
  } catch (e) { }
};

// Reward arpeggio (C5-E5-G5-C6 ascending sparkle)
const playRewardSound = () => {
  try {
    const ctx = getAudioCtx();
    [523, 659, 784, 1047].forEach((freq, i) => {
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.value = freq; osc.type = 'sine';
      const t = ctx.currentTime + i * 0.07;
      gain.gain.setValueAtTime(0.06, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
      osc.start(t); osc.stop(t + 0.15);
    });
  } catch (e) { }
};

const MAX_AUDIO_BASE64_LENGTH = 5 * 1024 * 1024; // ~3.75MB raw audio, reasonable max for speech
const COMMUNITY_RETENTION_DAYS = 7;
const COMMUNITY_PAGE_SIZE = 15;
const ANDROID_DOWNLOAD_URL = 'https://ihyaarabicapp.com/download';
const PRIVACY_POLICY_URL = 'https://ihyaarabicapp.com/privacy';

const activateWithKeyboard = (event) => {
  if (event.target !== event.currentTarget) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    event.currentTarget.click();
  }
};

// ===== HAPTIC + SOUND HELPERS =====

// Light tap (buttons, navigation)
const triggerHaptic = async () => {
  playClickSound();
  try { await Haptics.impact({ style: ImpactStyle.Light }); } catch (e) { }
};

// Haptic only — no audio click (used before TTS to avoid audio session conflict)
const triggerHapticOnly = async () => {
  try { await Haptics.impact({ style: ImpactStyle.Light }); } catch (e) { }
};

// Medium feedback (quiz selection)
const triggerSelectFeedback = async () => {
  playSelectSound();
  try { await Haptics.impact({ style: ImpactStyle.Medium }); } catch (e) { }
};

// Success feedback (correct answer)
const triggerSuccessFeedback = async () => {
  playSuccessSound();
  try { await Haptics.notification({ type: 'SUCCESS' }); } catch (e) { }
};

// Error feedback (wrong answer)
const triggerErrorFeedback = async () => {
  playErrorSound();
  try { await Haptics.notification({ type: 'ERROR' }); } catch (e) { }
};

// Heavy haptic (quiz finish, lesson complete)
const triggerHeavyHaptic = async () => {
  playRewardSound();
  try {
    await Haptics.impact({ style: ImpactStyle.Heavy });
    setTimeout(async () => {
      try { await Haptics.impact({ style: ImpactStyle.Heavy }); } catch (e) { }
    }, 100);
  } catch (e) { }
};

// ✅ TEXT-TO-SPEECH HELPER
let ttsVoices = [];

// Pre-load voices (they load asynchronously on many platforms)
if (typeof window !== 'undefined' && window.speechSynthesis) {
  const loadVoices = () => { ttsVoices = window.speechSynthesis.getVoices(); };
  loadVoices();
  window.speechSynthesis.onvoiceschanged = loadVoices;
}

const speakText = (text, lang = 'ar-SA') => {
  if (!text) return;
  const synth = window.speechSynthesis;
  if (!synth) return;

  synth.cancel();

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  utterance.volume = 1.0;

  // Arabic: slower rate + slightly lower pitch for more natural sound
  utterance.rate = 0.75;
  utterance.pitch = 1.0;

  // Pick the best Arabic voice — strongly prefer FEMALE voices
  const voices = synth.getVoices();
  const langPrefix = lang.split('-')[0];
  const langVoices = voices.filter(v => v.lang.startsWith(langPrefix));
  // Female name hints (common female Arabic TTS voice names)
  const femaleHints = ['female', 'laila', 'maryam', 'fatima', 'amira', 'zineb', 'samira', 'zeina', 'noura', 'hoda'];
  const maleHints = ['male', 'maged', 'tarik', 'mansour', 'ahmed'];
  // Filter out male voices first
  const nonMale = langVoices.filter(v => !maleHints.some(h => v.name.toLowerCase().includes(h)));
  // Find explicitly female
  const femaleVoice = langVoices.find(v => femaleHints.some(h => v.name.toLowerCase().includes(h)));
  // Google female preferred
  const googleFemale = nonMale.find(v => v.name.toLowerCase().includes('google'));
  utterance.voice = femaleVoice || googleFemale || nonMale[0] || langVoices[0] || null;

  synth.speak(utterance);
};

// Normalize Arabic text (remove tashkeel, normalize alef/ya/ta-marbuta)
const normalizeArabic = (s = "") =>
  s
    .replace(/[ًٌٍَُِّْ]/g, "") // remove tashkeel
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim();

// Compute word overlap similarity score (0-1)
const scoreSimilarity = (a, b) => {
  const A = new Set(a.split(" "));
  const B = new Set(b.split(" "));
  const common = [...A].filter(x => B.has(x)).length;
  return common / Math.max(A.size, B.size);
};

// One spoken line in a story. New lines scroll into view while the audio plays.
function DialogueLine({ line, showTranslation, follow }) {
  const row = useRef(null);
  const speaker = line.speakers;
  useEffect(() => {
    if (follow) row.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    // Only when the line first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={row} className={`dialogue-line ${speaker?.bubble_side === 'right' ? 'is-right' : ''}`}>
      <span className="ui-avatar" aria-hidden="true">
        {speaker?.avatar_url ? <img src={speaker.avatar_url} alt="" /> : speaker?.display_name_ar?.[0] || '؟'}
      </span>
      <div>
        {speaker?.display_name_ar && <small lang="ar">{speaker.display_name_ar}</small>}
        <div className="dialogue-bubble">
          <p dir="rtl" lang="ar">{line.text_ar}</p>
          {showTranslation && line.text_en && <p>{line.text_en}</p>}
        </div>
      </div>
    </div>
  );
}

// ============ SPLASH SCREEN COMPONENT ============
function SplashScreen() {
  return (
    <div className="startup-screen" role="status" aria-label="Opening Ihya Arabic">
      <img src="/clemency-icon.png" width="80" height="80" alt="" />
      <p>Opening your learning space…</p>
    </div>
  );
}

// Polyfill for navigator.mediaDevices (needed for non-HTTPS / non-localhost)
if (typeof navigator !== 'undefined') {
  if (navigator.mediaDevices === undefined) {
    navigator.mediaDevices = {};
  }
  if (navigator.mediaDevices.getUserMedia === undefined) {
    navigator.mediaDevices.getUserMedia = function (constraints) {
      const legacyGetUserMedia = navigator.webkitGetUserMedia || navigator.mozGetUserMedia;
      if (!legacyGetUserMedia) {
        return Promise.reject(new Error('Microphone access requires HTTPS or localhost. Please access via https:// or http://localhost'));
      }
      return new Promise((resolve, reject) => {
        legacyGetUserMedia.call(navigator, constraints, resolve, reject);
      });
    };
  }
}



// Compare two semver strings: returns -1 if a < b, 0 if equal, 1 if a > b
function compareSemver(a, b) {
  const pa = (a || '0.0.0').split('.').map(Number);
  const pb = (b || '0.0.0').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const na = pa[i] || 0, nb = pb[i] || 0;
    if (na < nb) return -1;
    if (na > nb) return 1;
  }
  return 0;
}

function App() {
  // ============ FORCE UPDATE STATE ============
  const [forceUpdate, setForceUpdate] = useState(null); // null = not checked yet / ok, { update_url } = blocked

  useEffect(() => {
    const checkVersion = async () => {
      // Only check on native (Android) — web uses a different strategy
      if (!Capacitor.isNativePlatform()) return;

      try {
        const info = await CapacitorApp.getInfo(); // { version: "1.0.0", build: "1", ... }
        const localVersion = info.version;

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);

        const res = await fetch(`${SUPABASE_URL}/functions/v1/app-metadata`, {
          signal: controller.signal,
          headers: { 'apikey': SUPABASE_ANON_KEY },
        });
        clearTimeout(timeout);

        if (!res.ok) return; // If endpoint fails, let the app proceed

        const metadata = await res.json();
        const minVersion = metadata.android?.minimum_required_version;
        const updateUrl = metadata.android?.update_url || ANDROID_DOWNLOAD_URL;

        if (minVersion && compareSemver(localVersion, minVersion) < 0) {
          setForceUpdate({ update_url: updateUrl });
          // Cache for offline fallback
          localStorage.setItem('force_update_metadata', JSON.stringify(metadata.android));
        } else {
          localStorage.removeItem('force_update_metadata');
        }
      } catch {
        // Network failure — check cached metadata as fallback
        try {
          const cached = JSON.parse(localStorage.getItem('force_update_metadata'));
          if (cached) {
            const info = await CapacitorApp.getInfo();
            if (compareSemver(info.version, cached.minimum_required_version) < 0) {
              setForceUpdate({ update_url: cached.update_url || ANDROID_DOWNLOAD_URL });
            }
          }
        } catch {}
      }
    };

    checkVersion();
  }, []);

  // ============ WEB STALENESS CHECK ============
  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    if (typeof __APP_BUILD_TIMESTAMP__ === 'undefined') return;

    const checkWebFreshness = async () => {
      try {
        const res = await fetch(`${SUPABASE_URL}/functions/v1/app-metadata`, {
          headers: { 'apikey': SUPABASE_ANON_KEY },
        });
        if (!res.ok) return;
        const metadata = await res.json();
        const serverBuild = metadata.web?.current_build;
        if (serverBuild && new Date(serverBuild) > new Date(__APP_BUILD_TIMESTAMP__)) {
          if (metadata.web?.force_reload) {
            window.location.reload();
          }
          // For non-forced updates, could show a banner — for now, just reload on force
        }
      } catch {}
    };

    // Check when tab regains focus
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') checkWebFreshness();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    // Also check every 10 minutes
    const interval = setInterval(checkWebFreshness, 10 * 60 * 1000);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearInterval(interval);
    };
  }, []);

  // ============ SPLASH SCREEN STATE ============
  const [showSplash, setShowSplash] = useState(true);
  const [activeTab, setActiveTab] = useState("home"); // "home" | "courses" | "speaking" | "profile"
  const [expandedStageId, setExpandedStageId] = useState(null); // which stage card is expanded

  const [stages, setStages] = useState([]);
  const [loadingStages, setLoadingStages] = useState(true);

  const [allLessons, setAllLessons] = useState([]); // all lessons (for progress)
  const [lessons, setLessons] = useState([]); // lessons for selected stage
  const [selectedStage, setSelectedStage] = useState(null);
  const [loadingLessons, setLoadingLessons] = useState(false);

  const [activeLesson, setActiveLesson] = useState(null);
  const [prebookItems, setPrebookItems] = useState([]);
  const [loadingPrebookItems, setLoadingPrebookItems] = useState(false);
  const [prebookLoadError, setPrebookLoadError] = useState('');

  // NEW: Dedicated Streaks Page state
  const [showStreaksPage, setShowStreaksPage] = useState(false);

  // ✅ DAILY GOAL STATE
  const [dailyGoalMinutes, setDailyGoalMinutes] = useState(20);
  const [showGoalPicker, setShowGoalPicker] = useState(false);
  const [dailySecondsSpent, setDailySecondsSpent] = useState(0);
  const [activeDatesHistory, setActiveDatesHistory] = useState([]);

  const [questions, setQuestions] = useState([]);
  const [loadingQuestions, setLoadingQuestions] = useState(false);

  // ✅ NEW: BLOCKS STATE
  const [lessonBlocks, setLessonBlocks] = useState([]);
  const [loadingBlocks, setLoadingBlocks] = useState(false);

  // ✅ NEW: SCROLL/REVEAL STATE
  const [currentAudioTime, setCurrentAudioTime] = useState(0);
  const [revealedCount, setRevealedCount] = useState(0);
  const [dialogueFinished, setDialogueFinished] = useState(false);
  const [showDialogueReview, setShowDialogueReview] = useState(false); // Shows all dialogue after 2s delay
  const blockRefs = useRef({});
  const convoScrollRef = useRef(null);
  const [autoFollow, setAutoFollow] = useState(true);
  const [showJumpToCurrent, setShowJumpToCurrent] = useState(false);

  // QUIZ STATE
  const [quizActive, setQuizActive] = useState(false);
  const [hasAnswered, setHasAnswered] = useState(false);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [hearts, setHearts] = useState(5);
  const [selectedOptionId, setSelectedOptionId] = useState(null);
  const [answerResult, setAnswerResult] = useState(null); // "correct" | "wrong" | null
  const [quizFinished, setQuizFinished] = useState(false);

  // Trigger heavy haptic when quiz finishes (success or failure)
  useEffect(() => {
    if (quizFinished) {
      triggerHeavyHaptic();
    }
  }, [quizFinished]);

  // LESSON FLOW STATE
  const [lessonPhase, setLessonPhase] = useState("lesson");
  // "lesson" -> "intro_grammar" -> "grammar" -> "intro_vocab" -> "vocab" -> "speaking" -> "intro_drills" -> "explain" -> "relisten" -> "pre_quiz"

  // VOCAB / EXPLANATION / GRAMMAR STATE
  const [vocabItems, setVocabItems] = useState([]);
  const [vocabIndex, setVocabIndex] = useState(0);
  const [explanations, setExplanations] = useState([]);
  const [explanationIndex, setExplanationIndex] = useState(0);
  const [grammarNotes, setGrammarNotes] = useState([]);
  const [grammarIndex, setGrammarIndex] = useState(0);
  const [speakingExercises, setSpeakingExercises] = useState([]);

  // SPEECH RECOGNITION STATE
  const [spokenText, setSpokenText] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [speechError, setSpeechError] = useState("");

  // VOICE RECORDING STATE
  const [isRecording, setIsRecording] = useState(false);
  const [recordedAudio, setRecordedAudio] = useState(null);
  const [speechFeedback, setSpeechFeedback] = useState(null); // "Good ✅" | "Almost 👍" | "Try again 🔁"
  const [isCheckingAnswer, setIsCheckingAnswer] = useState(false); // Show loading while checking speech
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const nativeRecorderActiveRef = useRef(false);
  const recordedAudioMimeRef = useRef('audio/webm');

  // AUDIO STATE
  const audioRef = useRef(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioCompleted, setAudioCompleted] = useState(false);
  const [dialogueAudioStarted, setDialogueAudioStarted] = useState(false);
  const [isDialogueSlow, setIsDialogueSlow] = useState(false);
  const [showDialogueTranslations, setShowDialogueTranslations] = useState(false);

  // PARAGRAPH PLAYBACK STATE
  const [playingParagraphId, setPlayingParagraphId] = useState(null);
  const [playingParagraphEnd, setPlayingParagraphEnd] = useState(null);
  const [clickedParagraphs, setClickedParagraphs] = useState(new Set());
  const [hideInstruction, setHideInstruction] = useState(false);
  const [isSlowSpeed, setIsSlowSpeed] = useState(false);
  const [showParagraphTranslations, setShowParagraphTranslations] = useState(false);
  const scenarioTtsCache = useRef({});
  // Persistent TTS cache (localStorage, LRU ~40 entries).
  // Survives app restarts so previously-played audio plays instantly
  // with zero network.
  const TTS_PERSIST_KEY = 'tts_cache_v1';
  const TTS_PERSIST_MAX = 40;
  const loadPersistTts = () => {
    try {
      const raw = localStorage.getItem(TTS_PERSIST_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch { return {}; }
  };
  const getPersistTts = (text) => {
    const c = loadPersistTts();
    const entry = c[text];
    if (!entry) return null;
    entry.t = Date.now();
    try { localStorage.setItem(TTS_PERSIST_KEY, JSON.stringify(c)); } catch {}
    return entry.a;
  };
  const setPersistTts = (text, audioBase64) => {
    try {
      const c = loadPersistTts();
      c[text] = { a: audioBase64, t: Date.now() };
      const keys = Object.keys(c);
      if (keys.length > TTS_PERSIST_MAX) {
        keys.sort((k1, k2) => c[k1].t - c[k2].t);
        keys.slice(0, keys.length - TTS_PERSIST_MAX).forEach(k => delete c[k]);
      }
      localStorage.setItem(TTS_PERSIST_KEY, JSON.stringify(c));
    } catch {
      // Quota exceeded — reset with just this one entry
      try { localStorage.setItem(TTS_PERSIST_KEY, JSON.stringify({ [text]: { a: audioBase64, t: Date.now() } })); } catch {}
    }
  };

  // AUTH STATE
  const [user, setUser] = useState(null);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authMode, setAuthMode] = useState("signin"); // "signin" | "signup"
  const [authError, setAuthError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [authForgotMode, setAuthForgotMode] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [newPasswordConfirm, setNewPasswordConfirm] = useState("");
  const [recoverySuccess, setRecoverySuccess] = useState(false);

  async function upsertTodayDailyStats(patch) {
    if (!user) return { error: null };
    const today = getUkDateString();
    return supabase.from('user_daily_stats').upsert({
      user_id: user.id,
      date: today,
      daily_goal_minutes: dailyGoalMinutes,
      total_minutes_spent: Math.floor(dailySecondsSpent / 60),
      ...patch,
    }, { onConflict: 'user_id,date' });
  }

  async function markPictureCompletedForToday() {
    setPictureCompleted(true);
    const { error } = await upsertTodayDailyStats({ picture_completed: true });
    if (error) console.error('Failed to mark picture complete:', JSON.stringify(error));
  }

  async function markScenarioCompletedForToday() {
    setScenarioCompleted(true);
    const { error } = await upsertTodayDailyStats({ scenario_completed: true });
    if (error) console.error('Failed to mark scenario complete:', JSON.stringify(error));
  }

  // Sync Daily Stats from Supabase on Login
  useEffect(() => {
    if (!user) return;
    try { localStorage.removeItem('picture_completed_date'); } catch {}
    const fetchDailyStats = async () => {
      const today = getUkDateString();
      const { data, error } = await supabase.from('user_daily_stats')
        .select('*')
        .eq('user_id', user.id)
        .eq('date', today)
        .single();

      if (data) {
        setDailyGoalMinutes(data.daily_goal_minutes);
        setDailySecondsSpent(data.total_minutes_spent * 60);
        setScenarioCompleted(Boolean(data.scenario_completed));
        setPictureCompleted(Boolean(data.picture_completed));
      } else if (error?.code === 'PGRST116') {
        // Not found, create it
        await supabase.from('user_daily_stats').insert({
          user_id: user.id,
          date: today,
          daily_goal_minutes: 20,
          picture_completed: false,
          scenario_completed: false,
        });
        setDailyGoalMinutes(20);
        setDailySecondsSpent(0);
        setScenarioCompleted(false);
        setPictureCompleted(false);
      } else if (error) {
        console.error('Failed to load daily stats:', JSON.stringify(error));
      }

      // Fetch all historical dates for the Streaks page
      const { data: historyData } = await supabase.from('user_daily_stats').select('date').eq('user_id', user.id);
      if (historyData) {
        setActiveDatesHistory(historyData.map(d => d.date));
      } else {
        setActiveDatesHistory([today]);
      }
    };
    fetchDailyStats();
  }, [user]);

  // ✅ TRACK TIME SPENT ON APP — ticks every 15 seconds
  useEffect(() => {
    if (!user) return;
    const interval = setInterval(() => {
      setDailySecondsSpent(prev => {
        const updated = prev + 15;
        // Sync to cloud every 60s
        if (updated % 60 === 0) {
          const mins = Math.floor(updated / 60);
          const today = getUkDateString();
          supabase.from('user_daily_stats').update({ total_minutes_spent: mins })
            .eq('user_id', user.id).eq('date', today)
            .then(({ error }) => { if (error) console.error('user_daily_stats sync failed:', JSON.stringify(error)); });
        }
        return updated;
      });
    }, 15000);
    return () => clearInterval(interval);
  }, [user]);

  // LESSON PROGRESS STATE
  const [lessonProgress, setLessonProgress] = useState([]); // [{lesson_id, hearts_left}, ...]
  const [audioProgress, setAudioProgress] = useState(0);

  // PROFILE MENU STATE
  const [showSignOutConfirm, setShowSignOutConfirm] = useState(false);

  // EXIT BOTTOM SHEET STATE
  const [showExitSheet, setShowExitSheet] = useState(false);

  // UNIFIED STATE REFS FOR ANDROID BACK HANDLER
  // "Back" is worked out on every render by getBackAction(); the Android and
  // browser listeners are registered once and read the latest one from here.
  const backActionRef = useRef(null);
  const canExitRef = useRef(false);
  const childBackRef = useRef(null); // set by ScenarioChat and PreBookLesson
  const ignorePopRef = useRef(false);
  const [, setBackTick] = useState(0);
  const postOpenedByTeacherRef = useRef(null); // tab to return to
  const lessonRequestRef = useRef(0);
  const pictureSessionRef = useRef(0);
  const dashboardScrollRef = useRef(0);

  // TRANSITION OVERLAY STATE
  const [transitioning, setTransitioning] = useState(false);
  const [transitionDirection, setTransitionDirection] = useState("forward"); // "forward" | "back"
  const transitionTimerRef = useRef(null);
  const transitionRequestRef = useRef(0);
  const [tabTransitionKey, setTabTransitionKey] = useState(0);
  const [tabDirection, setTabDirection] = useState('forward');
  const tabScrollPositions = useRef({});
  const restoreTabScroll = useRef(false);
  const tabOrder = { home: 0, courses: 1, community: 2, profile: 3 };
  const switchTab = (newTab) => {
    if (newTab === activeTab) return;
    tabScrollPositions.current[activeTab] = window.scrollY;
    restoreTabScroll.current = true;
    setTabDirection(tabOrder[newTab] > tabOrder[activeTab] ? 'forward' : 'back');
    setTabTransitionKey(k => k + 1);
    setActiveTab(newTab);
  };

  useLayoutEffect(() => {
    if (!restoreTabScroll.current) return;
    restoreTabScroll.current = false;
    window.scrollTo({ top: tabScrollPositions.current[activeTab] || 0, behavior: 'instant' });
  }, [activeTab]);

  // LESSON CONTENT CACHE (for preloading)
  const lessonContentCache = useRef(new Map()); // Map<lessonId, { questions, vocab, explanations, grammarNotes, speakingExercises, blocks }>

  // ✅ SPEAKING PRACTICE MODE STATE
  const [practiceMode, setPracticeMode] = useState(null); // null = selection, 'book' | 'speaking'
  const [speakingModes, setSpeakingModes] = useState([]);
  const [expandedSpeakingCard, setExpandedSpeakingCard] = useState(null); // 'repeat' | 'translate' | null
  const [loadingSpeakingModes, setLoadingSpeakingModes] = useState(false);
  const [selectedSpeakingMode, setSelectedSpeakingMode] = useState(null);
  const [speakingLessons, setSpeakingLessons] = useState([]);
  const [loadingSpeakingLessons, setLoadingSpeakingLessons] = useState(false);
  const [activeSpeakingLesson, setActiveSpeakingLesson] = useState(null);
  const [speakingLessonItems, setSpeakingLessonItems] = useState([]);
  const [currentSpeakingItemIndex, setCurrentSpeakingItemIndex] = useState(0);
  const [currentSpeakingModeType, setCurrentSpeakingModeType] = useState(null); // 'speaking_repeat' | 'speaking_translate'
  const [speakingItemCorrect, setSpeakingItemCorrect] = useState(false);
  const [speakingLessonComplete, setSpeakingLessonComplete] = useState(false);
  const [speakingLessonProgress, setSpeakingLessonProgress] = useState([]); // [{speaking_lesson_id}, ...]

  // ✅ COMMUNITY STATE
  const [userProfile, setUserProfile] = useState(null);
  const [userRoles, setUserRoles] = useState([]);
  const [showProfileSetup, setShowProfileSetup] = useState(false);
  const [profileSetupName, setProfileSetupName] = useState('');
  const [profileSetupAvatar, setProfileSetupAvatar] = useState('');
  const [communityView, setCommunityView] = useState('feed'); // 'feed' | 'exercise' | 'post_detail'
  const [dailyExercises, setDailyExercises] = useState(null);
  const [loadingExercises, setLoadingExercises] = useState(false);
  const [dailyExercisesError, setDailyExercisesError] = useState('');
  const [activeExerciseType, setActiveExerciseType] = useState(null); // 'read_aloud' | 'translate' | 'daily_question'
  const [activeExerciseIndex, setActiveExerciseIndex] = useState(null);
  const [communityPosts, setCommunityPosts] = useState([]);
  const [communityPostsFailed, setCommunityPostsFailed] = useState(false);
  const [loadingCommunityPosts, setLoadingCommunityPosts] = useState(false);
  const [loadingMoreCommunityPosts, setLoadingMoreCommunityPosts] = useState(false);
  const [communityHasMore, setCommunityHasMore] = useState(false);
  const [selectedPost, setSelectedPost] = useState(null);
  const [postCorrections, setPostCorrections] = useState([]);
  const [loadingCorrections, setLoadingCorrections] = useState(false);
  const [userCompletions, setUserCompletions] = useState({ read_aloud: 0, translate: 0, daily_question: 0 });
  const [communityInputMode, setCommunityInputMode] = useState('type'); // 'record' | 'type'
  const [communityTypedAnswer, setCommunityTypedAnswer] = useState('');
  const [submittingPost, setSubmittingPost] = useState(false);
  const [communityFilter, setCommunityFilter] = useState('all');
  const [correctionText, setCorrectionText] = useState('');
  const [submittingCorrection, setSubmittingCorrection] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportTarget, setReportTarget] = useState(null);
  const [reportReason, setReportReason] = useState('');
  const [confirmModal, setConfirmModal] = useState(null); // { title, message, variant, onConfirm }
  const [limitModal, setLimitModal] = useState(null); // { title, message }
  const [deletingCorrectionId, setDeletingCorrectionId] = useState(null);
  const [userReactions, setUserReactions] = useState({}); // { post_id: 'perfect', correction_id: 'upvote' }
  const [playingPostId, setPlayingPostId] = useState(null);
  const [comAudioProgress, setComAudioProgress] = useState(0);
  const [comAudioDuration, setComAudioDuration] = useState(0);
  const [comAudioTime, setComAudioTime] = useState(0);
  const communityAudioRef = useRef(null);
  const communityExerciseRef = useRef(false);
  const correctionRecordingRef = useRef(false);
  const [recordedAudioUrl, setRecordedAudioUrl] = useState(null);
  const previewAudioRef = useRef(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewProgress, setPreviewProgress] = useState(0);
  const [previewTime, setPreviewTime] = useState(0);
  const [previewDuration, setPreviewDuration] = useState(0);
  const previewDurationRef = useRef(0);
  const [showMyPosts, setShowMyPosts] = useState(false);
  const [showLeaderboard, setShowLeaderboard] = useState(false);
  const [myPosts, setMyPosts] = useState([]);
  const [loadingMyPosts, setLoadingMyPosts] = useState(false);
  const [deletingPostId, setDeletingPostId] = useState(null);
  const [showTeacherDashboard, setShowTeacherDashboard] = useState(false);
  const [teacherDashboardData, setTeacherDashboardData] = useState(null);
  const [loadingTeacherDashboard, setLoadingTeacherDashboard] = useState(false);
  const [teacherDashboardError, setTeacherDashboardError] = useState('');
  const [showTeacherStudentPosts, setShowTeacherStudentPosts] = useState(false);
  const [teacherSelectedStudent, setTeacherSelectedStudent] = useState(null);
  const [teacherStudentPosts, setTeacherStudentPosts] = useState([]);
  const [loadingTeacherStudentPosts, setLoadingTeacherStudentPosts] = useState(false);
  const [teacherStudentPostsError, setTeacherStudentPostsError] = useState('');
  const [expandedStudentId, setExpandedStudentId] = useState(null);
  const [teacherStudentsVisible, setTeacherStudentsVisible] = useState(50);
  const [showReportProblem, setShowReportProblem] = useState(false);
  const [reportProblemText, setReportProblemText] = useState("");
  const [reportProblemSubmitting, setReportProblemSubmitting] = useState(false);
  const [moderatingTargetKey, setModeratingTargetKey] = useState(null);
  const [recordingCountdown, setRecordingCountdown] = useState(null);
  const recordingTimerRef = useRef(null);
  const recordingIntervalRef = useRef(null);
  const recordingCancelledRef = useRef(false);
  const [completedPrompts, setCompletedPrompts] = useState(new Set());
  const [aiFeedbackLoading, setAiFeedbackLoading] = useState(new Set());
  const [infoToast, setInfoToast] = useState(null); // { message, icon }
  const infoToastTimerRef = useRef(null);
  const showInfoToast = (message, icon = 'solar:info-circle-bold') => {
    if (infoToastTimerRef.current) clearTimeout(infoToastTimerRef.current);
    setInfoToast(null);
    requestAnimationFrame(() => {
      setInfoToast({ message, icon });
      infoToastTimerRef.current = setTimeout(() => setInfoToast(null), 2500);
    });
  };

  // Detects rate-limit responses from Edge Functions (429 / { error: "daily_limit" })
  // or from the corrections trigger (Postgres error containing "daily_correction_limit_reached").
  // Returns true if a limit was hit and the modal was shown — callers should bail out.
  const handleRateLimitError = ({ data, error, fallbackTitle = 'Daily limit reached' } = {}) => {
    const dataMsg = (data && (data.error === 'daily_limit' || data.code === 429)) ? data.message : null;
    const errMsg = error?.message || '';
    const isPgLimit = /daily_correction_limit_reached/i.test(errMsg);
    const isCtxLimit = /\bstatus(?:Code)?\s*[:=]\s*429\b/i.test(JSON.stringify(error || {}));
    if (dataMsg) {
      setLimitModal({ title: fallbackTitle, message: dataMsg });
      return true;
    }
    if (isPgLimit) {
      const cleaned = errMsg.replace(/^.*daily_correction_limit_reached:\s*/i, '').trim();
      setLimitModal({ title: fallbackTitle, message: cleaned || "You've reached your daily limit. Come back tomorrow!" });
      return true;
    }
    if (isCtxLimit) {
      setLimitModal({ title: fallbackTitle, message: "You've reached your daily limit. Come back tomorrow!" });
      return true;
    }
    return false;
  };
  const [pictureCompleted, setPictureCompleted] = useState(false);
  const [correctionInputMode, setCorrectionInputMode] = useState('text');
  const [refreshingFeed, setRefreshingFeed] = useState(false);
  const [leaderboard, setLeaderboard] = useState([]);
  const isTeacher = userRoles.includes('teacher');
  const isAdmin = userRoles.includes('admin');
  const canManageCommunity = isTeacher || isAdmin;
  const canViewTeacherDashboard = canManageCommunity;

  useEffect(() => {
    if (user) return;
    setUserProfile(null);
    setUserRoles([]);
    setShowTeacherDashboard(false);
    setTeacherDashboardData(null);
    setTeacherDashboardError('');
    setShowTeacherStudentPosts(false);
    setTeacherSelectedStudent(null);
    setTeacherStudentPosts([]);
    setTeacherStudentPostsError('');
    setModeratingTargetKey(null);
  }, [user]);

  // ✅ WORD OF THE DAY STATE
  const [wotdPhase, setWotdPhase] = useState("intro"); // "intro" | "word" | "examples" | "complete"
  const [currentWotd, setCurrentWotd] = useState(null);
  const [wotdExamples, setWotdExamples] = useState([]);
  const [wotdExampleIndex, setWotdExampleIndex] = useState(0);
  const [loadingWotd, setLoadingWotd] = useState(false);

  const wotdCelebratedRef = useRef(false);
  useEffect(() => {
    if (wotdPhase === "complete") {
      if (!wotdCelebratedRef.current) {
        wotdCelebratedRef.current = true;
        playCelebrationSound();
        triggerHeavyHaptic();
      }
    } else {
      wotdCelebratedRef.current = false;
    }
  }, [wotdPhase]);

  // ✅ PICTURE DESCRIBE STATE
  const [pictureDescribeLessons, setPictureDescribeLessons] = useState([]);
  const [loadingPictureLessons, setLoadingPictureLessons] = useState(false);
  const [activePictureLesson, setActivePictureLesson] = useState(null);
  const [pictureVocab, setPictureVocab] = useState([]);
  const [pictureVocabIndex, setPictureVocabIndex] = useState(0);
  const [picturePhase, setPicturePhase] = useState("lessons");
  // Phases: "lessons" | "intro" | "vocab" | "picture" | "recording" | "feedback" | "completed" | "silence" | "not_arabic" | "too_short"
  const [pictureTranscript, setPictureTranscript] = useState("");
  const [pictureMatchPercent, setPictureMatchPercent] = useState(0);
  const [pictureMatchedWords, setPictureMatchedWords] = useState([]);
  const [pictureMissedWords, setPictureMissedWords] = useState([]);
  const [showPictureHint, setShowPictureHint] = useState(false);
  const [picturePreviewUrl, setPicturePreviewUrl] = useState(null);
  const [pictureRecording, setPictureRecording] = useState(false);
  const [pictureCheckingAnswer, setPictureCheckingAnswer] = useState(false);
  const [pictureRecordingTime, setPictureRecordingTime] = useState(0);
  const pictureTimerRef = useRef(null);
  const PICTURE_MAX_RECORD_SECONDS = 90;

  // AI Feedback state
  const [aiFeedback, setAiFeedback] = useState(null);
  const [loadingAiFeedback, setLoadingAiFeedback] = useState(false);
  const [pictureFeedbackSteps, setPictureFeedbackSteps] = useState([]);
  const [pictureFeedbackIndex, setPictureFeedbackIndex] = useState(0);
  const [pictureScore, setPictureScore] = useState(null);
  const [pictureVocabStats, setPictureVocabStats] = useState(null); // { vocabUsed, vocabTotal }
  const [challengeRecording, setChallengeRecording] = useState(false);
  const [challengeCompleted, setChallengeCompleted] = useState({}); // { [stepIndex]: true }
  const [challengeResult, setChallengeResult] = useState({}); // { [stepIndex]: { good: bool, feedback: string } }
  const [challengeChecking, setChallengeChecking] = useState(false);
  const [analysisStep, setAnalysisStep] = useState(0); // for animated loading messages
  const analysisTimerRef = useRef(null);
  const pictureAudioRef = useRef(null);
  const scenarioAudioRef = useRef(null);
  const challengeRecorderRef = useRef(null);
  const challengeStreamRef = useRef(null);

  // ✅ SCENARIO CHAT STATE
  const [scenarioData, setScenarioData] = useState(null); // { id, emoji, title, titleAr }
  const [scenarioPhase, setScenarioPhase] = useState(false); // null | "difficulty" | "chat" | "summary"
  const [scenarioCompleted, setScenarioCompleted] = useState(false); // completed today

  // ✅ DYNAMIC STREAKS & STATS CALCULATION
  const { currentStreak, longestStreak, totalDays, activeDaysSet } = useMemo(() => {
    const activeSet = new Set(activeDatesHistory);
    lessonProgress.forEach(lp => {
      if (lp.completed_at) {
        activeSet.add(getUkDateString(new Date(lp.completed_at)));
      }
    });
    speakingLessonProgress.forEach(sp => {
      if (sp.completed_at) {
        activeSet.add(getUkDateString(new Date(sp.completed_at)));
      }
    });

    const todayStr = getUkDateString();
    const [ty, tm, td] = todayStr.split('-').map(Number);
    const todayUtcAnchor = Date.UTC(ty, tm - 1, td);
    const yesterdayStr = getUkDateString(new Date(todayUtcAnchor - 86400000));

    let current = 0;
    const startOffset = activeSet.has(todayStr) ? 0 : (activeSet.has(yesterdayStr) ? 1 : 0);
    for (let i = startOffset; i < 365; i++) {
      const dateStr = getUkDateString(new Date(todayUtcAnchor - i * 86400000));
      if (activeSet.has(dateStr)) {
        current++;
      } else {
        break;
      }
    }

    const sortedDays = [...activeSet].sort();
    let longest = 0;
    let runLength = 0;
    for (let i = 0; i < sortedDays.length; i++) {
      if (i === 0) {
        runLength = 1;
      } else {
        const prev = new Date(sortedDays[i - 1]);
        const curr = new Date(sortedDays[i]);
        const diffMs = curr - prev;
        if (diffMs <= 86400000 * 1.5) {
          runLength++;
        } else {
          runLength = 1;
        }
      }
      longest = Math.max(longest, runLength);
    }

    return {
      currentStreak: current,
      longestStreak: longest,
      totalDays: activeSet.size,
      activeDaysSet: activeSet,
    };
  }, [activeDatesHistory, lessonProgress, speakingLessonProgress]);

  

  // ---------- TTS (Web Speech API) ----------

  const speakAiAudio = async (text, onComplete) => {
    if (!text) return;
    try {
      // L1: in-memory cache (same session)
      if (scenarioTtsCache.current[text]) {
        if (scenarioAudioRef.current) scenarioAudioRef.current.pause();
        const audio = new Audio(`data:audio/mp3;base64,${scenarioTtsCache.current[text]}`);
        scenarioAudioRef.current = audio;
        if (onComplete) audio.onended = onComplete;
        audio.play().catch(e => console.error("Cached audio play failed:", e));
        return;
      }

      // L2: persistent client cache (localStorage — survives restarts)
      const persisted = getPersistTts(text);
      if (persisted) {
        scenarioTtsCache.current[text] = persisted;
        if (scenarioAudioRef.current) scenarioAudioRef.current.pause();
        const audio = new Audio(`data:audio/mp3;base64,${persisted}`);
        scenarioAudioRef.current = audio;
        if (onComplete) audio.onended = onComplete;
        audio.play().catch(e => console.error("Persisted audio play failed:", e));
        return;
      }

      // L3: network — hits edge function → DB cache or Google TTS
      const { data, error } = await supabase.functions.invoke("scenario-chat", {
        body: { action: "generate-tts", text }
      });
      if (error) throw error;
      const parsed = typeof data === 'string' ? JSON.parse(data) : data;
      if (parsed.audioBase64) {
        scenarioTtsCache.current[text] = parsed.audioBase64;
        setPersistTts(text, parsed.audioBase64);
        if (scenarioAudioRef.current) scenarioAudioRef.current.pause();
        const audio = new Audio(`data:audio/mp3;base64,${parsed.audioBase64}`);
        scenarioAudioRef.current = audio;
        if (onComplete) {
          audio.onended = onComplete;
        }
        audio.play().catch(e => {
          console.error("Audio playback failed:", e);
        });
      } else {
        throw new Error("No audio returned");
      }
    } catch (e) {
      console.error("High-quality TTS failed:", e);
    }
  };

  const speakWithTTS = async (text, lang, rate) => {
    if (!text) { console.warn('TTS: no text'); return; }
    if (scenarioAudioRef.current) scenarioAudioRef.current.pause();
    // Suspend shared AudioContext to release audio focus for system TTS
    if (_sharedAudioCtx && _sharedAudioCtx.state === 'running') {
      try { _sharedAudioCtx.suspend(); } catch (_) {}
    }

    const isNative = Capacitor.isNativePlatform();
    console.log(`TTS: text="${text.substring(0,30)}..." lang=${lang} native=${isNative}`);

    if (isNative) {
      try {
        try { await TextToSpeech.stop(); } catch (_) {}
        console.log('TTS: calling native speak...');
        await TextToSpeech.speak({ text, lang, rate, volume: 1.0 });
        console.log('TTS: native speak finished OK');
        return;
      } catch (e) {
        console.warn('TTS: native failed:', e?.message || e);
        // Try with just the base language code (e.g. 'ar' instead of 'ar-SA')
        try {
          const baseLang = lang.split('-')[0];
          console.log(`TTS: retrying native with lang=${baseLang}`);
          await TextToSpeech.speak({ text, lang: baseLang, rate, volume: 1.0 });
          console.log('TTS: native retry OK');
          return;
        } catch (e2) {
          console.warn('TTS: native retry also failed:', e2?.message || e2);
        }
      }
    }

    // Web: use speechSynthesis directly
    if (window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
        await new Promise(r => setTimeout(r, 50));
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = lang;
        utter.rate = rate;
        utter.volume = 1.0;
        const voices = window.speechSynthesis.getVoices() || [];
        console.log(`TTS: web voices available: ${voices.length}, looking for ${lang}`);
        const match = voices.find(v => v.lang === lang) || voices.find(v => v.lang.startsWith(lang.split('-')[0]));
        if (match) {
          console.log(`TTS: matched voice: ${match.name} (${match.lang})`);
          utter.voice = match;
        } else {
          console.log('TTS: no matching voice, using default');
        }
        utter.onerror = (ev) => console.warn('TTS: utterance error:', ev.error);
        utter.onend = () => console.log('TTS: utterance finished');
        window.speechSynthesis.speak(utter);
      } catch (e) { console.warn('TTS: web failed:', e); }
    } else {
      console.warn('TTS: speechSynthesis not available');
    }
  };

  const speakArabic = (text) => speakWithTTS(text, 'ar-SA', 0.85);
  const speakEnglish = (text) => speakWithTTS(text, 'en-US', 0.95);

  // ---------- TRANSITION HELPER ----------

  function beginTransition() {
    const request = ++transitionRequestRef.current;
    if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current);
    // Cached content can open immediately; only show a loader for a real wait.
    transitionTimerRef.current = setTimeout(() => setTransitioning(true), 180);
    let doneCalled = false;

    return () => {
      if (doneCalled) return;
      doneCalled = true;
      if (request !== transitionRequestRef.current) return;
      clearTimeout(transitionTimerRef.current);
      setTransitioning(false);
    };
  }

  // ---------- HELPERS FOR PROGRESS ----------

  function isLessonCompleted(lessonId) {
    return lessonProgress.some(
      (p) => p.lesson_id === lessonId && p.hearts_left > 0
    );
  }

  function getStageProgress(stageId) {
    const stageLessons = allLessons.filter((l) => l.stage_id === stageId);
    const total = stageLessons.length;
    if (total === 0) {
      return { completed: 0, total: 0, percent: 0 };
    }
    const completed = stageLessons.filter((l) => isLessonCompleted(l.id)).length;
    const percent = Math.round((completed / total) * 100);
    return { completed, total, percent };
  }

  function isPrebookStage(stageId) {
    const stageLessons = allLessons.filter((lesson) => lesson.stage_id === stageId);
    return stageLessons.length > 0 && stageLessons.every((lesson) => lesson.lesson_format === "prebook");
  }

  function getCoreStages() {
    return stages.filter((stage) => !isPrebookStage(stage.id));
  }

  function isStageUnlocked(stageId) {
    if (isPrebookStage(stageId)) return true;

    const coreStages = getCoreStages();
    const stageIndex = coreStages.findIndex((stage) => stage.id === stageId);
    if (stageIndex <= 0) return true;

    const previousStage = coreStages[stageIndex - 1];
    const previousProgress = getStageProgress(previousStage.id);
    return previousProgress.completed === previousProgress.total && previousProgress.total > 0;
  }

  function isLessonUnlocked(stageLessons, lessonIndex, stageId) {
    if (isPrebookStage(stageId)) return true;
    return lessonIndex === 0 || isLessonCompleted(stageLessons[lessonIndex - 1]?.id);
  }

  function isSpeakingLessonCompleted(lessonId) {
    return speakingLessonProgress.some(
      (p) => p.speaking_lesson_id === lessonId
    );
  }

  async function saveSpeakingLessonProgress(lessonId) {
    if (!user) return;

    // Update local state immediately
    setSpeakingLessonProgress((prev) => {
      const exists = prev.some(p => p.speaking_lesson_id === lessonId);
      if (exists) return prev;
      return [...prev, { speaking_lesson_id: lessonId }];
    });

    // Save to Supabase
    const { error } = await supabase
      .from("speaking_lesson_progress")
      .upsert({
        user_id: user.id,
        speaking_lesson_id: lessonId,
        completed_at: new Date().toISOString()
      }, { onConflict: ['user_id', 'speaking_lesson_id'] });

    if (error) {
      console.error("Error saving speaking lesson progress:", error);
    }
  }

  function shuffleArray(arr) {
    return [...arr].sort(() => Math.random() - 0.5);
  }

  // ✅ Helper to fetch and attach options to questions in a single batch query
  async function attachOptionsToQuestions(questions) {
    const mcqIds = questions
      .filter(q => q.question_type === "mcq")
      .map(q => q.id);

    if (mcqIds.length === 0) {
      return questions.map(q => ({ ...q, options: [] }));
    }

    try {
      const { data: allOptions, error } = await supabase
        .from("question_options")
        .select("*")
        .in("question_id", mcqIds);

      if (error) throw error;

      // Group options by question_id
      const optionsMap = (allOptions || []).reduce((acc, opt) => {
        if (!acc[opt.question_id]) acc[opt.question_id] = [];
        acc[opt.question_id].push(opt);
        return acc;
      }, {});

      return questions.map(q => {
        if (q.question_type === "mcq") {
          const options = optionsMap[q.id] || [];
          return { ...q, options: shuffleArray(options) };
        }
        return { ...q, options: [] };
      });
    } catch (err) {
      console.error("Error batch loading options:", err);
      // Fallback: return questions with empty options on error
      return questions.map(q => ({ ...q, options: [] }));
    }
  }

  // ---------- SOUND EFFECTS ----------

  function playCorrectSound() {
    try {
      const ctx = getAudioCtx();
      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();
      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);
      oscillator.frequency.setValueAtTime(523.25, ctx.currentTime); // C5
      oscillator.frequency.setValueAtTime(659.25, ctx.currentTime + 0.1); // E5
      oscillator.frequency.setValueAtTime(783.99, ctx.currentTime + 0.2); // G5
      gainNode.gain.setValueAtTime(0.3, ctx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.4);
      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + 0.4);
    } catch (e) {
      console.log("Sound not supported");
    }
  }

  function playWrongSound() {
    try {
      const ctx = getAudioCtx();
      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();
      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);
      oscillator.frequency.setValueAtTime(200, ctx.currentTime);
      oscillator.frequency.setValueAtTime(150, ctx.currentTime + 0.15);
      gainNode.gain.setValueAtTime(0.3, ctx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + 0.3);
    } catch (e) {
      console.log("Sound not supported");
    }
  }

  function playCelebrationSound() {
    try {
      const ctx = getAudioCtx();
      const notes = [523.25, 659.25, 783.99, 1046.50]; // C5, E5, G5, C6
      notes.forEach((freq, i) => {
        const oscillator = ctx.createOscillator();
        const gainNode = ctx.createGain();
        oscillator.connect(gainNode);
        gainNode.connect(ctx.destination);
        oscillator.frequency.setValueAtTime(freq, ctx.currentTime + i * 0.15);
        gainNode.gain.setValueAtTime(0.2, ctx.currentTime + i * 0.15);
        gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + i * 0.15 + 0.3);
        oscillator.start(ctx.currentTime + i * 0.15);
        oscillator.stop(ctx.currentTime + i * 0.15 + 0.3);
      });
    } catch (e) {
      console.log("Sound not supported");
    }
  }

  // Speaking practice correct jingle - pleasant chime
  function playSpeakingCorrectSound() {
    try {
      const ctx = getAudioCtx();
      // Two-note rising chime (G5 -> C6)
      const notes = [783.99, 1046.50];
      notes.forEach((freq, i) => {
        const oscillator = ctx.createOscillator();
        const gainNode = ctx.createGain();
        oscillator.type = 'sine';
        oscillator.connect(gainNode);
        gainNode.connect(ctx.destination);
        const startTime = ctx.currentTime + i * 0.12;
        oscillator.frequency.setValueAtTime(freq, startTime);
        gainNode.gain.setValueAtTime(0.15, startTime);
        gainNode.gain.exponentialRampToValueAtTime(0.01, startTime + 0.25);
        oscillator.start(startTime);
        oscillator.stop(startTime + 0.25);
      });
    } catch (e) {
      console.log("Sound not supported");
    }
  }

  // Speaking practice incorrect jingle - soft descending tone
  function playSpeakingIncorrectSound() {
    try {
      const ctx = getAudioCtx();
      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);
      oscillator.frequency.setValueAtTime(330, ctx.currentTime); // E4
      oscillator.frequency.linearRampToValueAtTime(220, ctx.currentTime + 0.2); // A3
      gainNode.gain.setValueAtTime(0.12, ctx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.25);
      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + 0.25);
    } catch (e) {
      console.log("Sound not supported");
    }
  }

  // ---------- AUTH LOGIC ----------

  useEffect(() => {
    async function getUser() {
      try {
        const { data, error } = await supabase.auth.getUser();
        if (!error && data?.user) {
          setUser(data.user);
        } else {
          setUser(null);
        }
      } catch {
        setAuthError('Could not restore your session. Please sign in again.');
      } finally {
        setShowSplash(false);
      }
    }
    getUser();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      }
      setUser(session?.user ?? null);
      setShowSplash(false);
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!user) {
      localStorage.removeItem(LAST_APP_OPENED_STORAGE_KEY);
      return;
    }

    let isSigningOut = false;
    let appStateHandle = null;
    let disposed = false;

    const signOutAfterLongAbsence = async () => {
      if (isSigningOut) return;
      isSigningOut = true;
      localStorage.removeItem(LAST_APP_OPENED_STORAGE_KEY);
      setAuthError("Please sign in again. It's been a while since you last opened the app.");
      await handleSignOut();
    };

    const checkLastOpened = () => {
      if (isSigningOut) return;
      const now = Date.now();
      const stored = Number(localStorage.getItem(LAST_APP_OPENED_STORAGE_KEY));

      if (Number.isFinite(stored) && stored > 0 && now - stored >= REAUTH_AFTER_UNOPENED_MS) {
        signOutAfterLongAbsence();
      } else {
        localStorage.setItem(LAST_APP_OPENED_STORAGE_KEY, String(now));
      }
    };

    const checkAfterResume = () => {
      if (document.visibilityState === 'hidden') return;
      checkLastOpened();
    };

    checkLastOpened();

    document.addEventListener('visibilitychange', checkAfterResume);

    if (Capacitor.isNativePlatform()) {
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) checkLastOpened();
      }).then((handle) => {
        if (disposed) {
          handle.remove();
        } else {
          appStateHandle = handle;
        }
      });
    }

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', checkAfterResume);
      appStateHandle?.remove();
    };
  }, [user]);

  // Android back button
  useEffect(() => {
    let disposed = false;
    let handle = null;
    CapacitorApp.addListener('backButton', () => {
      if (backActionRef.current) backActionRef.current();
      else if (canExitRef.current) setShowExitSheet(true);
      else CapacitorApp.minimizeApp();
    }).then((listener) => {
      if (disposed) listener.remove();
      else handle = listener;
    });
    return () => {
      disposed = true;
      handle?.remove();
    };
  }, []);

  // Browser back button
  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    const handlePopState = () => {
      if (ignorePopRef.current) ignorePopRef.current = false;
      else backActionRef.current?.();
      // Re-render so the history entry is put back if there is more to close.
      setBackTick((tick) => tick + 1);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Full-screen activities start at the top; coming back restores the tab's scroll position.
  const onDashboard = practiceMode === null && !activeLesson && !activeSpeakingLesson && !scenarioPhase;
  useLayoutEffect(() => {
    if (!onDashboard) {
      window.scrollTo(0, 0);
      return;
    }
    window.scrollTo(0, dashboardScrollRef.current);
    const rememberScroll = () => { dashboardScrollRef.current = window.scrollY; };
    window.addEventListener('scroll', rememberScroll, { passive: true });
    return () => window.removeEventListener('scroll', rememberScroll);
  }, [onDashboard]);

  // Cleanup on unmount — prevent leaked timers, mic locks, and orphaned audio
  useEffect(() => {
    return () => {
      // Clear all interval/timeout timers
      try { if (analysisTimerRef.current) { clearInterval(analysisTimerRef.current); analysisTimerRef.current = null; } } catch (e) { }
      try { if (pictureTimerRef.current) { clearInterval(pictureTimerRef.current); pictureTimerRef.current = null; } } catch (e) { }
      try { if (transitionTimerRef.current) { clearTimeout(transitionTimerRef.current); transitionTimerRef.current = null; } } catch (e) { }

      // Stop all active recordings and release mic streams
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
          if (mediaRecorderRef.current.stream) {
            mediaRecorderRef.current.stream.getTracks().forEach(t => t.stop());
          }
          mediaRecorderRef.current = null;
        }
      } catch (e) { }





      try {
        if (challengeRecorderRef.current && challengeRecorderRef.current.state !== 'inactive') {
          challengeRecorderRef.current.stop();
          if (challengeRecorderRef.current.stream) {
            challengeRecorderRef.current.stream.getTracks().forEach(t => t.stop());
          }
          challengeRecorderRef.current = null;
        }
      } catch (e) { }

      try {
        if (challengeStreamRef.current) {
          challengeStreamRef.current.getTracks().forEach(t => t.stop());
          challengeStreamRef.current = null;
        }
      } catch (e) { }

      // Pause any playing audio


      // Cancel speech synthesis
      try { window.speechSynthesis?.cancel(); } catch (e) { }
    };
  }, []);

  async function handleSignUp(e) {
    if (e) e.preventDefault();
    triggerHaptic();
    setAuthError("");

    const { data, error } = await supabase.auth.signUp({
      email: authEmail,
      password: authPassword,
    });

    if (error) {
      console.error('signUp failed:', JSON.stringify(error));
      setAuthError(error.message);
      return;
    }

    // Detect "email already registered" — when confirmations are off, Supabase returns
    // a user with no identities instead of throwing an error.
    if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      setAuthError("An account with this email already exists. Please sign in.");
      return;
    }

    // Fire welcome email (non-blocking — don't hold up the signup UX if it fails)
    supabase.functions.invoke('send-email', {
      body: { type: 'welcome', to: authEmail, data: { email: authEmail } }
    }).then(({ error: emailErr }) => {
      if (emailErr) console.error('Welcome email failed:', JSON.stringify(emailErr));
    });
  }

  async function handleSignIn(e) {
    if (e) e.preventDefault();
    triggerHaptic();
    setAuthError("");

    const { error } = await supabase.auth.signInWithPassword({
      email: authEmail,
      password: authPassword,
    });

    if (error) {
      console.error('signIn failed:', JSON.stringify(error));
      setAuthError(error.message);
    } else {
      setAuthError("");
    }
  }

  async function handleForgotPassword(e) {
    if (e) e.preventDefault();
    triggerHaptic();
    setAuthError("");
    if (!authEmail) {
      setAuthError("Please enter your email address first.");
      return;
    }
    const { error } = await supabase.auth.resetPasswordForEmail(authEmail, {
      redirectTo: `${window.location.origin}/`,
    });
    if (error) {
      console.error('resetPasswordForEmail failed:', JSON.stringify(error));
      setAuthError(error.message);
    } else {
      setResetSent(true);
      setAuthError("");
    }
  }

  async function handleSetNewPassword(e) {
    if (e) e.preventDefault();
    triggerHaptic();
    setAuthError("");

    if (!newPassword || newPassword.length < 6) {
      setAuthError("Password must be at least 6 characters.");
      return;
    }
    if (newPassword !== newPasswordConfirm) {
      setAuthError("Passwords don't match.");
      return;
    }

    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      console.error('updateUser failed:', JSON.stringify(error));
      setAuthError(error.message);
      return;
    }

    setRecoverySuccess(true);
    setNewPassword("");
    setNewPasswordConfirm("");
    setTimeout(() => {
      setIsPasswordRecovery(false);
      setRecoverySuccess(false);
    }, 1800);
  }

  async function handleSignOut() {
    await supabase.auth.signOut();
    setUser(null);
    setUserProfile(null);
    setUserRoles([]);
    setLessonProgress([]);
    setShowTeacherDashboard(false);
    setTeacherDashboardData(null);
    setShowTeacherStudentPosts(false);
    setTeacherSelectedStudent(null);
    setTeacherStudentPosts([]);
  }



  // ✅ SYNC REVEALED COUNT from timestamps
  useEffect(() => {
    if (!activeLesson || activeLesson.lesson_format !== "blocks") return;
    if (!lessonBlocks?.length) return;

    const dialogue = lessonBlocks
      .filter((b) => b.block_type === "dialogue")
      .sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0));

    if (dialogue.length === 0) return;

    const offset = activeLesson.dialogue_time_offset_seconds || 0;
    const effectiveTime = currentAudioTime + offset;

    // How many should be visible at this time?
    const shouldShow = dialogue.filter(
      (b) => (b.start_time_seconds ?? 0) <= effectiveTime
    ).length;

    // Never go backwards (prevents flicker if timeupdate jitters)
    setRevealedCount((prev) => Math.max(prev, shouldShow));
  }, [currentAudioTime, lessonBlocks, activeLesson]);

  // ✅ NEW: requestAnimationFrame polling for smooth progress
  useEffect(() => {
    if (!audioRef.current) return;
    if (!activeLesson || activeLesson.lesson_format !== "blocks") return;

    let rafId;

    const tick = () => {
      if (audioRef.current) {
        const t = audioRef.current.currentTime;
        setCurrentAudioTime(t);

        // Optional: also update audioProgress bar for smoothness
        if (audioRef.current.duration > 0) {
          setAudioProgress(
            (audioRef.current.currentTime / audioRef.current.duration) * 100
          );
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    if (audioPlaying) {
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [audioPlaying, activeLesson]);

  // Global click sounds removed - only keeping correct/wrong/celebration sounds

  // ---------- PRELOAD LESSON CONTENT (Background) ----------

  async function preloadLessonContent(lessonId, lessonFormat) {
    // Skip if already cached
    if (lessonContentCache.current.has(lessonId)) return;

    try {
      // Fetch all content in parallel for speed
      const [questionsRes, vocabRes, explRes, notesRes, speakingRes, blocksRes, prebookRes] = await Promise.all([
        supabase.from("questions").select("id, question_type, prompt_text, order").eq("lesson_id", lessonId).order("order", { ascending: true }),
        supabase.from("lesson_vocab").select("*").eq("lesson_id", lessonId).order("order", { ascending: true }),
        supabase.from("lesson_explanations").select("*").eq("lesson_id", lessonId).order("order", { ascending: true }),
        supabase.from("lesson_notes").select("*").eq("lesson_id", lessonId).order("order_index", { ascending: true }),
        supabase.from("lesson_speaking_exercises").select("*").eq("lesson_id", lessonId).order("order_index", { ascending: true }),
        lessonFormat === "blocks"
          ? supabase.from("lesson_blocks").select(`id, lesson_id, block_type, order_index, text_ar, text_en, speaker_id, audio_url, start_time_seconds, end_time_seconds, speakers (id, display_name_ar, avatar_url, bubble_side)`).eq("lesson_id", lessonId).order("order_index", { ascending: true })
          : Promise.resolve({ data: [], error: null }),
        lessonFormat === "prebook"
          ? supabase.from("prebook_items").select("*").eq("lesson_id", lessonId).order("order_index", { ascending: true })
          : Promise.resolve({ data: [], error: null })
      ]);

      // Fetch question options for MCQs in a single batch
      const questionsWithOptions = await attachOptionsToQuestions(questionsRes.data || []);

      // Store in cache
      const blocks = blocksRes.data || [];
      lessonContentCache.current.set(lessonId, {
        questions: questionsWithOptions,
        vocab: vocabRes.data || [],
        explanations: explRes.data || [],
        grammarNotes: notesRes.data || [],
        speakingExercises: speakingRes.data || [],
        blocks,
        prebookItems: prebookRes.data || []
      });

      // Preload avatar images in background
      const avatarUrls = [...new Set(blocks.map(b => b.speakers?.avatar_url).filter(Boolean))];
      avatarUrls.forEach(url => { const img = new Image(); img.src = url; });

      console.log("Preloaded lesson content:", lessonId);
    } catch (err) {
      console.error("Error preloading lesson:", lessonId, err);
    }
  }

  async function loadPrebookItemsForLesson(lesson) {
    const { data: directItems, error: directError } = await supabase
      .from('prebook_items')
      .select('*')
      .eq('lesson_id', lesson.id)
      .order('order_index', { ascending: true });

    if (directError) {
      throw directError;
    }

    if ((directItems || []).length > 0) {
      return directItems;
    }

    const { data: matchingLessons, error: matchingLessonsError } = await supabase
      .from('lessons')
      .select('id')
      .eq('lesson_format', 'prebook')
      .eq('title', lesson.title)
      .neq('id', lesson.id)
      .order('id', { ascending: true });

    if (matchingLessonsError) {
      throw matchingLessonsError;
    }

    const fallbackLessonIds = (matchingLessons || []).map((row) => row.id);
    if (!fallbackLessonIds.length) {
      return [];
    }

    const { data: fallbackItems, error: fallbackError } = await supabase
      .from('prebook_items')
      .select('*')
      .in('lesson_id', fallbackLessonIds)
      .order('lesson_id', { ascending: true })
      .order('order_index', { ascending: true });

    if (fallbackError) {
      throw fallbackError;
    }

    if ((fallbackItems || []).length > 0) {
      console.warn('Resolved prebook items via duplicate lesson title fallback:', lesson.title);
    }

    return fallbackItems || [];
  }

  // Preload multiple lessons in background
  async function preloadLessonsForStage(stageId, lessonsData) {
    const stageLessons = lessonsData.filter(l => l.stage_id === stageId).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    // Preload all lessons for this stage (limit to first 5 to avoid overloading)
    const toPreload = stageLessons.slice(0, 5);
    for (const lesson of toPreload) {
      await preloadLessonContent(lesson.id, lesson.lesson_format);
    }
  }

  // ---------- LOAD STAGES + ALL LESSONS ----------

  useEffect(() => {
    async function loadInitialData() {
      setLoadingStages(true);

      const { data: stagesData, error: stagesError } = await supabase
        .from("stages")
        .select("*")
        .order("order", { ascending: true });

      if (stagesError) {
        console.error("Error loading stages:", stagesError);
      } else {
        setStages(stagesData || []);
      }

      // ✅ your table is lessons
      const { data: lessonsData, error: lessonsError } = await supabase
        .from("lessons")
        .select("*")
        .order("order", { ascending: true });

      if (lessonsError) {
        console.error("Error loading all lessons:", lessonsError);
        setAllLessons([]);
      } else {
        setAllLessons(lessonsData || []);

        // Background preload first stage lessons for instant loading
        if (stagesData && stagesData.length > 0 && lessonsData) {
          const firstStageId = stagesData[0].id;
          console.log("Starting background preload for first stage:", firstStageId);
          // Don't await - run in background
          preloadLessonsForStage(firstStageId, lessonsData);
        }
      }

      setLoadingStages(false);
    }

    if (!user) return;
    loadInitialData();
    loadUserProfile();
    loadUserRoles();
  }, [user]);

  // ---------- LOAD LESSONS FOR A STAGE ----------

  function resetAudio() {
    try {
      if (nativeRecorderActiveRef.current) {
        VoiceRecorder.stopRecording().catch(() => {});
        nativeRecorderActiveRef.current = false;
      }
    } catch (e) {
      console.warn('Error cleaning up native recorder:', e);
    }

    // Stop any active recording and release microphone
    if (mediaRecorderRef.current) {
      try {
        if (mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
        // Release all mic tracks to free the audio hardware
        if (mediaRecorderRef.current.stream) {
          mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
        }
      } catch (e) {
        console.warn('Error cleaning up MediaRecorder:', e);
      }
      mediaRecorderRef.current = null;
    }
    setIsRecording(false);
    setRecordedAudio(null);
    setAudioPlaying(false);
    setAudioCompleted(false);
    setAudioProgress(0);
  }

  function handleRecordedAudio(base64Audio, mimeType = 'audio/webm', durationSeconds = null) {
    if (!base64Audio) {
      setSpeechError("Recording captured no audio. Please try again.");
      return;
    }

    const normalizedMime = mimeType || 'audio/webm';
    const cleanBase64 = String(base64Audio).includes(",")
      ? String(base64Audio).split(",")[1]
      : String(base64Audio);
    const dataUrl = `data:${normalizedMime};base64,${cleanBase64}`;

    recordedAudioMimeRef.current = normalizedMime;
    setRecordedAudio(dataUrl);
    setRecordedAudioUrl(dataUrl);

    if (durationSeconds && Number.isFinite(durationSeconds)) {
      setPreviewDuration(durationSeconds);
      previewDurationRef.current = durationSeconds;
    }

    if (communityExerciseRef.current) return;

    const currentSpeakingItem = speakingLessonItems[currentSpeakingItemIndex];
    const expectedText = currentSpeakingItem?.arabic_text || null;
    const isSpeakingPractice = !!currentSpeakingItem;
    sendAudioToBackend(cleanBase64, expectedText, isSpeakingPractice, normalizedMime);
  }

  function resetLessonFlow() {
    setLessonPhase("lesson");
    setVocabItems([]);
    setVocabIndex(0);
    setExplanations([]);
    setGrammarNotes([]);
    setGrammarIndex(0);
    // ✅ reset blocks too
    setLessonBlocks([]);
    setLoadingBlocks(false);
    setCurrentAudioTime(0);
    setRevealedCount(0);
    setDialogueFinished(false);
    setShowDialogueReview(false);
    setDialogueAudioStarted(false);
    setIsDialogueSlow(false);
    setShowDialogueTranslations(false);
    blockRefs.current = {};
  }

  function loadLessons(stageId) {
    // Toggle: if clicking the same stage, close it
    if (selectedStage === stageId) {
      setSelectedStage(null);
      setLessons([]);
      return;
    }

    setSelectedStage(stageId);
    setLoadingLessons(true);

    const stageLessons = allLessons
      .filter((l) => l.stage_id === stageId)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    setLessons(stageLessons);
    setLoadingLessons(false);
    setActiveLesson(null);
    resetQuiz();
    resetAudio();
    resetLessonFlow();

    // Background preload this stage's lessons
    preloadLessonsForStage(stageId, allLessons);
  }

  // ---------- SPEAKING PRACTICE DATA FETCHING ----------

  async function loadSpeakingModes() {
    setLoadingSpeakingModes(true);
    console.log("Loading speaking modes...");
    const { data, error } = await supabase
      .from("speaking_modes")
      .select("*");

    console.log("Speaking modes response:", { data, error });

    if (error) {
      console.error("Error loading speaking modes:", error);
      setSpeakingModes([]);
    } else {
      setSpeakingModes(data || []);
    }
    setLoadingSpeakingModes(false);
  }

  async function loadSpeakingLessons(modeId) {
    // Toggle: if clicking the same mode, close it
    if (selectedSpeakingMode === modeId) {
      setSelectedSpeakingMode(null);
      setSpeakingLessons([]);
      return;
    }

    setSelectedSpeakingMode(modeId);
    setLoadingSpeakingLessons(true);

    console.log("Loading speaking lessons for mode:", modeId);

    const { data, error } = await supabase
      .from("speaking_lessons")
      .select("*")
      .eq("mode_id", modeId)
      .order("order", { ascending: true });

    console.log("Speaking lessons response:", { data, error });

    if (error) {
      console.error("Error loading speaking lessons:", error);
      setSpeakingLessons([]);
    } else {
      setSpeakingLessons(data || []);
    }
    setLoadingSpeakingLessons(false);
  }

  async function openSpeakingLesson(lesson) {
    triggerHaptic();

    const endTransition = beginTransition(350);
    setTransitionDirection("forward");

    // Get the mode type for this lesson (e.g., 'speaking_repeat' or 'speaking_translate')
    // Use loose equality (==) to handle string/number type mismatches
    const currentMode = speakingModes.find(m => String(m.id) === String(lesson.mode_id));
    console.log("Finding mode - lesson.mode_id:", lesson.mode_id, "Available modes:", speakingModes.map(m => ({ id: m.id, name: m.name })));

    // Detect mode type: check explicit field OR infer from mode name
    let modeType = currentMode?.lesson_type || currentMode?.mode_type || currentMode?.type;

    // If no explicit type field, infer from the mode's name
    if (!modeType && currentMode?.name) {
      const modeName = currentMode.name.toLowerCase();
      console.log("Mode name (lowercase):", modeName, "Contains 'translate':", modeName.includes('translate'));
      if (modeName.includes('translate')) {
        modeType = 'speaking_translate';
      } else {
        modeType = 'speaking_repeat';
      }
    }

    // Default fallback
    if (!modeType) modeType = 'speaking_repeat';

    console.log("Speaking mode detected:", currentMode, "Mode type:", modeType);
    setCurrentSpeakingModeType(modeType);

    setActiveSpeakingLesson(lesson);
    setCurrentSpeakingItemIndex(0);
    setSpeakingItemCorrect(false);
    setSpeakingLessonComplete(false);
    setSpeechFeedback(null);
    setSpokenText("");
    setSpeechError("");

    // Fetch speaking lesson items (FK is speaking_lesson_id)
    console.log("Loading speaking lesson items for lesson:", lesson.id);
    const { data, error } = await supabase
      .from("speaking_lesson_items")
      .select("*")
      .eq("speaking_lesson_id", lesson.id)
      .order("order", { ascending: true });

    console.log("Speaking lesson items response:", { data, error });

    if (error) {
      console.error("Error loading speaking lesson items:", error);
      setSpeakingLessonItems([]);
    } else {
      setSpeakingLessonItems(data || []);
    }

    endTransition();
    window.scrollTo(0, 0);
  }

  function resetSpeakingFlow() {
    resetAudio(); // Stop recording & release microphone
    setActiveSpeakingLesson(null);
    setSpeakingLessonItems([]);
    setCurrentSpeakingItemIndex(0);
    setSpeakingItemCorrect(false);
    setSpeakingLessonComplete(false);
    setSpeechFeedback(null);
    setSpokenText("");
    setSpeechError("");
    setCurrentSpeakingModeType(null);
  }

  function backToSpeakingLessons() {
    const endTransition = beginTransition(250);
    setTransitionDirection("back");
    resetSpeakingFlow();
    endTransition();
  }

  // ---------- COMMUNITY FUNCTIONS ----------

  const AVATAR_OPTIONS = ['😊', '🧑‍🎓', '📚', '🌟', '🎯', '💡', '🔥', '🌍', '🎓', '✨', '🦊', '🐱', '🦁', '🐼', '🦉', '🐸'];

  async function loadUserProfile() {
    if (!user) return;
    const { data, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .single();

    if (error || !data) {
      // Profile doesn't exist yet — show setup
      setShowProfileSetup(true);
      setProfileSetupName(user.email ? user.email.split('@')[0] : 'Learner');
      setProfileSetupAvatar('😊');
      return;
    }

    setUserProfile(data);
    // If display_name looks auto-generated (email prefix) and no avatar, prompt setup
    if (!data.avatar_url) {
      setShowProfileSetup(true);
      setProfileSetupName(data.display_name || '');
      setProfileSetupAvatar('😊');
    }
  }

  async function loadUserRoles() {
    if (!user) {
      setUserRoles([]);
      return;
    }

    const { data, error } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", user.id);

    if (error) {
      console.error("Error loading user roles:", error);
      setUserRoles([]);
      return;
    }

    setUserRoles((data || []).map((row) => row.role));
  }

  async function submitReportProblem() {
    const message = reportProblemText.trim();
    if (!message || reportProblemSubmitting) return;
    setReportProblemSubmitting(true);
    try {
      const { data, error } = await supabase.functions.invoke("report-problem", {
        body: { message },
      });
      if (error || data?.error) {
        const errMessage = data?.message || data?.error || error?.message || "Could not send your report.";
        showInfoToast(errMessage, 'solar:danger-triangle-bold');
        return;
      }
      setReportProblemText("");
      setShowReportProblem(false);
      showInfoToast('Report sent — thank you!', 'solar:check-circle-bold');
    } catch (err) {
      console.error("submitReportProblem error:", err);
      showInfoToast('Could not send your report. Please try again.', 'solar:danger-triangle-bold');
    } finally {
      setReportProblemSubmitting(false);
    }
  }

  async function saveUserProfile() {
    if (!user || !profileSetupName.trim()) return;
    const { error } = await supabase
      .from("profiles")
      .upsert({
        id: user.id,
        display_name: profileSetupName.trim(),
        avatar_url: profileSetupAvatar,
        updated_at: new Date().toISOString(),
      });

    if (error) {
      console.error("Save profile error:", error);
      showInfoToast("Failed to save profile: " + error.message, 'solar:danger-triangle-bold');
    } else {
      setUserProfile({ id: user.id, display_name: profileSetupName.trim(), avatar_url: profileSetupAvatar });
      setShowProfileSetup(false);
    }
  }

  async function loadTeacherDashboard() {
    if (!user) return;
    setLoadingTeacherDashboard(true);
    setTeacherDashboardError('');
    setExpandedStudentId(null);
    setTeacherStudentsVisible(50);

    try {
      const { data, error } = await supabase.functions.invoke("teacher-dashboard", {
        body: {},
      });

      if (error || data?.error) {
        const message = data?.error || error?.message || "Could not load teacher dashboard.";
        console.error("Teacher dashboard error:", error || data);
        setTeacherDashboardData(null);
        setTeacherDashboardError(message);
        return;
      }

      setTeacherDashboardData(data);
      if (Array.isArray(data?.roles)) {
        setUserRoles(data.roles);
      }
    } catch (err) {
      console.error("loadTeacherDashboard error:", err);
      setTeacherDashboardData(null);
      setTeacherDashboardError(err.message || "Could not load teacher dashboard.");
    } finally {
      setLoadingTeacherDashboard(false);
    }
  }

  async function loadTeacherStudentPosts(student) {
    if (!user || !canManageCommunity || !student?.user_id) return;

    setTeacherSelectedStudent(student);
    setShowTeacherStudentPosts(true);
    setLoadingTeacherStudentPosts(true);
    setTeacherStudentPostsError('');

    try {
      const { data, error } = await supabase.functions.invoke("teacher-posts", {
        body: {
          student_user_id: student.user_id,
          limit: 100,
        },
      });

      if (error || data?.error) {
        const message = data?.error || error?.message || "Could not load student posts.";
        console.error("Teacher student posts error:", error || data);
        setTeacherStudentPosts([]);
        setTeacherStudentPostsError(message);
        return;
      }

      setTeacherSelectedStudent(prev => ({ ...prev, ...(data?.student || {}) }));
      setTeacherStudentPosts(data?.posts || []);
    } catch (err) {
      console.error("loadTeacherStudentPosts error:", err);
      setTeacherStudentPosts([]);
      setTeacherStudentPostsError(err.message || "Could not load student posts.");
    } finally {
      setLoadingTeacherStudentPosts(false);
    }
  }

  function openTeacherStudentPost(post) {
    postOpenedByTeacherRef.current = activeTab;
    setShowTeacherStudentPosts(false);
    setShowTeacherDashboard(false);
    switchTab("community");
    openPostDetail({ ...post, profiles: post.profiles || teacherSelectedStudent });
  }

  function closePostDetail() {
    if (isRecording) cancelRecording();
    if (communityAudioRef.current) { communityAudioRef.current.pause(); communityAudioRef.current = null; }
    cleanupPreviewAudio();
    setPlayingPostId(null);
    setComAudioProgress(0);
    setComAudioTime(0);
    setTransitionDirection("back");
    setCommunityView('feed');
    setSelectedPost(null);
    setPostCorrections([]);
    setCorrectionText('');
    setCorrectionInputMode('text');
    setRecordedAudio(null);
    setSpeechError('');
    communityExerciseRef.current = false;
    correctionRecordingRef.current = false;
    if (postOpenedByTeacherRef.current) {
      switchTab(postOpenedByTeacherRef.current);
      setShowTeacherDashboard(true);
      setShowTeacherStudentPosts(true);
      postOpenedByTeacherRef.current = null;
    }
  }

  async function loadDailyExercises() {
    setLoadingExercises(true);
    setDailyExercisesError('');
    try {
      const { data, error } = await supabase.rpc('get_daily_exercises');
      if (error) {
        console.error("Error loading daily exercises:", error);
        setDailyExercisesError("Could not load today's exercises. Please try again.");
      } else {
        let exercises = data || {};

        if (!exercises.daily_question) {
          const today = getUkDateString();
          const { count: questionCount, error: countError } = await supabase
            .from("daily_questions")
            .select("*", { count: "exact", head: true })
            .lte("active_date", today);

          if (countError) {
            console.error("Error counting fallback daily questions:", countError);
          }

          const questionOffset = getCycleOffset(
            getUkDaysSince('2026-04-03T00:00:00Z'),
            questionCount || 0
          );

          const { data: fallbackQuestion, error: fallbackError } = await supabase
            .from("daily_questions")
            .select("id, question_en, question_ar, active_date")
            .lte("active_date", today)
            .order("active_date", { ascending: true })
            .order("id", { ascending: true })
            .range(questionOffset, questionOffset)
            .maybeSingle();

          if (fallbackError) {
            console.error("Error loading fallback daily question:", fallbackError);
          } else if (fallbackQuestion) {
            exercises = { ...exercises, daily_question: fallbackQuestion };
          }
        }

        setDailyExercises(exercises);

        if (!exercises.daily_question) {
          setDailyExercisesError("No daily question is available yet.");
        }
      }

      // Check which exercises user already completed today (UK time)
      if (user) {
        const { data: myPosts } = await supabase
          .from("community_posts")
          .select("activity_type, prompt_text")
          .eq("user_id", user.id)
          .gte("created_at", getUkMidnightUtcIso());

        if (myPosts) {
          const counts = { read_aloud: 0, translate: 0, daily_question: 0 };
          const prompts = new Set();
          myPosts.forEach(p => {
            if (counts[p.activity_type] !== undefined) counts[p.activity_type]++;
            if (p.prompt_text) prompts.add(p.prompt_text);
          });
          setUserCompletions(counts);
          setCompletedPrompts(prompts);
        }
      }
    } catch (err) {
      console.error("loadDailyExercises error:", err);
      setDailyExercisesError("Could not load today's exercises. Please try again.");
    }
    setLoadingExercises(false);
  }

  async function loadCommunityPosts(filter = 'all', { append = false, offset = 0 } = {}) {
    if (append) setLoadingMoreCommunityPosts(true);
    else setLoadingCommunityPosts(true);
    setCommunityPostsFailed(false);
    try {
      const cutoff = new Date(Date.now() - COMMUNITY_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
      let query = supabase
        .from("community_posts")
        .select("*")
        .gte("created_at", cutoff)
        .order("created_at", { ascending: false })
        .range(offset, offset + COMMUNITY_PAGE_SIZE - 1);

      if (filter !== 'all') {
        query = query.eq("activity_type", filter);
      }

      const { data, error } = await query;
      if (error) {
        console.error("Error loading community posts:", error);
        setCommunityPostsFailed(true);
      } else {
        // Fetch profiles for all unique user_ids
        const posts = data || [];
        if (posts.length > 0) {
          const userIds = [...new Set(posts.map(p => p.user_id))];
          const postIds = posts.map(p => p.id);
          const [{ data: profiles }, { data: corrRows }] = await Promise.all([
            supabase.from("profiles").select("id, display_name, avatar_url").in("id", userIds),
            supabase.from("community_corrections").select("post_id, is_ai").in("post_id", postIds),
          ]);
          const profileMap = {};
          (profiles || []).forEach(p => { profileMap[p.id] = p; });
          const countMap = {};
          const aiSet = new Set();
          (corrRows || []).forEach(c => {
            countMap[c.post_id] = (countMap[c.post_id] || 0) + 1;
            if (c.is_ai) aiSet.add(c.post_id);
          });
          posts.forEach(p => {
            p.profiles = profileMap[p.user_id] || { display_name: 'Learner', avatar_url: null };
            p.corrections_count = countMap[p.id] || 0;
            p.has_ai_feedback = aiSet.has(p.id);
          });
        }
        if (append) {
          setCommunityPosts(prev => {
            const existing = new Set(prev.map(p => p.id));
            const merged = [...prev];
            posts.forEach(p => { if (!existing.has(p.id)) merged.push(p); });
            return merged;
          });
        } else {
          setCommunityPosts(posts);
        }
        setCommunityHasMore(posts.length === COMMUNITY_PAGE_SIZE);
      }

      // Load user's reactions
      if (user) {
        const { data: reactions } = await supabase
          .from("community_reactions")
          .select("post_id, correction_id, reaction_type")
          .eq("user_id", user.id);

        if (reactions) {
          const rMap = {};
          reactions.forEach(r => {
            if (r.post_id) rMap[`post_${r.post_id}`] = r.reaction_type;
            if (r.correction_id) rMap[`corr_${r.correction_id}`] = r.reaction_type;
          });
          setUserReactions(rMap);
        }
      }
    } catch (err) {
      console.error("loadCommunityPosts error:", err);
    }
    setLoadingCommunityPosts(false);
    setLoadingMoreCommunityPosts(false);
  }

  async function loadMoreCommunityPosts() {
    if (loadingMoreCommunityPosts || !communityHasMore) return;
    await loadCommunityPosts(communityFilter, { append: true, offset: communityPosts.length });
  }

  async function submitCommunityPost(answerText, audioBase64 = null) {
    if (!user || !activeExerciseType || !dailyExercises) {
      console.error("submitCommunityPost: guard failed", { user: !!user, activeExerciseType, dailyExercises: !!dailyExercises });
      return;
    }
    setSubmittingPost(true);

    try {
      let exercises, currentExercise, promptText, questionId = null;

      if (activeExerciseType === 'read_aloud') {
        exercises = dailyExercises.read_aloud || [];
        currentExercise = exercises[activeExerciseIndex];
        promptText = currentExercise?.arabic_text || '';
      } else if (activeExerciseType === 'translate') {
        exercises = dailyExercises.translate || [];
        currentExercise = exercises[activeExerciseIndex];
        promptText = currentExercise?.english_text || '';
      } else {
        currentExercise = dailyExercises.daily_question;
        promptText = currentExercise?.question_en || '';
        questionId = currentExercise?.id;
      }

      const insertPayload = {
        user_id: user.id,
        activity_type: activeExerciseType,
        daily_question_id: questionId,
        prompt_text: promptText,
        answer_text: answerText || null,
        audio_url: audioBase64 || null,
      };

      const { error } = await supabase.from("community_posts").insert(insertPayload);

      if (error) {
        console.error("Error submitting post:", error);
        showInfoToast("Failed to post: " + (error.message || "Unknown error"), 'solar:danger-triangle-bold');
      } else {
        // Update completion count
        setUserCompletions(prev => ({ ...prev, [activeExerciseType]: (prev[activeExerciseType] || 0) + 1 }));
        if (promptText) {
          setCompletedPrompts(prev => {
            const next = new Set(prev);
            next.add(promptText);
            return next;
          });
        }

        // Always go back to feed after posting
        cleanupPreviewAudio();
        setCommunityView('feed');
        setActiveExerciseType(null);
        setActiveExerciseIndex(null);
        setCommunityTypedAnswer('');
        setRecordedAudio(null);
        communityExerciseRef.current = false;
        loadCommunityPosts(communityFilter);
      }
    } catch (err) {
      console.error("submitCommunityPost error:", err);
      showInfoToast("Something went wrong: " + (err.message || "Unknown error"), 'solar:danger-triangle-bold');
    }
    setSubmittingPost(false);
  }

  async function loadMyPosts() {
    if (!user) return;
    setLoadingMyPosts(true);
    try {
      const { data, error } = await supabase
        .from("community_posts")
        .select("*")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) {
        console.error("Error loading my posts:", error);
      } else {
        setMyPosts(data || []);
      }
    } catch (err) {
      console.error("loadMyPosts error:", err);
    }
    setLoadingMyPosts(false);
  }

  function showConfirm({ title, message, variant = 'danger', confirmLabel = 'Delete', cancelLabel = 'Cancel', onConfirm }) {
    setConfirmModal({ title, message, variant, confirmLabel, cancelLabel, onConfirm });
  }

  async function deleteMyCorrection(correctionId, postId) {
    if (!user) return;
    setDeletingCorrectionId(correctionId);
    try {
      const { error } = await supabase
        .from("community_corrections")
        .delete()
        .eq("id", correctionId)
        .eq("user_id", user.id);
      if (error) {
        console.error("Error deleting correction:", error);
        showInfoToast('Failed to delete correction', 'solar:danger-triangle-bold');
      } else {
        setPostCorrections(prev => prev.filter(c => c.id !== correctionId));
        if (postId) {
          setCommunityPosts(prev => prev.map(p =>
            p.id === postId ? { ...p, corrections_count: Math.max(0, (p.corrections_count || 0) - 1) } : p
          ));
        }
        showInfoToast('Correction deleted', 'solar:trash-bin-trash-bold');
      }
    } catch (err) {
      console.error("deleteMyCorrection error:", err);
    }
    setDeletingCorrectionId(null);
  }

  async function deleteMyPost(postId) {
    if (!user) return;
    setDeletingPostId(postId);
    try {
      const { error } = await supabase
        .from("community_posts")
        .delete()
        .eq("id", postId)
        .eq("user_id", user.id);
      if (error) {
        console.error("Error deleting post:", error);
        showInfoToast("Failed to delete: " + (error.message || "Unknown error"), 'solar:danger-triangle-bold');
      } else {
        setMyPosts(prev => prev.filter(p => p.id !== postId));
        setCommunityPosts(prev => prev.filter(p => p.id !== postId));
      }
    } catch (err) {
      console.error("deleteMyPost error:", err);
    }
    setDeletingPostId(null);
  }

  async function moderateCommunityItem({ targetType, targetId, postId = null, isAi = false, reason = '' }) {
    if (!user || !canManageCommunity) return;

    const key = `${targetType}_${targetId}`;
    setModeratingTargetKey(key);

    try {
      const { data, error } = await supabase.functions.invoke("moderate-community", {
        body: {
          target_type: targetType,
          target_id: targetId,
          reason,
        },
      });

      if (error || data?.error) {
        throw new Error(data?.error || error?.message || "Moderation failed.");
      }

      const resolvedPostId = data?.post_id || postId;
      const deletedAi = data?.is_ai ?? isAi;

      if (targetType === 'post') {
        setCommunityPosts(prev => prev.filter(post => post.id !== targetId));
        setMyPosts(prev => prev.filter(post => post.id !== targetId));

        if (selectedPost?.id === targetId) {
          closePostDetail();
        }
      } else {
        setPostCorrections(prev => prev.filter(corr => corr.id !== targetId));

        if (resolvedPostId) {
          setCommunityPosts(prev => prev.map(post => (
            post.id === resolvedPostId
              ? {
                ...post,
                corrections_count: Math.max(0, (post.corrections_count || 0) - 1),
                has_ai_feedback: deletedAi ? false : post.has_ai_feedback,
              }
              : post
          )));
          setSelectedPost(prev => (
            prev && prev.id === resolvedPostId
              ? { ...prev, has_ai_feedback: deletedAi ? false : prev.has_ai_feedback }
              : prev
          ));
        }
      }

      showInfoToast(targetType === 'post' ? 'Post deleted' : 'Correction deleted', 'solar:trash-bin-trash-bold');

      await loadCommunityPosts(communityFilter);
      if (showTeacherDashboard) {
        await loadTeacherDashboard();
      }
    } catch (err) {
      console.error("moderateCommunityItem error:", err);
      showInfoToast(err.message || "Moderation failed.", 'solar:danger-triangle-bold');
    } finally {
      setModeratingTargetKey(null);
    }
  }

  async function togglePerfectReaction(postId) {
    if (!user) return;
    const key = `post_${postId}`;
    const existing = userReactions[key];

    if (existing === 'perfect') {
      // Remove reaction
      await supabase.from("community_reactions")
        .delete()
        .eq("user_id", user.id)
        .eq("post_id", postId)
        .eq("reaction_type", "perfect");

      setUserReactions(prev => { const n = { ...prev }; delete n[key]; return n; });
      setCommunityPosts(prev => prev.map(p => p.id === postId ? { ...p, perfect_count: Math.max(0, p.perfect_count - 1) } : p));
    } else {
      // Add reaction
      await supabase.from("community_reactions").insert({
        user_id: user.id,
        post_id: postId,
        reaction_type: "perfect",
      });

      setUserReactions(prev => ({ ...prev, [key]: 'perfect' }));
      setCommunityPosts(prev => prev.map(p => p.id === postId ? { ...p, perfect_count: p.perfect_count + 1 } : p));
    }
  }

  async function openPostDetail(post) {
    setSelectedPost(post);
    setTransitionDirection("forward");
    setCommunityView('post_detail');
    setLoadingCorrections(true);

    const { data, error } = await supabase
      .from("community_corrections")
      .select("*")
      .eq("post_id", post.id)
      .order("created_at", { ascending: true });

    if (!error) {
      const corrections = data || [];
      if (corrections.length > 0) {
        const userIds = [...new Set(corrections.map(c => c.user_id))];
        const { data: profiles } = await supabase.from("profiles").select("id, display_name, avatar_url").in("id", userIds);
        const profileMap = {};
        (profiles || []).forEach(p => { profileMap[p.id] = p; });
        corrections.forEach(c => { c.profiles = profileMap[c.user_id] || { display_name: 'Learner', avatar_url: null }; });
      }
      setPostCorrections(corrections);
    }
    setLoadingCorrections(false);
  }

  async function requestAiFeedback(postId) {
    if (!user) return;
    setAiFeedbackLoading(prev => { const s = new Set(prev); s.add(postId); return s; });
    try {
      const { data: session } = await supabase.auth.getSession();
      const res = await fetch(`${SUPABASE_URL}/functions/v1/community-ai-feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session?.session?.access_token}`,
        },
        body: JSON.stringify({ post_id: postId }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 429 && json?.error === 'daily_limit') {
        setLimitModal({ title: 'AI feedback limit reached', message: json.message || "You've reached your daily limit. Come back tomorrow!" });
        return;
      }
      if (!res.ok && !json.skipped) {
        console.error("AI feedback failed:", json);
        showInfoToast(json.error || "AI feedback failed. Please try again.", 'solar:danger-triangle-bold');
        return;
      }

      // Mark this post as having AI feedback so the button disables everywhere
      setCommunityPosts(prev => prev.map(p => p.id === postId ? { ...p, has_ai_feedback: true, corrections_count: (p.corrections_count || 0) + 1 } : p));
      if (selectedPost?.id === postId) {
        setSelectedPost(prev => prev ? { ...prev, has_ai_feedback: true } : prev);
        // Reload corrections so the AI message appears in post detail
        const { data } = await supabase
          .from("community_corrections")
          .select("*")
          .eq("post_id", postId)
          .order("created_at", { ascending: true });
        if (data) {
          const userIds = [...new Set(data.map(c => c.user_id))];
          const { data: profiles } = await supabase.from("profiles").select("id, display_name, avatar_url").in("id", userIds);
          const profileMap = {};
          (profiles || []).forEach(p => { profileMap[p.id] = p; });
          data.forEach(c => { c.profiles = profileMap[c.user_id] || { display_name: 'Learner', avatar_url: null }; });
          setPostCorrections(data);
        }
      }
      // Success toast
      showInfoToast(json.skipped ? 'AI feedback already exists' : 'AI feedback ready!', 'solar:magic-stick-3-bold');
    } catch (e) {
      console.error("AI feedback request error:", e);
      showInfoToast("AI feedback failed. Please try again.", 'solar:danger-triangle-bold');
    } finally {
      setAiFeedbackLoading(prev => { const s = new Set(prev); s.delete(postId); return s; });
    }
  }

  async function submitCorrection(postId, audioBase64 = null) {
    if (!user || (!correctionText.trim() && !audioBase64)) return;
    setSubmittingCorrection(true);

    try {
      const insertPayload = {
        post_id: postId,
        user_id: user.id,
        correction_text: correctionText.trim() || (audioBase64 ? '[Voice feedback]' : ''),
      };
      if (audioBase64) insertPayload.audio_url = audioBase64;

      const { data, error } = await supabase
        .from("community_corrections")
        .insert(insertPayload)
        .select("*")
        .single();

      if (error) {
        if (handleRateLimitError({ error, fallbackTitle: 'Correction limit reached' })) return;
        console.error("Error submitting correction:", error);
        showInfoToast("Failed to post correction: " + (error.message || "Unknown error"), 'solar:danger-triangle-bold');
        return;
      }

      if (data) {
        data.profiles = userProfile || { display_name: 'Learner', avatar_url: null };
        setPostCorrections(prev => [...prev, data]);
        setCommunityPosts(prev => prev.map(p => p.id === postId ? { ...p, corrections_count: (p.corrections_count || 0) + 1 } : p));
        setCorrectionText('');
        cleanupPreviewAudio();
        setRecordedAudio(null);
        setCorrectionInputMode('text');
        correctionRecordingRef.current = false;
        communityExerciseRef.current = false;
      }
    } catch (err) {
      console.error("submitCorrection error:", err);
      showInfoToast("Something went wrong: " + (err.message || "Unknown error"), 'solar:danger-triangle-bold');
    } finally {
      setSubmittingCorrection(false);
    }
  }

  async function refreshCommunityFeed() {
    setRefreshingFeed(true);
    await Promise.all([
      loadCommunityPosts(communityFilter),
      loadDailyExercises(),
      loadLeaderboard(),
    ]);
    setRefreshingFeed(false);
  }

  async function loadLeaderboard() {
    try {
      const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const { data: posts } = await supabase
        .from("community_posts")
        .select("user_id")
        .gte("created_at", weekAgo);

      if (!posts || posts.length === 0) { setLeaderboard([]); return; }

      const countMap = {};
      posts.forEach(p => { countMap[p.user_id] = (countMap[p.user_id] || 0) + 1; });
      const sorted = Object.entries(countMap).sort((a, b) => b[1] - a[1]).slice(0, 5);
      const userIds = sorted.map(([id]) => id);

      const { data: profiles } = await supabase
        .from("profiles")
        .select("id, display_name, avatar_url")
        .in("id", userIds);

      const profileMap = {};
      (profiles || []).forEach(p => { profileMap[p.id] = p; });

      setLeaderboard(sorted.map(([id, count]) => ({
        user_id: id,
        count,
        display_name: profileMap[id]?.display_name || 'Learner',
        avatar_url: profileMap[id]?.avatar_url || null,
      })));
    } catch (err) {
      console.error("loadLeaderboard error:", err);
    }
  }

  async function toggleCorrectionVote(correctionId, voteType) {
    if (!user) return;
    const key = `corr_${correctionId}`;
    const existing = userReactions[key];

    if (existing === voteType) {
      await supabase.from("community_reactions")
        .delete()
        .eq("user_id", user.id)
        .eq("correction_id", correctionId)
        .eq("reaction_type", voteType);

      setUserReactions(prev => { const n = { ...prev }; delete n[key]; return n; });
      setPostCorrections(prev => prev.map(c => {
        if (c.id === correctionId) {
          return { ...c, [voteType === 'upvote' ? 'upvotes' : 'downvotes']: Math.max(0, c[voteType === 'upvote' ? 'upvotes' : 'downvotes'] - 1) };
        }
        return c;
      }));
    } else {
      // Remove old vote if switching
      if (existing) {
        await supabase.from("community_reactions")
          .delete()
          .eq("user_id", user.id)
          .eq("correction_id", correctionId);
      }

      await supabase.from("community_reactions").insert({
        user_id: user.id,
        correction_id: correctionId,
        reaction_type: voteType,
      });

      setUserReactions(prev => ({ ...prev, [key]: voteType }));
      setPostCorrections(prev => prev.map(c => {
        if (c.id === correctionId) {
          const updated = { ...c };
          if (voteType === 'upvote') {
            updated.upvotes = (updated.upvotes || 0) + 1;
            if (existing === 'downvote') updated.downvotes = Math.max(0, (updated.downvotes || 0) - 1);
          } else {
            updated.downvotes = (updated.downvotes || 0) + 1;
            if (existing === 'upvote') updated.upvotes = Math.max(0, (updated.upvotes || 0) - 1);
          }
          return updated;
        }
        return c;
      }));
    }
  }

  async function submitReport() {
    if (!user || !reportTarget || !reportReason.trim()) return;
    await supabase.from("community_reports").insert({
      reporter_id: user.id,
      post_id: reportTarget.type === 'post' ? reportTarget.id : null,
      correction_id: reportTarget.type === 'correction' ? reportTarget.id : null,
      reason: reportReason.trim(),
    });
    setShowReportModal(false);
    setReportTarget(null);
    setReportReason('');
  }

  function getTimeAgo(dateStr) {
    if (!dateStr) return 'Never';
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    return `${days}d ago`;
  }

  function formatAudioTime(sec) {
    if (!sec || !isFinite(sec)) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  function stripLeadingSentenceNumber(text) {
    if (!text) return '';
    return text.replace(/^[\s\u200e\u200f]*[\d٠-٩]+\s*[\.\)\-:]\s*/, '').trim();
  }

  function formatMinutesSpent(totalMinutes) {
    const mins = Math.max(0, Number(totalMinutes || 0));
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60);
    const remainder = mins % 60;
    if (remainder === 0) return `${hours}h`;
    return `${hours}h ${remainder}m`;
  }

  function formatDashboardDate(dateStr) {
    if (!dateStr) return 'No activity yet';
    return new Date(dateStr).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }

  function getTeacherLeaderboard(metric, limit = 3) {
    const students = teacherDashboardData?.students || [];
    return [...students]
      .sort((a, b) => {
        const aValue = Number(a?.stats?.[metric] || 0);
        const bValue = Number(b?.stats?.[metric] || 0);
        if (bValue !== aValue) return bValue - aValue;
        return (b?.stats?.active_days_last_30 || 0) - (a?.stats?.active_days_last_30 || 0);
      })
      .slice(0, limit);
  }

  function formatLeaderboardValue(metric, value) {
    if (metric === 'minutes_last_7_days') return formatMinutesSpent(value);
    if (metric === 'current_streak') return `${value || 0}d`;
    return `${value || 0}`;
  }

  async function playCommunityAudio(postId, audioUrl) {
    // If same post is playing, toggle pause/play
    if (playingPostId === postId && communityAudioRef.current) {
      if (communityAudioRef.current.paused) {
        communityAudioRef.current.play();
        setPlayingPostId(postId);
      } else {
        communityAudioRef.current.pause();
        setPlayingPostId(null);
      }
      return;
    }
    // Stop any existing audio
    if (communityAudioRef.current) {
      communityAudioRef.current.pause();
      communityAudioRef.current.removeAttribute('src');
    }
    const src = audioUrl.startsWith('data:') ? audioUrl : `data:audio/webm;base64,${audioUrl}`;

    // Decode audio data via AudioContext to get accurate duration
    // (WebM from MediaRecorder has broken duration metadata)
    let realDuration = 0;
    try {
      const res = await fetch(src);
      const arrayBuf = await res.arrayBuffer();
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const decoded = await audioCtx.decodeAudioData(arrayBuf);
      realDuration = decoded.duration;
      audioCtx.close();
    } catch (e) {
      console.warn('Could not decode audio for duration:', e);
    }

    const audio = new Audio(src);
    communityAudioRef.current = audio;
    comRealDurationRef.current = realDuration;
    setPlayingPostId(postId);
    setComAudioProgress(0);
    setComAudioTime(0);
    setComAudioDuration(realDuration);

    audio.addEventListener('timeupdate', () => {
      const dur = comRealDurationRef.current;
      const t = dur > 0 ? Math.min(audio.currentTime, dur) : audio.currentTime;
      setComAudioTime(t);
      if (dur > 0) setComAudioProgress(Math.min((t / dur) * 100, 100));
    });
    audio.addEventListener('ended', () => {
      setPlayingPostId(null);
      setComAudioProgress(0);
      setComAudioTime(0);
    });
    audio.play().catch(err => console.error("Audio play error:", err));
  }

  const comRealDurationRef = useRef(0);

  function seekCommunityAudio(val, postId) {
    if (playingPostId !== postId || !communityAudioRef.current) return;
    const dur = comRealDurationRef.current;
    if (dur > 0) {
      communityAudioRef.current.currentTime = (val / 100) * dur;
    }
  }

  // ---------- RECORDING PREVIEW PLAYER ----------

  function playPreviewAudio() {
    if (!recordedAudioUrl) return;
    if (previewAudioRef.current) {
      if (previewPlaying) {
        previewAudioRef.current.pause();
        setPreviewPlaying(false);
        return;
      }
      previewAudioRef.current.play();
      setPreviewPlaying(true);
      return;
    }
    const audio = new Audio(recordedAudioUrl);
    previewAudioRef.current = audio;
    setPreviewPlaying(true);
    setPreviewProgress(0);
    setPreviewTime(0);

    audio.addEventListener('timeupdate', () => {
      const dur = previewDurationRef.current;
      // Clamp to real duration — WebM metadata can report bogus currentTime
      const t = dur > 0 ? Math.min(audio.currentTime, dur) : audio.currentTime;
      setPreviewTime(t);
      if (dur > 0) setPreviewProgress(Math.min((t / dur) * 100, 100));
    });
    audio.addEventListener('ended', () => {
      setPreviewPlaying(false);
      setPreviewProgress(0);
      setPreviewTime(0);
    });
    audio.play().catch(err => console.error("Preview play error:", err));
  }

  function seekPreviewAudio(val) {
    if (!previewAudioRef.current) return;
    const dur = previewDurationRef.current;
    if (dur > 0) {
      previewAudioRef.current.currentTime = (val / 100) * dur;
    }
  }

  function cleanupPreviewAudio() {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current = null;
    }
    if (recordedAudioUrl) URL.revokeObjectURL(recordedAudioUrl);
    setRecordedAudioUrl(null);
    setPreviewPlaying(false);
    setPreviewProgress(0);
    setPreviewTime(0);
    setPreviewDuration(0);
    previewDurationRef.current = 0;
  }

  // ---------- WORD OF THE DAY FUNCTIONS ----------

  async function loadWordOfTheDay() {
    setLoadingWotd(true);
    setWotdPhase("intro");
    setWotdExampleIndex(0);

    try {
      // Cycle through whatever rows exist in word_of_the_day, ordered by order_index.
      // Anchored to UK midnight on 2026-02-05 so BST/GMT can't shift the rotation.
      const daysDiff = getUkDaysSince('2026-02-05T00:00:00Z');

      const { count: wordCount, error: countError } = await supabase
        .from("word_of_the_day")
        .select("id", { count: "exact", head: true });

      if (countError || !wordCount || wordCount < 1) {
        console.error("Error counting words of the day:", countError);
        return;
      }

      const rowOffset = getCycleOffset(daysDiff, wordCount);

      const { data: wordData, error: wordError } = await supabase
        .from("word_of_the_day")
        .select("*")
        .order("order_index", { ascending: true })
        .range(rowOffset, rowOffset)
        .single();

      if (wordError || !wordData) {
        console.error("Error loading word of the day:", wordError);
        return;
      }

      setCurrentWotd(wordData);
      const { data: examplesData } = await supabase
        .from("word_of_the_day_examples")
        .select("*")
        .eq("word_id", wordData.id)
        .order("order_index", { ascending: true });
      setWotdExamples(examplesData || []);
      // Prime TTS caches from any audio stored on the rows.
      // This is the cross-device fast path — first student of the day
      // populates these columns via writeback; everyone after gets the
      // audio inline with the word query, zero extra network.
      primeWotdAudio(wordData, examplesData || []);
    } catch (err) {
      console.error("Error in loadWordOfTheDay:", err);
    } finally {
      setLoadingWotd(false);
    }
  }

  // Prime client caches from audio_base64 columns on wotd rows.
  // For any row missing audio, kick off a background prewarm that
  // (a) returns the audio to cache here and
  // (b) asks the edge function to write it back onto the row for future users.
  function primeWotdAudio(wordRow, examplesRows) {
    if (!wordRow) return;
    const prewarm = (text, table, id) => {
      if (!text) return;
      if (scenarioTtsCache.current[text]) return;
      const persisted = getPersistTts(text);
      if (persisted) { scenarioTtsCache.current[text] = persisted; return; }
      // Fire-and-forget background prewarm
      supabase.functions.invoke("scenario-chat", {
        body: { action: "generate-tts", text, writeback: { table, id } }
      }).then(({ data, error }) => {
        if (error) return;
        const parsed = typeof data === 'string' ? JSON.parse(data) : data;
        if (parsed?.audioBase64) {
          scenarioTtsCache.current[text] = parsed.audioBase64;
          setPersistTts(text, parsed.audioBase64);
        }
      }).catch(() => {});
    };

    if (wordRow.audio_base64) {
      scenarioTtsCache.current[wordRow.arabic_text] = wordRow.audio_base64;
      setPersistTts(wordRow.arabic_text, wordRow.audio_base64);
    } else {
      prewarm(wordRow.arabic_text, "word_of_the_day", wordRow.id);
    }
    for (const ex of examplesRows) {
      if (ex.audio_base64) {
        scenarioTtsCache.current[ex.example_arabic] = ex.audio_base64;
        setPersistTts(ex.example_arabic, ex.audio_base64);
      } else {
        prewarm(ex.example_arabic, "word_of_the_day_examples", ex.id);
      }
    }
  }

  function resetWotdFlow() {
    setWotdPhase("intro");
    setCurrentWotd(null);
    setWotdExamples([]);
    setWotdExampleIndex(0);
    setLoadingWotd(false);
  }

  // ---------- SCENARIO CHAT FUNCTIONS ----------

  async function loadTodayScenario() {
    try {
      const { data, error } = await supabase.functions.invoke("scenario-chat", {
        body: { action: "get-scenario" }
      });
      if (!error && data) {
        const parsed = typeof data === 'string' ? JSON.parse(data) : data;
        console.log('Scenario loaded:', parsed);
        setScenarioData(parsed);
      } else {
        console.error('Scenario load error:', error);
      }
      // scenarioCompleted is now tracked via user_daily_stats sync on login.
    } catch (e) {
      console.error("Error loading scenario:", e);
    }
  }






  // ---------- PICTURE DESCRIBE FUNCTIONS ----------

  async function prefetchPicturePreview() {
    try {
      const { count } = await supabase
        .from("picture_describe_lessons")
        .select("*", { count: "exact", head: true });
      const totalLessons = count || 0;
      if (!totalLessons) return;
      const daysDiff = getUkDaysSince('2026-02-05T00:00:00Z');
      const lessonOffset = getCycleOffset(daysDiff, totalLessons);
      const { data: lesson } = await supabase
        .from("picture_describe_lessons")
        .select("image_url")
        .order("order_index", { ascending: true })
        .order("id", { ascending: true })
        .range(lessonOffset, lessonOffset)
        .maybeSingle();
      if (lesson?.image_url) setPicturePreviewUrl(lesson.image_url);
    } catch (e) {
      console.error("Error prefetching picture preview:", e);
    }
  }

  async function loadPictureOfTheDay() {
    setLoadingPictureLessons(true);
    try {
      // Get total count of picture lessons
      const { count } = await supabase
        .from("picture_describe_lessons")
        .select("*", { count: "exact", head: true });

      const totalLessons = count || 0;
      if (!totalLessons) return;

      // Calculate which lesson to show today (UK time)
      const daysDiff = getUkDaysSince('2026-02-05T00:00:00Z');
      const lessonOffset = getCycleOffset(daysDiff, totalLessons);

      // Fetch today's lesson
      const { data: lesson, error } = await supabase
        .from("picture_describe_lessons")
        .select("*")
        .order("order_index", { ascending: true })
        .order("id", { ascending: true })
        .range(lessonOffset, lessonOffset)
        .maybeSingle();

      if (error || !lesson) {
        console.error("Error loading picture of the day:", error);
        // Fallback to first lesson
        const { data: fallback } = await supabase
          .from("picture_describe_lessons")
          .select("*")
          .order("order_index", { ascending: true })
          .limit(1)
          .single();
        if (fallback) openPictureDescribeLesson(fallback);
      } else {
        openPictureDescribeLesson(lesson);
      }
    } catch (err) {
      console.error("Error in loadPictureOfTheDay:", err);
    } finally {
      setLoadingPictureLessons(false);
    }
  }

  async function openPictureDescribeLesson(lesson) {
    setActivePictureLesson(lesson);
    setPicturePhase("intro");
    setPictureVocabIndex(0);
    setPictureTranscript("");
    setPictureMatchPercent(0);
    setPictureMatchedWords([]);
    setPictureMissedWords([]);
    setShowPictureHint(false);

    // Load vocab for this lesson
    try {
      const { data, error } = await supabase
        .from("picture_describe_vocab")
        .select("*")
        .eq("lesson_id", lesson.id)
        .order("order_index", { ascending: true });

      if (error) {
        console.error("Error loading picture vocab:", error);
        setPictureVocab([]);
      } else {
        setPictureVocab(data || []);
      }
    } catch (err) {
      console.error("Error in openPictureDescribeLesson:", err);
      setPictureVocab([]);
    }
  }

  function openPictureDescribePractice() {
    if (!pictureCompleted) {
      markPictureCompletedForToday();
    }
    setShowPictureHint(false);
    setPicturePhase("picture");
  }

  // Strip common Arabic clitic prefixes ("ال", "و", "ف", "ب", "ل", "ك")
  // so "والكتاب" / "بالكتاب" / "الكتاب" all match against vocab "كتاب".
  // Also drops a single trailing "ه" / "ي" / "ك" / "نا" possessive suffix.
  const stripArabicAffixes = (w) => {
    if (!w) return w;
    let out = w;
    // leading prefixes — strip up to one cluster
    out = out.replace(/^(?:و|ف|ب|ل|ك|س)?(?:ال)?/, "");
    // trailing single-letter pronoun suffixes
    out = out.replace(/(?:ه|ي|ك|نا)$/, "");
    return out;
  };

  // Calculate vocab match against the lesson's target vocab list.
  // Match if the (normalized + affix-stripped) vocab word appears as a stem
  // anywhere in the (normalized) transcript — handling the common ال / و / ف / ب / ل / ك prefixes.
  function calculateVocabMatch(transcript) {
    const normalizedTranscript = normalizeArabic(transcript);
    const transcriptTokens = normalizedTranscript.split(/\s+/).filter(Boolean);
    const transcriptStems = transcriptTokens.map(stripArabicAffixes);

    let matchCount = 0;
    const matched = [];
    const missed = [];

    pictureVocab.forEach(item => {
      const normalizedWord = normalizeArabic(item.arabic_text || item.arabic);
      const vocabTokens = normalizedWord.split(/\s+/).filter(Boolean);

      // A vocab entry counts as "used" if every token in it has a matching
      // stem in the transcript (handles single words AND multi-word phrases).
      const isMatch = vocabTokens.every(vt => {
        const vStem = stripArabicAffixes(vt);
        if (!vStem) return false;
        return (
          transcriptTokens.some(tt => tt === vt || tt.includes(vStem)) ||
          transcriptStems.some(ts => ts === vStem || ts.includes(vStem))
        );
      });

      if (isMatch) {
        matchCount++;
        matched.push(item);
      } else {
        missed.push(item);
      }
    });

    const percent = pictureVocab.length > 0
      ? Math.round((matchCount / pictureVocab.length) * 100)
      : 0;

    return { percent, matched, missed };
  }

  // Ensures the OS-level mic permission is granted on native Android/iOS before
  // calling getUserMedia. Without this, the Capacitor WebView often fails silently
  // on first use until the user grants permission via the VoiceRecorder plugin
  // somewhere else in the app (e.g. the lesson speaking exercises).
  const ensureMicPermission = async () => {
    if (!Capacitor.isNativePlatform()) return true;
    try {
      const permission = await VoiceRecorder.requestAudioRecordingPermission();
      return !!permission?.value;
    } catch (e) {
      console.warn('Mic permission request failed:', e);
      return false;
    }
  };

  // Start recording for picture describe
  const startPictureRecording = async () => {
    // A recording that is discarded must not come back as feedback later.
    const session = ++pictureSessionRef.current;
    const isDiscarded = () => session !== pictureSessionRef.current;
    try {
      setSpeechError("");

      const granted = await ensureMicPermission();
      if (!granted) {
        setSpeechError("Microphone permission denied. Please enable it in your device settings.");
        return;
      }

      audioChunksRef.current = [];
      setPictureRecording(true);

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (isDiscarded()) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }

      // Detect best supported mimeType for this device
      const mimeTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4',
        ''  // fallback: let browser pick
      ];
      let selectedMime = '';
      for (const mime of mimeTypes) {
        if (!mime || (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime))) {
          selectedMime = mime;
          break;
        }
      }
      console.log('Picture recording: using mimeType:', selectedMime || '(browser default)');

      const recorderOptions = selectedMime ? { mimeType: selectedMime } : {};
      const mediaRecorder = new MediaRecorder(stream, recorderOptions);

      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        console.log('Picture ondataavailable: size =', event.data.size);
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        // Stop all tracks to release the microphone
        stream.getTracks().forEach(track => track.stop());
        if (isDiscarded()) return;

        console.log('Picture recording stopped. Chunks:', audioChunksRef.current.length,
          'Total size:', audioChunksRef.current.reduce((sum, c) => sum + c.size, 0));

        const blobType = selectedMime || 'audio/webm;codecs=opus';
        const audioBlob = new Blob(audioChunksRef.current, { type: blobType });
        console.log('Picture audioBlob size:', audioBlob.size);

        if (audioBlob.size < 100) {
          console.error('Picture recording: audio blob is too small, likely empty recording');
          setSpeechError('Recording captured no audio. Please check your microphone permissions.');
          setPictureCheckingAnswer(false);
          return;
        }

        // Check audio volume before sending — detect silence client-side
        try {
          const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
          const arrayBuffer = await audioBlob.arrayBuffer();
          const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
          const channelData = audioBuffer.getChannelData(0);
          // Calculate RMS (root mean square) volume
          let sumSquares = 0;
          for (let i = 0; i < channelData.length; i++) {
            sumSquares += channelData[i] * channelData[i];
          }
          const rms = Math.sqrt(sumSquares / channelData.length);
          console.log('Picture audio RMS volume:', rms);
          audioCtx.close();
          if (isDiscarded()) return;

          // RMS below 0.01 means effectively silence
          if (rms < 0.01) {
            console.log('Picture recording: detected silence (RMS too low)');
            setPictureCheckingAnswer(false);
            setPicturePhase("silence");
            return;
          }
        } catch (e) {
          console.warn('Audio volume check failed, proceeding anyway:', e);
        }

        // Convert blob to base64
        const reader = new FileReader();
        reader.onloadend = async () => {
          const base64String = reader.result;
          const base64Audio = base64String.split(',')[1];
          console.log('Picture base64 audio length:', base64Audio?.length);

          // Send to backend for transcription
          await processPictureAudio(base64Audio, isDiscarded);
        };
        reader.readAsDataURL(audioBlob);
      };

      mediaRecorder.start(); // no timeslice — single buffer for correct WebM timestamps
      console.log('Picture describe recording started');

      // Start countdown timer
      setPictureRecordingTime(0);
      pictureTimerRef.current = setInterval(() => {
        setPictureRecordingTime(prev => {
          const next = prev + 1;
          if (next >= PICTURE_MAX_RECORD_SECONDS) {
            // Auto-stop at 2 minutes
            if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
              mediaRecorderRef.current.stop();
              setPictureRecording(false);
              setPictureCheckingAnswer(true);
            }
            clearInterval(pictureTimerRef.current);
          }
          return next;
        });
      }, 1000);
    } catch (err) {
      console.error("Start picture recording error:", err);
      setSpeechError("Failed to start recording: " + (err.message || err));
      setPictureRecording(false);
    }
  };

  const stopPictureRecording = async () => {
    try {
      // Clear the timer
      if (pictureTimerRef.current) {
        clearInterval(pictureTimerRef.current);
        pictureTimerRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
        setPictureRecording(false);
        setPictureCheckingAnswer(true);
        console.log('Picture describe recording stopped');
      }
    } catch (e) {
      console.error('Failed to stop picture recording:', e);
      setSpeechError('Failed to stop recording: ' + (e.message || e));
      setPictureRecording(false);
    }
  };

  // Process audio and check against vocab
  const processPictureAudio = async (audioBase64, isDiscarded) => {
    if (isDiscarded()) return;
    if (!audioBase64 || audioBase64.length > MAX_AUDIO_BASE64_LENGTH) {
      setSpeechError("Recording is too long. Please try a shorter recording.");
      setPictureCheckingAnswer(false);
      return;
    }

    try {
      // Start animated analysis steps
      setAnalysisStep(0);
      analysisTimerRef.current = setInterval(() => {
        setAnalysisStep(prev => prev + 1);
      }, 2000);

      // Single call: transcribe audio + get AI feedback in one Gemini request
      const { data, error } = await supabase.functions.invoke(
        "speech-check",
        {
          body: {
            audioBase64: audioBase64,
            exerciseType: "picture-describe",
            vocabList: pictureVocab.map(v => v.arabic_text),
            lessonContext: activePictureLesson?.title || "",
            imageDescription: activePictureLesson?.image_description || ""
          }
        }
      );

      if (isDiscarded()) return;

      // Clear analysis timer
      if (analysisTimerRef.current) { clearInterval(analysisTimerRef.current); analysisTimerRef.current = null; }

      if (data?.error === 'daily_limit') {
        setLimitModal({ title: 'Speech check limit reached', message: data.message });
        setPictureCheckingAnswer(false);
        return;
      }
      if (error && handleRateLimitError({ error, fallbackTitle: 'Speech check limit reached' })) {
        setPictureCheckingAnswer(false);
        return;
      }
      if (error) {
        console.error("Picture speech check error:", error);
        setSpeechError("Failed to process audio: " + error.message);
        setPictureCheckingAnswer(false);
        return;
      }

      const parsed = typeof data === "string" ? JSON.parse(data) : data;
      console.log("Picture describe FULL response:", JSON.stringify(parsed, null, 2));
      
      // Check for edge function error (returns ok:false with _error)
      if (parsed?.ok === false && parsed?._error) {
        console.error("Picture describe API error:", parsed._error);
        setSpeechError("AI error: " + parsed._error);
        setPictureCheckingAnswer(false);
        return;
      }

      // CHECK 1: AI detected non-Arabic language
      if (parsed?.is_arabic === false) {
        console.log("AI detected non-Arabic speech:", parsed.language_detected, "transcript:", parsed.transcript);
        setPictureCheckingAnswer(false);
        setPicturePhase("not_arabic");
        return;
      }

      const transcript = parsed?.transcript || "";

      console.log("Picture describe transcript:", transcript);
      setPictureTranscript(transcript);

      // CHECK 2: Silence / too few words
      const trimmed = transcript.trim();
      const wordCount = trimmed ? trimmed.split(/\s+/).length : 0;
      console.log("Picture describe word count:", wordCount);

      if (!trimmed || wordCount <= 2) {
        setPictureCheckingAnswer(false);
        setPicturePhase("silence");
        return;
      }

      // CHECK 3: Fallback — verify transcript actually contains Arabic characters
      const arabicChars = (trimmed.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g) || []).length;
      const totalLetters = (trimmed.match(/[a-zA-Z\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g) || []).length;
      const arabicRatio = totalLetters > 0 ? arabicChars / totalLetters : 0;
      console.log("Arabic ratio:", arabicRatio, "arabic:", arabicChars, "total:", totalLetters);
      if (arabicRatio < 0.5) {
        setPictureCheckingAnswer(false);
        setPicturePhase("not_arabic");
        return;
      }

      // CLIENT-SIDE too-short detection (under 8 words)
      if (wordCount < 8) {
        setPictureCheckingAnswer(false);
        setPicturePhase("too_short");
        return;
      }

      // Calculate match percentage
      const { percent, matched, missed } = calculateVocabMatch(transcript);
      setPictureMatchPercent(percent);
      setPictureMatchedWords(matched);
      setPictureMissedWords(missed);

      // Always go to feedback phase
      setPicturePhase("feedback");
      setPictureFeedbackIndex(0);
      triggerHaptic();

      setPictureCheckingAnswer(false);

      // Store rating label (fair/good/excellent)
      setPictureScore(parsed.rating || null);

      // Process AI feedback steps from the response
      if (parsed?.steps && Array.isArray(parsed.steps)) {
        // Remove any AI-generated speak_challenge (we use DB follow-up instead)
        let steps = parsed.steps.filter(s => s.type !== 'speak_challenge');

        // Override the AI's vocab_check with locally-computed values from the
        // actual vocab list. The model has been observed inventing words that
        // weren't in pictureVocab; the local check is grounded and trustworthy.
        const localUsed = matched.map(w => w.arabic_text || w.arabic);
        const localMissed = missed.map(w => w.arabic_text || w.arabic);
        let foundVocabStep = false;
        steps = steps.map(s => {
          if (s.type === 'vocab_check') {
            foundVocabStep = true;
            return { ...s, used: localUsed, missed: localMissed };
          }
          return s;
        });
        if (!foundVocabStep) {
          steps.push({
            type: 'vocab_check',
            used: localUsed,
            missed: localMissed,
            analysis: `You used ${percent}% of the target vocabulary.`,
          });
        }

        // Append DB follow-up question as the last step
        if (activePictureLesson?.follow_up_question) {
          steps.push({
            type: 'speak_challenge',
            prompt: activePictureLesson.follow_up_question,
            promptTranslation: activePictureLesson.follow_up_translation || '',
            starterWords: activePictureLesson.follow_up_starters || []
          });
        }

        setPictureFeedbackSteps(steps);
        // Vocab stats come from the locally-computed match — single source of truth.
        setPictureVocabStats({ vocabUsed: matched.length, vocabTotal: pictureVocab.length });
      } else {
        // Fallback: create basic feedback from old format
        const fallbackSteps = [];
        if (parsed?.feedback) {
          fallbackSteps.push({ type: 'segment', snippet: transcript, analysis: parsed.feedback, tip: null });
        }
        if (parsed?.corrections?.length > 0) {
          parsed.corrections.forEach(c => {
            fallbackSteps.push({ type: 'segment', snippet: c.said, analysis: c.explanation, tip: `Better: ${c.better}` });
          });
        }
        fallbackSteps.push({ type: 'vocab_check', used: matched.map(w => w.arabic_text || w.arabic), missed: missed.map(w => w.arabic_text || w.arabic), analysis: `You used ${percent}% of the target vocabulary.` });
        // Append DB follow-up question
        if (activePictureLesson?.follow_up_question) {
          fallbackSteps.push({
            type: 'speak_challenge',
            prompt: activePictureLesson.follow_up_question,
            promptTranslation: activePictureLesson.follow_up_translation || '',
            starterWords: activePictureLesson.follow_up_starters || []
          });
        }
        setPictureFeedbackSteps(fallbackSteps);
        const fallbackPercent = parsed?.overallScore ?? percent;
        setPictureScore(fallbackPercent >= 75 ? 'excellent' : fallbackPercent >= 50 ? 'good' : 'fair');
      }
    } catch (err) {
      console.error("Error processing picture audio:", err);
      if (isDiscarded()) return;
      if (analysisTimerRef.current) { clearInterval(analysisTimerRef.current); analysisTimerRef.current = null; }
      setSpeechError("Error processing audio");
      setPictureCheckingAnswer(false);
    }
  };

  // Fetch AI feedback from Gemini via edge function
  const fetchAiFeedback = async ({ transcript, exerciseType, expectedText, vocabList, lessonContext }) => {
    setLoadingAiFeedback(true);
    setAiFeedback(null);
    try {
      const { data, error } = await supabase.functions.invoke("ai-feedback", {
        body: { transcript, exerciseType, expectedText, vocabList, lessonContext }
      });
      if (data?.error === 'daily_limit') {
        setLimitModal({ title: 'AI feedback limit reached', message: data.message });
        setLoadingAiFeedback(false);
        return;
      }
      if (error) {
        if (handleRateLimitError({ error, fallbackTitle: 'AI feedback limit reached' })) { setLoadingAiFeedback(false); return; }
        console.error("AI feedback error:", error);
        setLoadingAiFeedback(false);
        return;
      }
      const parsed = typeof data === "string" ? JSON.parse(data) : data;
      console.log("AI feedback:", parsed);
      setAiFeedback(parsed);
    } catch (err) {
      console.error("AI feedback exception:", err);
    }
    setLoadingAiFeedback(false);
  };

  function cancelPictureRecording() {
    pictureSessionRef.current += 1;
    if (pictureTimerRef.current) { clearInterval(pictureTimerRef.current); pictureTimerRef.current = null; }
    if (analysisTimerRef.current) { clearInterval(analysisTimerRef.current); analysisTimerRef.current = null; }
    if (mediaRecorderRef.current?.state && mediaRecorderRef.current.state !== 'inactive') {
      try { mediaRecorderRef.current.stop(); } catch { /* already stopped */ }
    }
    setPictureRecording(false);
    setPictureCheckingAnswer(false);
    setPictureRecordingTime(0);
  }

  function exitPictureToHome() {
    setTransitionDirection("back");
    setPracticeMode(null);
    resetPictureDescribeFlow();
  }

  // Step back through Picture of the Day one screen at a time. Work that would
  // be lost asks first.
  function pictureBackOneStep() {
    if (!activePictureLesson || loadingPictureLessons) return exitPictureToHome();
    const showWords = () => {
      setSpeechError("");
      setTransitionDirection("back");
      setPicturePhase("vocab");
    };
    switch (picturePhase) {
      case "vocab":
        setTransitionDirection("back");
        if (pictureVocabIndex > 0) setPictureVocabIndex((index) => Math.max(0, index - 1));
        else setPicturePhase("intro");
        return;
      case "picture":
        if (!pictureRecording && !pictureCheckingAnswer) return showWords();
        showConfirm({
          title: 'Discard this recording?',
          message: 'You can record your description again.',
          variant: 'warning',
          confirmLabel: 'Discard',
          cancelLabel: 'Keep it',
          onConfirm: () => { cancelPictureRecording(); showWords(); },
        });
        return;
      case "silence":
      case "not_arabic":
      case "too_short":
        setTransitionDirection("back");
        setPicturePhase("picture");
        return;
      case "feedback":
        showConfirm({
          title: 'Leave your feedback?',
          message: "You won't be able to see it again.",
          variant: 'warning',
          confirmLabel: 'Leave',
          cancelLabel: 'Stay',
          onConfirm: exitPictureToHome,
        });
        return;
      default:
        exitPictureToHome();
    }
  }

  function resetPictureDescribeFlow() {
    cancelPictureRecording();
    setSpeechError("");
    setPicturePhase("lessons");
    setActivePictureLesson(null);
    setPictureVocab([]);
    setPictureVocabIndex(0);
    setPictureTranscript("");
    setPictureMatchPercent(0);
    setPictureMatchedWords([]);
    setPictureMissedWords([]);
    setShowPictureHint(false);
    setPictureRecording(false);
    setPictureCheckingAnswer(false);
    setAiFeedback(null);
    setLoadingAiFeedback(false);
    setPictureFeedbackSteps([]);
    setPictureFeedbackIndex(0);
    setPictureScore(null);
    setPictureVocabStats(null);
    setChallengeRecording(false);
    setChallengeCompleted({});
    setChallengeResult({});
    setChallengeChecking(false);
    setAnalysisStep(0);
    if (analysisTimerRef.current) { clearInterval(analysisTimerRef.current); analysisTimerRef.current = null; }
    if (challengeRecorderRef.current) {
      try { challengeRecorderRef.current.stop(); } catch { }
      challengeRecorderRef.current = null;
    }
    if (challengeStreamRef.current) {
      challengeStreamRef.current.getTracks().forEach(t => t.stop());
      challengeStreamRef.current = null;
    }
    setPictureRecordingTime(0);
    if (pictureTimerRef.current) {
      clearInterval(pictureTimerRef.current);
      pictureTimerRef.current = null;
    }
  }

  // Challenge mic helpers — actually evaluate via Gemini
  const startChallengeRecording = async (stepIdx) => {
    const session = pictureSessionRef.current;
    const isDiscarded = () => session !== pictureSessionRef.current;
    try {
      const granted = await ensureMicPermission();
      if (!granted) {
        setChallengeResult(prev => ({ ...prev, [stepIdx]: { good: false, feedback: "Microphone permission denied. Please enable it in your device settings." } }));
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (isDiscarded()) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      challengeStreamRef.current = stream;
      const recorder = new MediaRecorder(stream);
      challengeRecorderRef.current = recorder;
      const chunks = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.onstop = async () => {
        if (isDiscarded()) return;
        const blob = new Blob(chunks, { type: 'audio/webm' });

        // Check audio volume — detect silence before sending to AI
        try {
          const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
          const arrayBuffer = await blob.arrayBuffer();
          const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
          const channelData = audioBuffer.getChannelData(0);
          let sumSq = 0;
          for (let i = 0; i < channelData.length; i++) sumSq += channelData[i] * channelData[i];
          const rms = Math.sqrt(sumSq / channelData.length);
          audioCtx.close();
          if (rms < 0.01) {
            setChallengeResult(prev => ({ ...prev, [stepIdx]: { good: false, feedback: "We didn't hear anything — tap the mic and try again.", silent: true } }));
            setChallengeChecking(false);
            return;
          }
        } catch (e) { console.warn('Challenge audio check failed:', e); }

        const reader = new FileReader();
        reader.onloadend = async () => {
          const base64 = reader.result;
          setChallengeChecking(true);
          try {
            const step = pictureFeedbackSteps[stepIdx];
            const isSpeakChallenge = step.type === 'speak_challenge';
            const expectedText = step.type === 'correction_challenge'
              ? step.corrected
              : (step.prompt || step.hint || "");
            const { data, error } = await supabase.functions.invoke("speech-check", {
              body: {
                audioBase64: base64,
                exerciseType: isSpeakChallenge ? "speak-check" : "challenge-check",
                expectedText: expectedText
              }
            });
            if (data?.error === 'daily_limit') {
              setLimitModal({ title: 'Speech check limit reached', message: data.message });
              setChallengeChecking(false);
              return;
            }
            if (error && handleRateLimitError({ error, fallbackTitle: 'Speech check limit reached' })) {
              setChallengeChecking(false);
              return;
            }
            if (!error && data) {
              const parsed = typeof data === "string" ? JSON.parse(data) : data;
              const pass = parsed?.pass === true;
              const isSilent = !parsed?.transcript || parsed.transcript.trim() === "";
              const feedback = isSilent
                ? "We didn't hear anything — tap the mic and try speaking in Arabic."
                : (parsed?.feedback || (pass ? "Good!" : "That wasn't quite right."));
              setChallengeResult(prev => ({
                ...prev,
                [stepIdx]: { good: pass, feedback, silent: isSilent }
              }));

              if (pass) {
                triggerSuccessFeedback();
                setChallengeCompleted(prev => ({ ...prev, [stepIdx]: true }));
              } else {
                triggerHaptic();
                // Speak challenges: one attempt only — mark completed on failure
                // Correction challenges: allow retry
                if (isSpeakChallenge && !isSilent) {
                  setChallengeCompleted(prev => ({ ...prev, [stepIdx]: true }));
                }
              }
            } else {
              // Network/edge error — be honest
              setChallengeResult(prev => ({ ...prev, [stepIdx]: { good: false, feedback: "Couldn't evaluate — please try again." } }));
            }
          } catch {
            setChallengeResult(prev => ({ ...prev, [stepIdx]: { good: false, feedback: "Couldn't evaluate — please try again." } }));
          }
          setChallengeChecking(false);
        };
        reader.readAsDataURL(blob);
      };
      recorder.start();
      setChallengeRecording(true);

      // Auto-stop: 60s for speak_challenge follow-up, 10s for correction
      const step = pictureFeedbackSteps[stepIdx];
      const timeout = step?.type === 'speak_challenge' ? 60000 : 10000;
      setTimeout(() => {
        if (challengeRecorderRef.current?.state === 'recording') {
          stopChallengeRecording(stepIdx);
        }
      }, timeout);
    } catch (err) {
      console.error("Challenge mic error:", err);
      setChallengeCompleted(prev => ({ ...prev, [stepIdx]: true }));
      setChallengeResult(prev => ({ ...prev, [stepIdx]: { good: false, feedback: "Couldn't access mic." } }));
    }
  };

  const stopChallengeRecording = (stepIdx) => {
    if (challengeRecorderRef.current?.state === 'recording') {
      challengeRecorderRef.current.stop();
    }
    if (challengeStreamRef.current) {
      challengeStreamRef.current.getTracks().forEach(t => t.stop());
      challengeStreamRef.current = null;
    }
    challengeRecorderRef.current = null;
    setChallengeRecording(false);
  };

  // ---------- LOAD PROGRESS WHEN USER CHANGES ----------

  useEffect(() => {
    async function fetchProgress() {
      if (!user) {
        setLessonProgress([]);
        setSpeakingLessonProgress([]);
        return;
      }

      // Load book lesson progress
      const { data, error } = await supabase
        .from("lesson_progress")
        .select("lesson_id, hearts_left, completed_at");

      if (error) {
        console.error("Error loading lesson progress:", JSON.stringify(error));
        setLessonProgress([]);
      } else {
        setLessonProgress(data || []);
      }

      // Load speaking lesson progress
      const { data: speakingData, error: speakingError } = await supabase
        .from("speaking_lesson_progress")
        .select("speaking_lesson_id, completed_at");

      if (speakingError) {
        console.error("Error loading speaking lesson progress:", JSON.stringify(speakingError));
        setSpeakingLessonProgress([]);
      } else {
        setSpeakingLessonProgress(speakingData || []);
      }
    }

    fetchProgress();
    loadTodayScenario();
    prefetchPicturePreview();
  }, [user]);

  // Reset quiz state
  function resetQuiz() {
    setQuizActive(false);
    setCurrentQuestionIndex(0);
    setHearts(5);
    setSelectedOptionId(null);
    setAnswerResult(null);
    setQuizFinished(false);
    setHasAnswered(false);
  }

  // Browser Speech Recognition helper
  const startBrowserSpeech = () => {
    setSpeechError("");

    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setSpeechError("Speech recognition not supported on this device/browser.");
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = "ar-SA"; // Arabic
    recognition.interimResults = true;
    recognition.continuous = false;

    setSpokenText("");
    setIsListening(true);

    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      setSpokenText(transcript.trim());
    };

    recognition.onerror = (event) => {
      setSpeechError(event.error || "Speech recognition error");
      setIsListening(false);
    };

    recognition.onend = () => {
      setIsListening(false);
    };

    recognition.start();
  };

  // Voice Recording using Web MediaRecorder API (outputs WEBM_OPUS for Google STT)
  const startRecording = async () => {
    try {
      setSpeechError("");
      audioChunksRef.current = [];
      cleanupPreviewAudio();
      setRecordedAudio(null);
      window.speechSynthesis?.cancel();
      if (_sharedAudioCtx && _sharedAudioCtx.state === 'running') {
        try { await _sharedAudioCtx.suspend(); } catch (_) {}
      }
      if (mediaRecorderRef.current?.stream) {
        mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
      }
      mediaRecorderRef.current = null;

      if (Capacitor.isNativePlatform()) {
        const permission = await VoiceRecorder.requestAudioRecordingPermission();
        if (!permission?.value) {
          setSpeechError("Microphone permission denied. Please enable it in your device settings.");
          return;
        }

        const status = await VoiceRecorder.getCurrentStatus().catch(() => ({ status: 'NONE' }));
        if (status.status === 'RECORDING' || status.status === 'PAUSED' || status.status === 'INTERRUPTED') {
          await VoiceRecorder.stopRecording().catch(() => null);
        }

        await VoiceRecorder.startRecording();
        nativeRecorderActiveRef.current = true;
        setIsRecording(true);
        console.log('Native recording started');

        if (practiceMode === 'speaking') {
          setTimeout(() => {
            if (nativeRecorderActiveRef.current) {
              stopRecording();
            }
          }, 10000);
        }

        if (communityExerciseRef.current && (activeExerciseType || correctionRecordingRef.current)) {
          const maxSec = activeExerciseType === 'daily_question' ? 60 : 20;
          setRecordingCountdown(maxSec);
          recordingIntervalRef.current = setInterval(() => {
            setRecordingCountdown(prev => {
              if (prev <= 1) return 0;
              return prev - 1;
            });
          }, 1000);
          recordingTimerRef.current = setTimeout(() => {
            if (nativeRecorderActiveRef.current) {
              stopRecording();
            }
          }, maxSec * 1000);
        }
        return;
      }

      // Request microphone permission explicitly first
      try {
        const permResult = await navigator.permissions.query({ name: 'microphone' });
        if (permResult.state === 'denied') {
          setSpeechError("Microphone permission denied. Please enable it in your device settings.");
          return;
        }
      } catch (permErr) {
        // permissions.query may not be supported — continue anyway
        console.log('Permissions API not supported, will request via getUserMedia');
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // Check if audio/webm is supported, fall back to default
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      const mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);

      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        // Stop all tracks to release the microphone
        stream.getTracks().forEach(track => track.stop());

        // If recording was cancelled (user backed out), discard everything
        if (recordingCancelledRef.current) {
          recordingCancelledRef.current = false;
          audioChunksRef.current = [];
          return;
        }

        const recordedMime = mediaRecorder.mimeType || 'audio/webm;codecs=opus';
        const audioBlob = new Blob(audioChunksRef.current, { type: recordedMime });

        // Create blob URL for audio preview playback
        const blobUrl = URL.createObjectURL(audioBlob);
        setRecordedAudioUrl(blobUrl);

        // Decode to get accurate duration for preview player
        try {
          const arrayBuf = await audioBlob.arrayBuffer();
          const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
          const decoded = await audioCtx.decodeAudioData(arrayBuf);
          setPreviewDuration(decoded.duration);
          previewDurationRef.current = decoded.duration;
          audioCtx.close();
        } catch (e) {
          console.warn('Could not decode audio for preview duration:', e);
        }

        // Convert blob to base64
        const reader = new FileReader();
        reader.onloadend = () => {
          const base64String = reader.result;
          const base64Audio = base64String.split(',')[1];
          console.log('Audio recorded (' + recordedMime + ' base64), length:', base64Audio.length);
          handleRecordedAudio(base64Audio, recordedMime);
        };
        reader.readAsDataURL(audioBlob);
      };

      mediaRecorder.start();
      setIsRecording(true);
      console.log('Recording started (' + (mimeType || 'default') + ')');

      if (practiceMode === 'speaking') {
        setTimeout(() => {
          if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
            stopRecording();
          }
        }, 10000);
      }

      // Community exercise / correction feedback recording limits
      if (communityExerciseRef.current && (activeExerciseType || correctionRecordingRef.current)) {
        const maxSec = activeExerciseType === 'daily_question' ? 60 : 20;
        setRecordingCountdown(maxSec);
        // Countdown interval
        recordingIntervalRef.current = setInterval(() => {
          setRecordingCountdown(prev => {
            if (prev <= 1) return 0;
            return prev - 1;
          });
        }, 1000);
        // Auto-stop timeout
        recordingTimerRef.current = setTimeout(() => {
          if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
            stopRecording();
          }
        }, maxSec * 1000);
      }
    } catch (err) {
      console.error("Start recording error:", err);
      const errText = String(err?.code || err?.message || err?.name || err);
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError' || errText.includes('MISSING_PERMISSION')) {
        setSpeechError("Microphone access denied. Please allow microphone permission in your device settings.");
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        setSpeechError("No microphone found on this device.");
      } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError' || errText.includes('MICROPHONE_BEING_USED')) {
        setSpeechError("The microphone could not start. Close any voice/audio screen, wait a moment, and try again.");
      } else {
        setSpeechError("Failed to start recording: " + (err.message || err));
      }
    }
  };

  const stopRecording = async () => {
    // Clear community recording timers
    if (recordingTimerRef.current) { clearTimeout(recordingTimerRef.current); recordingTimerRef.current = null; }
    if (recordingIntervalRef.current) { clearInterval(recordingIntervalRef.current); recordingIntervalRef.current = null; }
    setRecordingCountdown(null);
    try {
      if (nativeRecorderActiveRef.current) {
        const recording = await VoiceRecorder.stopRecording();
        nativeRecorderActiveRef.current = false;
        setIsRecording(false);

        const value = recording?.value;
        if (!recordingCancelledRef.current) {
          handleRecordedAudio(
            value?.recordDataBase64,
            value?.mimeType || 'audio/mp4',
            value?.msDuration ? value.msDuration / 1000 : null
          );
        }
        recordingCancelledRef.current = false;
        console.log('Native recording stopped');
        return;
      }

      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
        setIsRecording(false);
        console.log('Recording stopped');
      }
    } catch (e) {
      console.error('Failed to stop recording:', e);
      setSpeechError('Failed to stop recording: ' + (e.message || e));
      setIsRecording(false);
    }
  };

  // Cancel an in-progress recording without processing/sending the audio.
  // Used when the user navigates away from an exercise/correction mid-recording.
  const cancelRecording = () => {
    if (recordingTimerRef.current) { clearTimeout(recordingTimerRef.current); recordingTimerRef.current = null; }
    if (recordingIntervalRef.current) { clearInterval(recordingIntervalRef.current); recordingIntervalRef.current = null; }
    setRecordingCountdown(null);
    try {
      if (nativeRecorderActiveRef.current) {
        recordingCancelledRef.current = true;
        VoiceRecorder.stopRecording().catch(() => {});
        nativeRecorderActiveRef.current = false;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        recordingCancelledRef.current = true;
        mediaRecorderRef.current.stop();
      }
    } catch (e) {
      console.warn('Failed to cancel recording:', e);
    }
    setIsRecording(false);
    audioChunksRef.current = [];
  };

  // Safety net: if the user leaves a community exercise (back button, tab
  // switch, post submit, etc.) while a recording is in progress, cancel it
  // so the mic isn't left live in the background.
  useEffect(() => {
    if (!activeExerciseType && communityExerciseRef.current && !correctionRecordingRef.current && isRecording) {
      cancelRecording();
    }
  }, [activeExerciseType, isRecording]);

  useEffect(() => {
    if (activeTab !== 'community' && isRecording && communityExerciseRef.current) {
      cancelRecording();
    }
  }, [activeTab, isRecording]);

  // Send recorded audio to Supabase Edge Function
  // expectedTextOverride: optional text to compare against (for Speaking Practice mode)
  // isSpeakingPractice: if true, play jingle sounds for feedback
  const sendAudioToBackend = async (audioBase64, expectedTextOverride = null, isSpeakingPractice = false, mimeType = 'audio/webm') => {
    if (!audioBase64) return;
    if (audioBase64.length > MAX_AUDIO_BASE64_LENGTH) {
      setSpeechError("Recording is too long. Please try a shorter recording.");
      setIsCheckingAnswer(false);
      return;
    }

    setSpeechFeedback(null); // Reset feedback
    setAiFeedback(null);
    setIsCheckingAnswer(true); // Show loading state

    try {
      // Use override if provided, otherwise fall back to speakingExercises
      const expectedText = expectedTextOverride ?? speakingExercises[0]?.prompt_ar ?? "";

      // Determine exercise type for merged transcription + feedback
      const currentSpeakingItem = speakingLessonItems[currentSpeakingItemIndex];
      const modeType = currentSpeakingModeType;
      let exType = "reading";
      if (modeType === "speaking_translate") exType = "translate";

      // Single call: transcribe audio + get AI feedback
      const { data, error } = await supabase.functions.invoke(
        "speech-check",
        {
          body: {
            audioBase64: audioBase64,
            mimeType,
            exerciseType: exType,
            expectedText: expectedText
          }
        }
      );

      if (data?.error === 'daily_limit') {
        setLimitModal({ title: 'Speech check limit reached', message: data.message });
        setIsCheckingAnswer(false);
        return;
      }
      if (error && handleRateLimitError({ error, fallbackTitle: 'Speech check limit reached' })) {
        setIsCheckingAnswer(false);
        return;
      }
      if (error) {
        console.error("Speech check error:", error);
        setSpeechError("Failed to send audio: " + error.message);
        setIsCheckingAnswer(false);
      } else {
        // Parse response if it's a string (Supabase sometimes returns stringified JSON)
        const parsed = typeof data === "string" ? JSON.parse(data) : data;
        console.log("Speech check response:", JSON.stringify(parsed, null, 2));

        // Compute feedback based on transcript
        const transcript = parsed?.transcript || "";

        console.log("Transcript from backend:", transcript);
        console.log("Expected text:", expectedText);


        const spoken = normalizeArabic(transcript);
        const expected = normalizeArabic(expectedText);

        const score = scoreSimilarity(spoken, expected);
        console.log("Similarity score:", score, "spoken:", spoken, "expected:", expected);

        let feedback;
        // If no expected text, show success for any transcription
        if (!expected) {
          feedback = transcript ? "Good" : "Try again";
        } else if (score >= 0.55) feedback = "Good";
        else if (score >= 0.3) feedback = "Almost";
        else feedback = "Try again";

        setSpeechFeedback(feedback);
        setSpokenText(transcript); // Show what was transcribed

        // AI feedback already included in the response — no second call needed
        if (parsed?.overallScore !== undefined) {
          setAiFeedback({
            overallScore: parsed.overallScore,
            feedback: parsed.feedback,
            corrections: parsed.corrections || [],
            encouragement: parsed.encouragement,
            missedVocab: parsed.missedVocab || []
          });
          setLoadingAiFeedback(false);
        }

        setIsCheckingAnswer(false);

        // Play jingle sounds for speaking practice
        if (isSpeakingPractice) {
          if (feedback === "Good") {
            playSpeakingCorrectSound();
          } else {
            playSpeakingIncorrectSound();
          }
        }

        // Update speakingItemCorrect for Speaking Practice mode
        if (feedback === "Good") {
          setSpeakingItemCorrect(true);
        }
      }
    } catch (e) {
      console.error("Speech check exception:", e);
      setSpeechError("Failed to send audio: " + (e.message || e));
      setIsCheckingAnswer(false);
    }
  };


  // ---------- OPEN LESSON: QUESTIONS + VOCAB + EXPLANATIONS + BLOCKS ----------

  async function openLesson(lesson) {
    triggerHaptic();

    // Play lesson enter sound
    try {
      const enterSound = new Audio('/whoosh-velocity-383019.mp3');
      enterSound.volume = 0.3;
      enterSound.play();
    } catch (e) { /* sound not available */ }

    // Ignore content that arrives after the user has moved on.
    const request = ++lessonRequestRef.current;
    const isStale = () => request !== lessonRequestRef.current;

    const endTransition = beginTransition(350);
    setTransitionDirection("forward");

    setActiveLesson(lesson);
    setLessonPhase("lesson");
    resetQuiz();
    resetAudio();

    setQuestions([]);
    setVocabItems([]);
    setExplanations([]);
    setGrammarNotes([]);
    setSpeakingExercises([]);
    setPrebookItems([]);
    setLoadingPrebookItems(lesson.lesson_format === 'prebook');
    setPrebookLoadError('');
    setVocabIndex(0);
    setGrammarIndex(0);
    setExplanationIndex(0);

    // ✅ reset blocks each open
    setLessonBlocks([]);
    setLoadingBlocks(false);
    setCurrentAudioTime(0);
    setRevealedCount(0);
    setDialogueFinished(false);
    setShowDialogueReview(false);
    setDialogueAudioStarted(false);
    setIsDialogueSlow(false);
    blockRefs.current = {};
    setClickedParagraphs(new Set());
    setHideInstruction(false);

    // Scroll to top when opening a lesson
    window.scrollTo(0, 0);

    setLoadingQuestions(true);

    try {
      // Check if lesson content is already cached
      const cached = lessonContentCache.current.get(lesson.id);

      if (cached) {
        console.log("Using cached content for lesson:", lesson.id);
        // Use cached content (instant!)
        setQuestions(cached.questions);
        setVocabItems(cached.vocab);
        setExplanations(cached.explanations);
        setGrammarNotes(cached.grammarNotes);
        setSpeakingExercises(cached.speakingExercises);
        if (lesson.lesson_format === 'prebook') {
          const cachedPrebookItems = cached.prebookItems || [];
          let resolvedPrebookItems = cachedPrebookItems;

          if (!resolvedPrebookItems.length) {
            resolvedPrebookItems = await loadPrebookItemsForLesson(lesson);
            if (isStale()) return;
          }

          setPrebookItems(resolvedPrebookItems);
          setLoadingPrebookItems(false);
          setPrebookLoadError(resolvedPrebookItems.length ? '' : 'This lesson has no items yet.');
        }

        if (lesson.lesson_format === "blocks") {
          setLessonBlocks(cached.blocks);
          // Preload avatar images so they're ready before audio plays
          const avatarUrls = [...new Set((cached.blocks || []).map(b => b.speakers?.avatar_url).filter(Boolean))];
          avatarUrls.forEach(url => { const img = new Image(); img.src = url; });
        }
      } else {
        console.log("Fetching content for lesson:", lesson.id);
        // Not cached - fetch from database
        // Load questions
        const { data: qData, error: qError } = await supabase
          .from("questions")
          .select("id, question_type, prompt_text, order")
          .eq("lesson_id", lesson.id)
          .order("order", { ascending: true });
        if (isStale()) return;

        if (qError) throw qError;

        // Load questions with options in batch
        const questionsWithOptions = await attachOptionsToQuestions(qData || []);
        if (isStale()) return;

        setQuestions(questionsWithOptions);

        // Load vocab
        const { data: vocab, error: vocabErr } = await supabase
          .from("lesson_vocab")
          .select("*")
          .eq("lesson_id", lesson.id)
          .order("order", { ascending: true });
        if (isStale()) return;

        if (vocabErr) {
          console.error("Error loading vocab:", vocabErr);
          setVocabItems([]);
        } else {
          setVocabItems(vocab || []);
        }

        // Load explanation sentences
        const { data: expl, error: explErr } = await supabase
          .from("lesson_explanations")
          .select("*")
          .eq("lesson_id", lesson.id)
          .order("order", { ascending: true });
        if (isStale()) return;

        if (explErr) {
          console.error("Error loading explanations:", explErr);
          setExplanations([]);
        } else {
          setExplanations(expl || []);
        }

        // Load grammar notes (Grammar Spotlight)
        const { data: notes, error: notesErr } = await supabase
          .from("lesson_notes")
          .select("*")
          .eq("lesson_id", lesson.id)
          .order("order_index", { ascending: true });
        if (isStale()) return;

        if (!notesErr) {
          setGrammarNotes(notes || []);
        } else {
          console.error("Error loading grammar notes:", notesErr);
          setGrammarNotes([]);
        }

        // Load speaking exercises
        const { data: speakingData, error: speakingError } = await supabase
          .from('lesson_speaking_exercises')
          .select('*')
          .eq('lesson_id', lesson.id)
          .order('order_index', { ascending: true });
        if (isStale()) return;

        if (!speakingError) {
          setSpeakingExercises(speakingData || []);
          console.log('Speaking exercises:', speakingData);
        } else {
          console.error("Error loading speaking exercises:", speakingError);
          setSpeakingExercises([]);
        }

        // ✅ Load blocks (One query join!)
        if (lesson.lesson_format === "blocks") {
          setLoadingBlocks(true);
          // Instant placeholder to avoid blank screen
          setLessonBlocks([{ id: "loading", block_type: "loading" }]);

          const { data: blocks, error: blocksErr } = await supabase
            .from("lesson_blocks")
            .select(`
              id,
              lesson_id,
              block_type,
              order_index,
              text_ar,
              text_en,
              speaker_id,
              audio_url,
              start_time_seconds,
              end_time_seconds,
              speakers (
                id,
                display_name_ar,
                avatar_url,
                bubble_side
              )
            `)
            .eq("lesson_id", lesson.id)
            .order("order_index", { ascending: true });
          if (isStale()) return;

          if (blocksErr) {
            console.error("Error loading lesson blocks:", blocksErr);
            setLessonBlocks([]);
          } else {
            setLessonBlocks(blocks || []);
            // Preload avatar images so they're ready before audio plays
            const avatarUrls = [...new Set((blocks || []).map(b => b.speakers?.avatar_url).filter(Boolean))];
            avatarUrls.forEach(url => { const img = new Image(); img.src = url; });
          }

          setLoadingBlocks(false);
        }

        // ✅ Load prebook items for Foundations lessons
        if (lesson.lesson_format === 'prebook') {
          try {
            const pbItems = await loadPrebookItemsForLesson(lesson);
            if (isStale()) return;
            setPrebookItems(pbItems || []);
            setPrebookLoadError((pbItems || []).length ? '' : 'This lesson has no items yet.');
          } catch (pbErr) {
            console.error('Error loading prebook items:', pbErr);
            setPrebookItems([]);
            setPrebookLoadError('Failed to load lesson content.');
          }

          setLoadingPrebookItems(false);
        }
      }
    } catch (err) {
      console.error("Error opening lesson:", err);
      if (isStale()) return;
      setQuestions([]);
      setVocabItems([]);
      setExplanations([]);
      setLessonBlocks([]);
      if (lesson.lesson_format === 'prebook') {
        setPrebookItems([]);
        setLoadingPrebookItems(false);
        setPrebookLoadError('Failed to load lesson content.');
      }
    } finally {
      if (!isStale()) setLoadingQuestions(false);
      endTransition(); // ✅ end overlay once data work is done
    }
  }

  function backToLessons() {
    const endTransition = beginTransition(200);
    setTransitionDirection("back");

    setActiveLesson(null);
    resetQuiz();
    resetAudio();
    resetLessonFlow();
    setQuestions([]);
    setPrebookItems([]);
    setLoadingPrebookItems(false);
    setPrebookLoadError('');
    setPracticeMode(null);
    lessonRequestRef.current += 1;
    setLoadingQuestions(false);

    endTransition();
  }

  // ---------- SAVE LESSON PROGRESS ----------

  async function saveLessonProgress(heartsLeft) {
    if (!user || !activeLesson) return;

    const { error } = await supabase.from("lesson_progress").upsert(
      {
        user_id: user.id,
        lesson_id: activeLesson.id,
        hearts_left: heartsLeft,
        completed_at: new Date().toISOString(),
      },
      {
        onConflict: "user_id,lesson_id",
      }
    );

    if (error) {
      console.error("Error saving progress:", error);
      showInfoToast("Your progress couldn't be saved. Check your connection.", 'solar:danger-triangle-bold');
    } else {
      setLessonProgress((prev) => {
        const existingIndex = prev.findIndex(
          (p) => p.lesson_id === activeLesson.id
        );
        const newEntry = { lesson_id: activeLesson.id, hearts_left: heartsLeft };

        if (existingIndex === -1) return [...prev, newEntry];
        const copy = [...prev];
        copy[existingIndex] = newEntry;
        return copy;
      });
    }
  }

  async function shareIhyaArabicApp() {
    triggerHaptic();
    const shareUrl = 'https://ihyaarabicapp.com/download';
    const shareData = {
      title: 'Ihya Arabic App',
      text: 'Download the Ihya Arabic App for Android.',
      url: shareUrl,
    };

    try {
      if (Capacitor.isNativePlatform()) {
        await Share.share(shareData);
      } else if (navigator.share) {
        await navigator.share(shareData);
      } else {
        window.open(shareUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.log('Share failed:', err);
      }
    }
  }

  // ---------- AUDIO CONTROL ----------

  function handleStartLessonAudio() {
    if (!activeLesson?.audio_url || !audioRef.current) return;
    triggerHaptic();

    // Reset dialogue UI immediately
    if (activeLesson.lesson_format === "blocks") {
      setDialogueFinished(false);
      setShowDialogueReview(false);
      setRevealedCount(1); // show first line instantly
      setAutoFollow(true);
      setShowJumpToCurrent(false);
    }

    // Instant playback - with retry on failure
    audioRef.current.currentTime = 0;
    audioRef.current.playbackRate = 1.0;
    setIsDialogueSlow(false);
    audioRef.current.play()
      .then(() => {
        setAudioPlaying(true);
        setAudioCompleted(false);
        setDialogueAudioStarted(true);
      })
      .catch((err) => {
        console.warn("Audio play failed, retrying after reload:", err);
        // Retry: reload the source and try again
        audioRef.current.src = activeLesson.audio_url;
        audioRef.current.load();
        audioRef.current.oncanplaythrough = () => {
          audioRef.current.oncanplaythrough = null;
          audioRef.current.play()
            .then(() => {
              setAudioPlaying(true);
              setAudioCompleted(false);
              setDialogueAudioStarted(true);
            })
            .catch((retryErr) => {
              console.error("Audio retry also failed:", retryErr);
            });
        };
      });
  }

  function handlePauseDialogue() {
    if (!audioRef.current) return;
    triggerHaptic();
    audioRef.current.pause();
    setAudioPlaying(false);
  }

  function handleResumeDialogue() {
    if (!audioRef.current) return;
    triggerHaptic();
    audioRef.current.play()
      .then(() => setAudioPlaying(true))
      .catch((err) => console.error("Dialogue resume failed:", err));
  }

  function toggleDialogueSpeed() {
    if (!audioRef.current) return;
    triggerHaptic();
    const newSpeed = isDialogueSlow ? 1.0 : 0.8;
    audioRef.current.playbackRate = newSpeed;
    setIsDialogueSlow(!isDialogueSlow);
  }

  // Paragraph tap-to-play handler
  function handleParagraphClick(block) {
    if (!activeLesson?.audio_url || !audioRef.current) return;
    if (block.start_time_seconds == null) return;
    triggerHaptic();

    // If clicking the same block that's currently playing, toggle speed
    if (playingParagraphId === block.id && audioPlaying) {
      const newSpeed = isSlowSpeed ? 1.0 : 0.78;
      audioRef.current.playbackRate = newSpeed;
      setIsSlowSpeed(!isSlowSpeed);
      return;
    }

    const startTime = block.start_time_seconds || 0;
    const endTime = block.end_time_seconds || audioRef.current.duration;

    setPlayingParagraphId(block.id);
    setPlayingParagraphEnd(endTime);
    setIsSlowSpeed(false); // Reset to normal speed for new playback

    audioRef.current.playbackRate = 1.0; // Reset speed
    audioRef.current.currentTime = startTime;
    audioRef.current.play()
      .then(() => {
        setAudioPlaying(true);
      })
      .catch((err) => {
        console.error("Paragraph audio play failed:", err);
      });
  }

  // ---------- QUIZ CONTROL ----------

  function startQuiz() {
    if (questions.length === 0) return;
    setQuizActive(true);
    setQuizFinished(false);
    setCurrentQuestionIndex(0);
    setHearts(5);
    setSelectedOptionId(null);
    setAnswerResult(null);
    setHasAnswered(false);
  }

  function handleOptionClick(option) {
    if (!quizActive) return;
    if (quizFinished) return;
    if (hasAnswered) return;

    triggerHaptic(); // Add haptic feedback + sound on option selection
    setSelectedOptionId(option.id);
    setAnswerResult(null);
  }

  function handleConfirmAnswer() {
    if (!quizActive) return;
    if (quizFinished) return;
    if (selectedOptionId === null) return;

    triggerHaptic(); // Haptic feedback when confirming answer

    const currentQuestion = questions[currentQuestionIndex];
    if (!currentQuestion || !currentQuestion.options) return;

    const chosen = currentQuestion.options.find(
      (opt) => opt.id === selectedOptionId
    );
    if (!chosen) return;

    if (chosen.is_correct) {
      setAnswerResult("correct");
      playCorrectSound();
    } else {
      setAnswerResult("wrong");
      playWrongSound();
      setHearts((prev) => {
        const newHearts = prev - 1;
        if (newHearts <= 0) setQuizFinished(true);
        return newHearts;
      });
    }

    setHasAnswered(true);
  }

  async function goToNextQuestion() {
    const lastQuestion = currentQuestionIndex === questions.length - 1;

    if (lastQuestion || hearts <= 0) {
      setQuizFinished(true);
      if (lastQuestion && hearts > 0) {
        await saveLessonProgress(hearts);
        playCelebrationSound();
      }
      return;
    }

    setCurrentQuestionIndex((i) => i + 1);
    setSelectedOptionId(null);
    setAnswerResult(null);
    setHasAnswered(false);
  }

  const completedLessonCount = allLessons.filter((lesson) => isLessonCompleted(lesson.id)).length;

  // ---------- NAVIGATION HELPERS ----------

  // Wraps a click handler with the app's tap sound / vibration.
  const tap = (action) => (event) => { triggerHaptic(); action?.(event); };

  const goHome = () => {
    setTransitionDirection("back");
    setPracticeMode(null);
  };
  const openStreaks = tap(() => setShowStreaksPage(true));
  const openMyPosts = tap(() => { setShowMyPosts(true); loadMyPosts(); });
  const navigateToTab = (tab) => {
    switchTab(tab);
    if (tab === 'community') {
      if (!dailyExercises) loadDailyExercises();
      loadCommunityPosts(communityFilter);
      loadLeaderboard();
    }
  };

  // The steps of a book lesson. Steps with no content are skipped.
  const lessonSteps = [
    "lesson",
    ...(grammarNotes.length > 0 ? ["intro_grammar", "grammar"] : []),
    ...(vocabItems.length > 0 ? ["intro_vocab", "vocab"] : []),
    ...(speakingExercises.length > 0 ? ["speaking"] : []),
    ...(explanations.length > 0 ? ["intro_drills", "explain"] : []),
    ...(activeLesson?.audio_url ? ["relisten"] : []),
    "pre_quiz",
  ];

  function goToLessonStep(offset) {
    const step = lessonSteps[lessonSteps.indexOf(lessonPhase) + offset];
    if (!step) return;
    if (isRecording) cancelRecording();
    audioRef.current?.pause();
    setAudioPlaying(false);
    setSpeechFeedback(null);
    setSpokenText("");
    setSpeechError("");
    setTransitionDirection(offset > 0 ? "forward" : "back");
    if (step === "relisten") {
      setAudioCompleted(false);
      setAudioProgress(0);
      setDialogueAudioStarted(false);
    }
    if (step === "lesson") {
      // Coming back to a story that has already been heard: show all of it.
      setAudioCompleted(true);
      setDialogueFinished(true);
      setShowDialogueReview(true);
      setDialogueAudioStarted(false);
      setRevealedCount(Infinity);
    }
    setLessonPhase(step);
  }

  function confirmLeave({ title, message, onLeave }) {
    showConfirm({ title, message, variant: 'warning', confirmLabel: 'Leave', cancelLabel: 'Stay', onConfirm: onLeave });
  }

  function lessonBack() {
    if (quizActive) {
      if (quizFinished) return backToLessons();
      return confirmLeave({ title: 'Leave the quiz?', message: "Your answers so far won't be saved.", onLeave: backToLessons });
    }
    const previousCard = {
      grammar: [grammarIndex, setGrammarIndex],
      vocab: [vocabIndex, setVocabIndex],
      explain: [explanationIndex, setExplanationIndex],
    }[lessonPhase];
    if (previousCard && previousCard[0] > 0) {
      setTransitionDirection("back");
      previousCard[1]((index) => Math.max(0, index - 1));
      return;
    }
    if (lessonPhase !== "lesson") return goToLessonStep(-1);
    if (audioPlaying) {
      audioRef.current?.pause();
      setAudioPlaying(false);
    }
    confirmLeave({ title: 'Leave this lesson?', message: "Your progress in this lesson won't be saved.", onLeave: backToLessons });
  }

  function wotdBack() {
    setTransitionDirection("back");
    if (currentWotd && wotdPhase === "examples") {
      if (wotdExampleIndex > 0) setWotdExampleIndex((index) => Math.max(0, index - 1));
      else setWotdPhase("word");
    } else if (currentWotd && wotdPhase === "word") {
      setWotdPhase("intro");
    } else {
      goHome();
      resetWotdFlow();
    }
  }

  function exerciseBack() {
    if (isRecording) cancelRecording();
    cleanupPreviewAudio();
    setCommunityTypedAnswer('');
    setRecordedAudio(null);
    setSpeechError('');
    if (activeExerciseType === 'daily_question' || activeExerciseIndex === null) {
      setActiveExerciseType(null);
      communityExerciseRef.current = false;
    }
    setActiveExerciseIndex(null);
  }

  const closeReportModal = () => {
    setShowReportModal(false);
    setReportTarget(null);
    setReportReason('');
  };

  // One definition of "back" for the Android button, the browser button and
  // every arrow on screen: the innermost thing that is open closes first.
  // Returns null only at the top level, where back leaves the app.
  function getBackAction() {
    if (forceUpdate || showSplash) return null;
    if (isPasswordRecovery || !user) {
      if (!isPasswordRecovery && (authForgotMode || authMode !== 'signin')) {
        return () => { setAuthForgotMode(false); setAuthMode('signin'); setAuthError(''); setResetSent(false); };
      }
      return null;
    }

    if (confirmModal) return () => setConfirmModal(null);
    if (limitModal) return () => setLimitModal(null);
    if (showReportModal) return closeReportModal;
    if (showReportProblem) return () => { if (!reportProblemSubmitting) setShowReportProblem(false); };
    if (showSignOutConfirm) return () => setShowSignOutConfirm(false);
    if (showProfileSetup && userProfile) return () => setShowProfileSetup(false);
    if (showExitSheet) return () => setShowExitSheet(false);

    if (activeLesson?.lesson_format === 'prebook') return () => (childBackRef.current || backToLessons)();
    if (activeLesson) return lessonBack;
    if (activeSpeakingLesson) {
      return () => {
        if (speakingLessonComplete || currentSpeakingItemIndex === 0) backToSpeakingLessons();
        else confirmLeave({ title: 'Leave this practice?', message: "Your progress in this practice won't be saved.", onLeave: backToSpeakingLessons });
      };
    }
    if (scenarioPhase) return () => (childBackRef.current || (() => setScenarioPhase(false)))();
    if (practiceMode === "wotd") return wotdBack;
    if (practiceMode === "picture-describe") {
      return showPictureHint ? () => setShowPictureHint(false) : pictureBackOneStep;
    }
    if (practiceMode) return goHome;

    if (showStreaksPage) return () => setShowStreaksPage(false);
    if (showTeacherStudentPosts) return () => setShowTeacherStudentPosts(false);
    if (showTeacherDashboard) return () => setShowTeacherDashboard(false);
    if (showMyPosts) return () => setShowMyPosts(false);
    if (showLeaderboard) return () => setShowLeaderboard(false);

    if (activeTab === 'community' && communityView !== 'feed') return closePostDetail;
    if (activeTab === 'community' && activeExerciseType) return exerciseBack;
    if (showGoalPicker && activeTab === 'home') return () => setShowGoalPicker(false);
    if (activeTab !== 'home') return () => switchTab('home');
    return null;
  }

  const backAction = getBackAction();
  const goBack = tap(() => backAction?.());

  // Keep the listeners (registered once) on the current action, and keep one
  // browser-history entry open while there is something to go back to.
  useLayoutEffect(() => {
    backActionRef.current = backAction;
    canExitRef.current = !!user && !forceUpdate && !showSplash;
    if (Capacitor.isNativePlatform()) return;
    const guarded = !!window.history.state?.appGuard;
    if (backAction && !guarded) {
      window.history.pushState({ appGuard: true }, '');
    } else if (!backAction && guarded && !ignorePopRef.current) {
      ignorePopRef.current = true;
      window.history.back();
    }
  });

  // ---------- SHARED SCREEN PIECES ----------

  const goingBack = transitionDirection === "back";

  function renderSpeechFeedback({ expected } = {}) {
    if (!speechFeedback) return null;
    const tone = speechFeedback.includes('Good') ? 'success' : speechFeedback.includes('Almost') ? 'primary' : 'danger';
    return (
      <div className={`ui-callout is-${tone}`} role="status">
        <strong>{speechFeedback}</strong>
        {spokenText && <><p>You said</p><p dir="rtl" lang="ar">{spokenText}</p></>}
        {expected && <><p>Expected</p><p dir="rtl" lang="ar">{expected}</p></>}
      </div>
    );
  }

  const recordingLabel = isRecording
    ? recordingCountdown != null ? `Recording… ${formatAudioTime(recordingCountdown)} left` : 'Recording… tap to stop'
    : null;

  function renderPostAudio(id, audioUrl) {
    if (!audioUrl) return null;
    const isCurrent = playingPostId === id;
    return (
      <AudioPlayer
        playing={isCurrent}
        progress={isCurrent ? comAudioProgress : 0}
        time={isCurrent ? formatAudioTime(comAudioTime) : '0:00'}
        duration={isCurrent && comAudioDuration ? formatAudioTime(comAudioDuration) : 'Listen'}
        onToggle={tap(() => playCommunityAudio(id, audioUrl))}
        onSeek={(value) => seekCommunityAudio(value, id)}
      />
    );
  }

  function renderRecordingPreview(onDiscard) {
    return (
      <AudioPlayer
        playing={previewPlaying}
        progress={previewProgress}
        time={formatAudioTime(previewTime)}
        duration={previewDuration ? formatAudioTime(previewDuration) : '0:00'}
        onToggle={tap(playPreviewAudio)}
        onSeek={seekPreviewAudio}
        trailing={<IconButton icon="solar:trash-bin-trash-bold" label="Delete recording" tone="quiet" onClick={tap(() => { cleanupPreviewAudio(); setRecordedAudio(null); onDiscard?.(); })} />}
      />
    );
  }

  const deletePost = (postId) => tap((event) => {
    event.stopPropagation();
    showConfirm({
      title: 'Delete post?',
      message: "It will be removed for everyone. This can't be undone.",
      onConfirm: () => moderateCommunityItem({ targetType: 'post', targetId: postId, reason: 'Admin removed community post' }),
    });
  });

  const postSummary = (post, { clamp = false } = {}) => (
    <div className="post-body">
      <ActivityBadge type={post.activity_type} />
      {post.prompt_text && <p dir="auto" className={clamp ? 'line-clamp-2' : undefined}>{post.prompt_text}</p>}
      {post.answer_text && <p dir="rtl" lang="ar" className={`post-answer ${clamp ? 'line-clamp-3' : ''}`}>{post.answer_text}</p>}
    </div>
  );

  // ---------- HOME TAB ----------

  function renderHome() {
    // Finish one stage before suggesting a lesson from the next.
    const stageOrder = new Map(stages.map((stage, index) => [stage.id, index]));
    const byOrder = [...allLessons].sort((a, b) =>
      (stageOrder.get(a.stage_id) ?? stages.length) - (stageOrder.get(b.stage_id) ?? stages.length) || (a.order ?? 0) - (b.order ?? 0));
    const incomplete = byOrder.filter((lesson) => !isLessonCompleted(lesson.id));
    const nextLesson = incomplete.find((lesson) => lesson.lesson_format !== 'prebook' && isStageUnlocked(lesson.stage_id)) || incomplete[0];
    const nextStage = nextLesson && stages.find((stage) => stage.id === nextLesson.stage_id);
    const stageProgress = nextStage ? getStageProgress(nextStage.id) : null;
    const minutesSpent = Math.floor(dailySecondsSpent / 60);
    const goalProgress = Math.min(minutesSpent / dailyGoalMinutes, 1);
    const alreadyDone = () => showInfoToast('Already completed today. Come back tomorrow!', 'solar:check-circle-bold');

    return (
      <>
        <TabHeader
          eyebrow={<p className="ui-greeting" lang="ar">مرحباً</p>}
          title={userProfile?.display_name || user.email?.split("@")[0] || "Explorer"}
        >
          <Button variant="tint" size="sm" icon="solar:fire-bold" onClick={openStreaks} aria-label={`${currentStreak} day streak. Open streaks`}>
            {currentStreak}
          </Button>
        </TabHeader>

        <main className="ui-tab-main is-home">
          {nextLesson ? (
            <section className="home-next">
              <img src={nextLesson.cover_image_url || nextStage?.cover_image_url || '/stage-cover-1.webp'} alt="" />
              <p className="ui-eyebrow">Up next{nextStage ? ` · ${nextStage.name || nextStage.title}` : ''}</p>
              <h2>{nextLesson.title}</h2>
              {stageProgress && (
                <div className="home-progress-row">
                  <ProgressBar value={stageProgress.percent} label="Stage progress" />
                  <span>{stageProgress.completed}/{stageProgress.total}</span>
                </div>
              )}
              <Button block trailingIcon="solar:alt-arrow-right-linear" onClick={() => { setPracticeMode("book"); openLesson(nextLesson); }}>
                Continue learning
              </Button>
            </section>
          ) : allLessons.length > 0 && (
            <section className="ui-card is-row">
              <IconTile icon="solar:cup-star-bold" tone="success" />
              <div className="ui-grow"><h3>Every lesson complete</h3><p>Keep your Arabic fresh with today's practice.</p></div>
            </section>
          )}

          <section className="ui-section">
            <div className="ui-grid-2">
              <button type="button" className="ui-card ui-stat" aria-expanded={showGoalPicker} onClick={tap(() => setShowGoalPicker(!showGoalPicker))}>
                <span className="home-ring" aria-hidden="true">
                  <svg viewBox="0 0 80 80" fill="none" strokeWidth="7">
                    <circle cx="40" cy="40" r="35" stroke="var(--muted)" />
                    <circle cx="40" cy="40" r="35" stroke={goalProgress >= 1 ? "var(--green)" : "var(--primary)"} strokeLinecap="round" pathLength="100" strokeDasharray={`${goalProgress * 100} 100`} opacity={goalProgress > 0 ? 1 : 0} />
                  </svg>
                  <span>{goalProgress >= 1 ? <Icon icon="solar:check-circle-bold" /> : minutesSpent}</span>
                </span>
                <span><strong>{goalProgress >= 1 ? 'Done' : `${dailyGoalMinutes} min`}</strong><small>Daily goal</small></span>
              </button>
              <StatTile icon="solar:book-bookmark-bold" tone="accent" value={`${completedLessonCount}/${allLessons.length}`} label="Lessons done" onClick={tap(() => navigateToTab('courses'))} />
            </div>
            {showGoalPicker && (
              <div className="ui-card">
                <SectionTitle title="Daily goal"><span>Minutes a day</span></SectionTitle>
                <div className="goal-options">
                  {[5, 10, 15, 20, 30].map(mins => (
                    <button
                      key={mins}
                      type="button"
                      className="ui-chip"
                      aria-pressed={dailyGoalMinutes === mins}
                      onClick={tap(() => {
                        setDailyGoalMinutes(mins);
                        setShowGoalPicker(false);
                        showInfoToast(`Daily goal set to ${mins} minutes`, 'solar:check-circle-bold');
                        supabase.from('user_daily_stats').update({ daily_goal_minutes: mins })
                          .eq('user_id', user.id).eq('date', getUkDateString())
                          .then(({ error }) => { if (error) console.error('Error updating daily goal in DB', error); });
                      })}
                    >
                      {mins}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="ui-section is-full">
            <SectionTitle title="Today's practice" />
            {scenarioData && (
              <button
                type="button"
                className="ui-card is-row"
                onClick={tap(() => {
                  if (scenarioCompleted) return alreadyDone();
                  setTransitionDirection("forward");
                  setScenarioPhase(true);
                })}
              >
                <IconTile size="lg">{scenarioData.emoji}</IconTile>
                <span className="ui-grow">
                  <span className="ui-eyebrow">Daily conversation</span>
                  <h3>{scenarioData.title}</h3>
                  {scenarioData.titleAr && <p className="ui-arabic" lang="ar">{scenarioData.titleAr}</p>}
                </span>
                {scenarioCompleted ? <Badge tone="success" icon="solar:check-circle-bold">Done</Badge> : <Icon icon="solar:alt-arrow-right-linear" className="ui-chevron" />}
              </button>
            )}
            <div className="ui-grid-2">
              <button type="button" className="home-tile" onClick={tap(() => { setTransitionDirection("forward"); setPracticeMode("wotd"); loadWordOfTheDay(); })}>
                <img src="/images/wotd.webp" alt="" fetchPriority="high" decoding="async" />
                <IconTile icon="solar:sun-bold" />
                <strong>Word of the Day</strong>
                <small>Learn one new phrase</small>
              </button>
              <button
                type="button"
                className={`home-tile ${pictureCompleted ? 'is-done' : ''}`}
                onClick={tap(() => {
                  if (pictureCompleted) return alreadyDone();
                  setTransitionDirection("forward");
                  setPracticeMode("picture-describe");
                  loadPictureOfTheDay();
                })}
              >
                {picturePreviewUrl && <img src={picturePreviewUrl} alt="" className="is-hidden-answer" />}
                <IconTile icon="solar:gallery-bold" />
                <strong>Picture of the Day</strong>
                <small>Describe what you see</small>
                {pictureCompleted && <Badge tone="solid" icon="solar:check-circle-bold">Done</Badge>}
              </button>
            </div>
          </section>
        </main>
      </>
    );
  }

  // ---------- COURSES TAB ----------

  function renderCourses() {
    const coreStages = getCoreStages();
    const currentStage = coreStages.find((stage) => {
      const progress = getStageProgress(stage.id);
      return progress.completed < progress.total;
    });
    const fallbackCovers = ['/stage-cover-1.webp', '/stage-cover-2.webp', '/stage-cover-3.webp'];

    return (
      <>
        <TabHeader title="Your courses">
          {currentStage && <Badge icon="solar:star-bold">Stage {coreStages.indexOf(currentStage) + 1}</Badge>}
        </TabHeader>
        <main className="ui-tab-main is-courses">
          {loadingStages && stages.length === 0 ? (
            <div className="is-full"><Loading label="Loading your courses…" /></div>
          ) : stages.length === 0 ? (
            <div className="is-full">
              <StatusMessage icon="solar:book-bookmark-bold" title="No courses yet" message="Check your connection and open the app again." />
            </div>
          ) : stages.map((stage, stageIndex) => {
            const progress = getStageProgress(stage.id);
            const isPrebook = isPrebookStage(stage.id);
            const isUnlocked = isStageUnlocked(stage.id);
            const isCompleted = progress.total > 0 && progress.completed === progress.total;
            const isCurrent = !isPrebook && currentStage?.id === stage.id;
            const isExpanded = expandedStageId === stage.id;
            const stageLessons = allLessons.filter((lesson) => lesson.stage_id === stage.id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
            const cover = isPrebook ? '/foundations-banner.webp' : stage.cover_image_url || fallbackCovers[stageIndex] || fallbackCovers[0];
            const description = isPrebook
              ? 'Essential words and simple sentences. Start here if you are new to Arabic, or use it as a refresher.'
              : stage.description;

            return (
              <section key={stage.id} className={`ui-card is-flush course-card ${isUnlocked ? '' : 'is-locked'} ${isCurrent ? 'is-highlight' : ''}`}>
                <button type="button" className="course-toggle" aria-expanded={isExpanded} onClick={tap(() => setExpandedStageId(isExpanded ? null : stage.id))}>
                  <div className="course-cover">
                    <img src={cover} alt="" loading="lazy" decoding="async" />
                    {isCompleted ? <Badge tone="solid" icon="solar:check-circle-bold">Completed</Badge>
                      : !isUnlocked ? <Badge tone="solid" icon="solar:lock-password-bold">Locked</Badge>
                        : isCurrent ? <Badge tone="solid" icon="solar:play-circle-bold">Current stage</Badge>
                          : isPrebook ? <Badge tone="solid">For beginners</Badge> : null}
                  </div>
                  <div className="course-body">
                    <h3>{stage.name || stage.title || 'Stage'}</h3>
                    {description && <p>{description}</p>}
                    <div className="course-progress">
                      <ProgressBar value={progress.percent} tone={isCompleted ? 'success' : undefined} label="Course progress" />
                      <span>{progress.completed}/{progress.total}</span>
                      <Icon icon="solar:alt-arrow-down-linear" aria-hidden="true" />
                    </div>
                  </div>
                </button>

                {isExpanded && (
                  <div className="course-lessons">
                    {!isUnlocked && <p className="ui-lead px-3 py-2">Finish the previous stage to unlock these lessons.</p>}
                    {stageLessons.length === 0 && <p className="ui-lead px-3 py-2">Lessons are coming soon.</p>}
                    {stageLessons.map((lesson, lessonIndex) => {
                      const completed = isLessonCompleted(lesson.id);
                      const unlocked = isUnlocked && (completed || isLessonUnlocked(stageLessons, lessonIndex, stage.id));
                      const isNext = unlocked && !completed && stageLessons.findIndex((item) => !isLessonCompleted(item.id)) === lessonIndex;
                      return (
                        <button
                          key={lesson.id}
                          type="button"
                          className={`lesson-row ${isNext ? 'is-next' : ''}`}
                          disabled={!unlocked}
                          onClick={() => { setPracticeMode("book"); openLesson(lesson); }}
                        >
                          <IconTile
                            tone={completed ? 'success' : isNext ? 'primary' : 'muted'}
                            icon={completed ? 'solar:check-circle-bold' : isNext ? 'solar:play-circle-bold' : unlocked ? 'solar:document-text-bold' : 'solar:lock-password-bold'}
                          />
                          <span className="ui-grow">
                            <strong>{lessonIndex + 1}. {lesson.title}</strong>
                            {(completed || isNext) && <small>{completed ? 'Completed' : 'Up next'}</small>}
                          </span>
                          {unlocked && <Icon icon="solar:alt-arrow-right-linear" className="ui-chevron" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </main>
      </>
    );
  }

  // ---------- COMMUNITY TAB ----------

  function renderPostDetail() {
    const post = selectedPost;
    const isMine = post.user_id === user.id;
    const topVotes = Math.max(0, ...postCorrections.map((correction) => correction.upvotes || 0));
    const sendIcon = "solar:plain-bold";

    return (
      <div className="ui-overlay">
        <Screen
          back={goingBack}
          contentKey={post.id}
          header={<ScreenHeader title="Post" onBack={goBack} trailing={<>
            {canManageCommunity && (
              <IconButton icon="solar:trash-bin-trash-bold" label="Delete post" tone="danger" disabled={moderatingTargetKey === `post_${post.id}`} onClick={deletePost(post.id)} />
            )}
            <IconButton icon="solar:flag-linear" label="Report post" onClick={tap(() => { setReportTarget({ type: 'post', id: post.id }); setShowReportModal(true); })} />
          </>} />}
          footer={(
            <div className="ui-stack">
              {speechError && <p className="ui-error" role="alert">{speechError}</p>}
              <div className="flex items-center gap-2">
                {correctionInputMode === 'text' ? (
                  <>
                    <IconButton icon="solar:microphone-3-bold" label="Speak your correction instead" className="is-large" onClick={tap(() => setCorrectionInputMode('record'))} />
                    <input
                      type="text"
                      dir="auto"
                      className="ui-field ui-grow"
                      aria-label="Your correction"
                      placeholder="Add a correction…"
                      value={correctionText}
                      onChange={(e) => setCorrectionText(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter' && correctionText.trim() && !submittingCorrection) { triggerHaptic(); submitCorrection(post.id); } }}
                    />
                    <Button className="is-send" aria-label="Send correction" icon={sendIcon} loading={submittingCorrection} disabled={!correctionText.trim()} onClick={tap(() => submitCorrection(post.id))} />
                  </>
                ) : (
                  <>
                    <IconButton icon="solar:pen-bold" label="Type your correction instead" className="is-large" disabled={isRecording} onClick={tap(() => setCorrectionInputMode('text'))} />
                    <div className="ui-grow">
                      {recordedAudio
                        ? renderRecordingPreview(() => { correctionRecordingRef.current = false; communityExerciseRef.current = false; })
                        : <p className="ui-lead text-center">{recordingLabel || 'Tap to record your feedback'}</p>}
                    </div>
                    {recordedAudio ? (
                      <Button className="is-send" aria-label="Send voice correction" icon={sendIcon} loading={submittingCorrection} onClick={tap(() => submitCorrection(post.id, recordedAudio))} />
                    ) : (
                      <MicButton small recording={isRecording} onClick={tap(() => {
                        if (isRecording) return stopRecording();
                        communityExerciseRef.current = true;
                        correctionRecordingRef.current = true;
                        startRecording();
                      })} />
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        >
          <article className="ui-card">
            <div className="post-head">
              <span className="ui-avatar" aria-hidden="true">{post.profiles?.avatar_url || '😊'}</span>
              <div className="ui-grow"><strong>{post.profiles?.display_name || 'Learner'}</strong><small>{getTimeAgo(post.created_at)}</small></div>
            </div>
            {postSummary(post)}
            {post.audio_url && <div className="mt-4">{renderPostAudio(post.id, post.audio_url)}</div>}
          </article>

          <SectionTitle title={postCorrections.length > 0 && !loadingCorrections ? `Corrections (${postCorrections.length})` : 'Corrections'}>
            {isMine && !loadingCorrections && !postCorrections.some((correction) => correction.is_ai) && (
              <Button variant="tint" size="sm" icon="solar:magic-stick-3-bold" loading={aiFeedbackLoading.has(post.id)} onClick={tap(() => requestAiFeedback(post.id))}>Ask AI tutor</Button>
            )}
          </SectionTitle>

          {loadingCorrections ? <Loading compact /> : postCorrections.length === 0 ? (
            <p className="ui-lead">No corrections yet. {isMine ? 'Ask the AI tutor, or wait for other learners to reply.' : 'Can you help with one?'}</p>
          ) : postCorrections.map((correction) => {
            const isBest = topVotes > 0 && postCorrections.length > 1 && correction.upvotes === topVotes;
            const myVote = userReactions[`corr_${correction.id}`];
            const ownCorrection = correction.user_id === user.id && !correction.is_ai;
            const removing = moderatingTargetKey === `correction_${correction.id}` || deletingCorrectionId === correction.id;
            return (
              <article key={correction.id} className={`ui-card ${isBest ? 'is-highlight' : ''}`}>
                <div className="post-head">
                  <span className="ui-avatar" aria-hidden="true">
                    {correction.is_ai ? <Icon icon="solar:magic-stick-3-bold" className="text-primary" /> : (correction.profiles?.avatar_url || '😊')}
                  </span>
                  <div className="ui-grow">
                    <strong>{correction.is_ai ? 'AI tutor' : (correction.profiles?.display_name || 'Learner')}</strong>
                    <small>{correction.is_ai ? 'AI generated · ' : ''}{getTimeAgo(correction.created_at)}</small>
                  </div>
                  {isBest && <Badge icon="solar:cup-star-bold">Top</Badge>}
                </div>
                <div className="post-body">
                  <p dir="auto" className="!text-foreground whitespace-pre-line">{correction.correction_text}</p>
                  {renderPostAudio(correction.id, correction.audio_url)}
                </div>
                <div className="flex items-center gap-2 mt-4">
                  <Button variant="secondary" size="sm" icon="solar:like-bold" aria-label="Helpful" aria-pressed={myVote === 'upvote'} onClick={tap(() => toggleCorrectionVote(correction.id, 'upvote'))}>{correction.upvotes || 0}</Button>
                  <Button variant="secondary" size="sm" icon="solar:dislike-bold" aria-label="Not helpful" aria-pressed={myVote === 'downvote'} onClick={tap(() => toggleCorrectionVote(correction.id, 'downvote'))}>{correction.downvotes || 0}</Button>
                  <span className="ui-grow" />
                  {!correction.is_ai && !ownCorrection && (
                    <IconButton icon="solar:flag-linear" label="Report correction" tone="quiet" onClick={tap(() => { setReportTarget({ type: 'correction', id: correction.id }); setShowReportModal(true); })} />
                  )}
                  {(canManageCommunity || ownCorrection) && (
                    <IconButton
                      icon="solar:trash-bin-trash-bold"
                      label="Delete correction"
                      tone="danger"
                      disabled={removing}
                      onClick={tap(() => showConfirm({
                        title: 'Delete correction?',
                        message: canManageCommunity ? "It will be removed for everyone. This can't be undone." : "Your correction will be removed. This can't be undone.",
                        onConfirm: () => canManageCommunity
                          ? moderateCommunityItem({ targetType: 'correction', targetId: correction.id, postId: post.id, isAi: correction.is_ai, reason: 'Admin removed correction' })
                          : deleteMyCorrection(correction.id, post.id),
                      }))}
                    />
                  )}
                </div>
              </article>
            );
          })}
        </Screen>
      </div>
    );
  }

  const EXERCISES = {
    daily_question: { title: 'Daily question', hint: 'Answer in Arabic', image: '/images/daily-question.webp', icon: 'solar:question-circle-bold', limit: 1 },
    read_aloud: { title: 'Read aloud', hint: 'Speak in Arabic', image: '/images/read-aloud.webp', icon: 'solar:microphone-3-bold', limit: 3 },
    translate: { title: 'Translate', hint: 'English to Arabic', image: '/images/translate.webp', icon: 'solar:pen-bold', limit: 3 },
  };

  function renderExerciseTile(type, wide = false) {
    const exercise = EXERCISES[type];
    const completed = userCompletions[type] || 0;
    const done = completed >= exercise.limit;
    return (
      <button
        type="button"
        className={`home-tile challenge-tile ${wide ? 'is-wide' : ''} ${done ? 'is-done' : ''}`}
        onClick={tap(() => {
          if (done) return showInfoToast('All done for today. Come back tomorrow!', 'solar:check-circle-bold');
          if (!dailyExercises) loadDailyExercises();
          setTransitionDirection("forward");
          setActiveExerciseType(type);
          setActiveExerciseIndex(type === 'daily_question' ? 0 : null);
          setCommunityTypedAnswer('');
          communityExerciseRef.current = true;
        })}
      >
        <img src={exercise.image} alt="" decoding="async" />
        <strong>{exercise.title}</strong>
        <small>{exercise.hint}</small>
        <Badge tone="solid" icon={done ? 'solar:check-circle-bold' : undefined}>{Math.min(completed, exercise.limit)}/{exercise.limit}</Badge>
      </button>
    );
  }

  function renderExercise() {
    const isReadAloud = activeExerciseType === 'read_aloud';
    const isDailyQuestion = activeExerciseType === 'daily_question';
    const items = isDailyQuestion ? [dailyExercises?.daily_question].filter(Boolean) : dailyExercises?.[activeExerciseType] || [];
    const item = activeExerciseIndex === null ? null : items[activeExerciseIndex];
    const isTyping = !isReadAloud && communityInputMode === 'type';
    const isLoading = loadingExercises || (!dailyExercises && !dailyExercisesError);
    const exercise = EXERCISES[activeExerciseType];

    let content;
    let footer = null;
    if (isLoading) {
      content = <Loading label="Loading today's exercises…" />;
    } else if (dailyExercisesError || items.length === 0) {
      content = (
        <StatusMessage icon="solar:danger-triangle-bold" title="Nothing to show yet" message={dailyExercisesError || "Today's exercises aren't ready. Please try again soon."}>
          <Button className="mt-4" onClick={tap(loadDailyExercises)}>Try again</Button>
        </StatusMessage>
      );
    } else if (!item) {
      content = (
        <>
          <p className="ui-lead">{isReadAloud ? 'Pick a sentence, then record yourself reading it.' : 'Pick a sentence to translate into Arabic.'}</p>
          {items.map((option, index) => {
            const submitted = completedPrompts.has(isReadAloud ? option.arabic_text : option.english_text);
            return (
              <button
                key={option.id ?? index}
                type="button"
                className="ui-card is-row"
                disabled={submitted}
                onClick={tap(() => {
                  setTransitionDirection("forward");
                  setActiveExerciseIndex(index);
                  setCommunityTypedAnswer('');
                  setRecordedAudio(null);
                })}
              >
                <IconTile tone={submitted ? 'success' : 'primary'} icon={submitted ? 'solar:check-circle-bold' : undefined}>{index + 1}</IconTile>
                <span className="ui-grow">
                  {isReadAloud && <p dir="rtl" lang="ar" className="post-answer">{stripLeadingSentenceNumber(option.arabic_text)}</p>}
                  {option.english_text && <p className={isReadAloud ? '' : '!text-foreground'}>{stripLeadingSentenceNumber(option.english_text)}</p>}
                  {submitted && <Badge tone="success">Submitted</Badge>}
                </span>
                {!submitted && <Icon icon="solar:alt-arrow-right-linear" className="ui-chevron" />}
              </button>
            );
          })}
        </>
      );
    } else {
      content = (
        <>
          <PhraseCard
            size="md"
            arabic={isDailyQuestion ? item.question_ar : isReadAloud ? stripLeadingSentenceNumber(item.arabic_text) : null}
            english={isDailyQuestion ? item.question_en : stripLeadingSentenceNumber(item.english_text)}
          />
          {!isReadAloud && (
            <Segmented
              label="How to answer"
              value={communityInputMode}
              onChange={(mode) => { triggerHaptic(); if (isRecording) cancelRecording(); setCommunityInputMode(mode); }}
              options={[{ value: 'type', label: 'Type', icon: 'solar:pen-bold' }, { value: 'record', label: 'Record', icon: 'solar:microphone-3-bold' }]}
            />
          )}
          {isTyping ? (
            <div>
              <textarea
                dir="rtl"
                lang="ar"
                className="ui-field"
                rows={4}
                aria-label="Your answer in Arabic"
                placeholder="اكتب إجابتك هنا..."
                value={communityTypedAnswer}
                maxLength={500}
                onChange={(e) => setCommunityTypedAnswer(e.target.value)}
              />
              {communityTypedAnswer.length >= 450 && <p className="ui-field-count">{communityTypedAnswer.length}/500</p>}
            </div>
          ) : recordedAudio && !isRecording ? renderRecordingPreview() : (
            <div className="ui-recorder">
              <MicButton recording={isRecording} seconds={isDailyQuestion ? 60 : 20} onClick={tap(() => (isRecording ? stopRecording() : startRecording()))} />
              <p role="status">{recordingLabel || `Tap to record, up to ${isDailyQuestion ? '1 minute' : '20 seconds'}`}</p>
            </div>
          )}
          {speechError && <p className="ui-error" role="alert">{speechError}</p>}
        </>
      );
      footer = (
        <Button
          block
          icon="solar:plain-bold"
          loading={submittingPost}
          disabled={isTyping ? !communityTypedAnswer.trim() : !recordedAudio || isRecording}
          onClick={tap(() => {
            if (isTyping) return submitCommunityPost(communityTypedAnswer.trim());
            submitCommunityPost(null, recordedAudio);
          })}
        >
          Post to community
        </Button>
      );
    }

    return (
      <div className="ui-overlay">
        <Screen
          back={goingBack}
          contentKey={`${activeExerciseType}-${activeExerciseIndex}`}
          header={<ScreenHeader title={exercise.title} subtitle={exercise.hint} onBack={goBack} />}
          footer={footer}
        >
          {content}
        </Screen>
      </div>
    );
  }

  function renderCommunity() {
    return (
      <>
        <TabHeader title="Community">
          <IconButton icon="solar:cup-star-bold" label="Top contributors" tone="primary" onClick={tap(() => setShowLeaderboard(true))} />
          <IconButton icon="solar:chat-round-dots-bold" label="My posts" onClick={openMyPosts} />
        </TabHeader>
        <main className="ui-tab-main is-community">
          <section className="ui-section">
            <SectionTitle title="Today's challenges" />
            {renderExerciseTile('daily_question', true)}
            <div className="ui-grid-2">
              {renderExerciseTile('read_aloud')}
              {renderExerciseTile('translate')}
            </div>
          </section>

          <section className="ui-section">
            <SectionTitle title="Recent posts">
              <IconButton icon="solar:refresh-bold" label="Refresh posts" tone="quiet" spin={refreshingFeed} disabled={refreshingFeed} onClick={tap(refreshCommunityFeed)} />
            </SectionTitle>
            <div className="ui-chips is-scroll" role="group" aria-label="Filter posts">
              {[['all', 'All'], ['read_aloud', 'Read aloud'], ['translate', 'Translate'], ['daily_question', 'Questions']].map(([key, label]) => (
                <button key={key} type="button" className="ui-chip" aria-pressed={communityFilter === key} onClick={tap(() => { setCommunityFilter(key); loadCommunityPosts(key); })}>{label}</button>
              ))}
            </div>

            {loadingCommunityPosts ? <Loading compact /> : communityPostsFailed && communityPosts.length === 0 ? (
              <StatusMessage icon="solar:danger-triangle-bold" title="Posts didn't load" message="Check your connection and try again.">
                <Button className="mt-4" onClick={tap(() => loadCommunityPosts(communityFilter))}>Try again</Button>
              </StatusMessage>
            ) : communityPosts.length === 0 ? (
              <StatusMessage icon="solar:chat-round-dots-bold" title="No posts yet" message="Complete a challenge above to share the first answer." />
            ) : communityPosts.map((post) => (
              <article
                key={post.id}
                className="ui-card is-link"
                role="button"
                tabIndex={0}
                aria-label={`Open post by ${post.profiles?.display_name || 'Learner'}`}
                onKeyDown={(event) => { if (event.target === event.currentTarget) activateWithKeyboard(event); }}
                onClick={tap(() => openPostDetail(post))}
              >
                <div className="post-head">
                  <span className="ui-avatar" aria-hidden="true">{post.profiles?.avatar_url || '😊'}</span>
                  <div className="ui-grow"><strong>{post.profiles?.display_name || 'Learner'}</strong><small>{getTimeAgo(post.created_at)}</small></div>
                  {canManageCommunity && (
                    <IconButton icon="solar:trash-bin-trash-bold" label="Delete post" tone="danger" disabled={moderatingTargetKey === `post_${post.id}`} onClick={deletePost(post.id)} />
                  )}
                </div>
                {postSummary(post, { clamp: true })}
                {post.audio_url && <div className="mt-3">{renderPostAudio(post.id, post.audio_url)}</div>}
                <div className="post-actions" onClick={(event) => event.stopPropagation()}>
                  <Button variant="secondary" size="sm" icon="solar:like-bold" aria-pressed={userReactions[`post_${post.id}`] === 'perfect'} onClick={tap(() => togglePerfectReaction(post.id))}>
                    Perfect{post.perfect_count > 0 ? ` ${post.perfect_count}` : ''}
                  </Button>
                  <Button variant="secondary" size="sm" icon="solar:pen-bold" onClick={tap(() => openPostDetail(post))}>
                    {post.corrections_count > 0 ? `Corrections ${post.corrections_count}` : 'Correct'}
                  </Button>
                  {post.user_id === user.id && !post.has_ai_feedback && (
                    <Button variant="tint" size="sm" icon="solar:magic-stick-3-bold" loading={aiFeedbackLoading.has(post.id)} onClick={tap(() => requestAiFeedback(post.id))}>Ask AI tutor</Button>
                  )}
                </div>
              </article>
            ))}
            {communityHasMore && !loadingCommunityPosts && communityPosts.length > 0 && (
              <Button variant="secondary" block loading={loadingMoreCommunityPosts} onClick={tap(loadMoreCommunityPosts)}>Show more</Button>
            )}
          </section>
        </main>
      </>
    );
  }

  // ---------- PROFILE TAB ----------

  function renderProfile() {
    const name = userProfile?.display_name || user.email?.split("@")[0] || "Student";
    const roles = userRoles.filter((role) => role !== 'student');
    return (
      <>
        <TabHeader title="Profile" />
        <main className="ui-tab-main is-profile">
          <section className="ui-section">
            <div className="ui-card is-row">
              <span className="ui-avatar is-large" aria-hidden="true">{userProfile?.avatar_url || '😊'}</span>
              <div className="ui-grow">
                <h3 className="!text-lg break-words">{name}</h3>
                <p className="break-all">{user.email}</p>
                {roles.length > 0 && <div className="ui-chips mt-2">{roles.map((role) => <Badge key={role}>{role[0].toUpperCase() + role.slice(1)}</Badge>)}</div>}
              </div>
              <IconButton icon="solar:pen-bold" label="Edit profile" onClick={tap(() => {
                setProfileSetupName(name);
                setProfileSetupAvatar(userProfile?.avatar_url || '😊');
                setShowProfileSetup(true);
              })} />
            </div>
            <div className="ui-grid-2">
              <StatTile icon="solar:fire-bold" value={currentStreak} label="Day streak" onClick={openStreaks} />
              <StatTile icon="solar:book-bookmark-bold" tone="accent" value={`${completedLessonCount}/${allLessons.length}`} label="Lessons done" onClick={tap(() => navigateToTab('courses'))} />
            </div>
          </section>

          <section className="ui-section">
            <SectionTitle title="Your activity" />
            <div className="ui-list">
              {canViewTeacherDashboard && <ListRow icon="solar:shield-user-bold" label="Teacher dashboard" onClick={tap(() => { setShowTeacherDashboard(true); loadTeacherDashboard(); })} />}
              <ListRow icon="solar:chat-round-dots-bold" label="My community posts" onClick={openMyPosts} />
              <ListRow icon="solar:fire-bold" label="Streak calendar" onClick={openStreaks} />
            </div>
          </section>

          <section className="ui-section">
            <SectionTitle title="App" />
            <div className="ui-list">
              <ListRow icon="solar:share-bold" label="Share the app" onClick={shareIhyaArabicApp} />
              <ListRow icon="solar:bug-bold" label="Report a problem" onClick={tap(() => { setReportProblemText(""); setShowReportProblem(true); })} />
              <ListRow icon="solar:shield-check-bold" label="Privacy policy" onClick={tap(() => window.open(PRIVACY_POLICY_URL, '_system'))} />
              <ListRow icon="solar:logout-3-bold" tone="danger" label="Sign out" onClick={tap(() => setShowSignOutConfirm(true))} />
            </div>
          </section>
        </main>
      </>
    );
  }

  // ---------- PAGES OPENED FROM THE TABS ----------

  function renderStreaks() {
    const todayStr = getUkDateString();
    const [year, month, day] = todayStr.split('-').map(Number);
    const today = Date.UTC(year, month - 1, day);
    // Five full weeks, Monday first, ending with the current week.
    const mondayOffset = (new Date(today).getUTCDay() + 6) % 7;
    const firstDay = today - (mondayOffset + 28) * 86400000;
    const days = Array.from({ length: 28 + mondayOffset + 1 }, (_, index) => new Date(firstDay + index * 86400000));
    return (
      <Screen header={<ScreenHeader title="Your streak" onBack={goBack} />}>
        <div className="ui-status">
          <IconTile icon="solar:fire-bold" size="xl" />
          <h2>{currentStreak === 1 ? '1 day' : `${currentStreak} days`}</h2>
          <p>{currentStreak > 0 ? 'Keep it going with a little practice every day.' : 'Do a lesson today to start your streak.'}</p>
        </div>
        <div className="ui-grid-2">
          <StatTile icon="solar:cup-star-bold" value={longestStreak} label="Longest streak" />
          <StatTile icon="solar:calendar-bold" tone="success" value={totalDays} label="Total active days" />
        </div>
        <section className="ui-card">
          <SectionTitle title="Last 5 weeks" />
          <div className="streak-days mt-4">
            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((label, index) => <small key={index} aria-hidden="true">{label}</small>)}
            {days.map((date) => {
              const key = date.toISOString().slice(0, 10);
              const isActive = activeDaysSet.has(key);
              return (
                <div key={key} className={`streak-day ${isActive ? 'is-active' : ''} ${key === todayStr ? 'is-today' : ''}`} role="img" aria-label={`${date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', timeZone: 'UTC' })}${isActive ? ', active' : ''}`}>
                  {isActive ? <Icon icon="solar:fire-bold" /> : date.getUTCDate()}
                </div>
              );
            })}
          </div>
        </section>
      </Screen>
    );
  }

  function renderLeaderboard() {
    return (
      <Screen header={<ScreenHeader title="Top contributors" subtitle="Last 7 days" onBack={goBack} />}>
        {leaderboard.length === 0 ? (
          <StatusMessage icon="solar:cup-star-bold" title="No posts this week" message="Post an answer to take first place." />
        ) : (
          <div className="ui-list">
            {leaderboard.map((entry, index) => (
              <div key={entry.user_id} className="leader-row">
                <IconTile size="sm" tone={index === 0 ? 'primary' : 'muted'}>{index + 1}</IconTile>
                <span className="ui-avatar" aria-hidden="true">{entry.avatar_url || '😊'}</span>
                <strong className="ui-grow">{entry.display_name}</strong>
                <b>{entry.count} {entry.count === 1 ? 'post' : 'posts'}</b>
              </div>
            ))}
          </div>
        )}
      </Screen>
    );
  }

  function renderTeacherDashboard() {
    const overview = teacherDashboardData?.overview;
    const students = teacherDashboardData?.students || [];
    const boards = [
      { key: 'current_streak', title: 'Longest current streak', icon: 'solar:fire-bold' },
      { key: 'minutes_last_7_days', title: 'Most time, last 7 days', icon: 'solar:clock-circle-bold' },
      { key: 'posts_last_7_days', title: 'Most posts, last 7 days', icon: 'solar:chat-round-dots-bold' },
    ];
    let content;
    if (teacherDashboardError) {
      content = (
        <StatusMessage icon="solar:danger-triangle-bold" tone="danger" title="Dashboard unavailable" message={teacherDashboardError}>
          <Button className="mt-4" loading={loadingTeacherDashboard} onClick={tap(loadTeacherDashboard)}>Try again</Button>
        </StatusMessage>
      );
    } else if (!teacherDashboardData) {
      content = <Loading label="Loading your students…" />;
    } else {
      content = (
        <>
          <div className="ui-grid-2">
            <StatTile icon="solar:users-group-rounded-bold" value={overview?.student_count ?? 0} label="Students" />
            <StatTile icon="solar:check-circle-bold" tone="success" value={overview?.active_today ?? 0} label="Active today" />
          </div>

          <SectionTitle title="Class leaders" />
          {boards.map((board) => {
            const leaders = getTeacherLeaderboard(board.key, 3);
            return (
              <section key={board.key} className="ui-card is-flush">
                <div className="leader-row"><IconTile icon={board.icon} /><strong className="ui-grow">{board.title}</strong></div>
                {leaders.length === 0 && <p className="px-4 pb-4">No student data yet.</p>}
                {leaders.map((student, index) => (
                  <div key={student.user_id} className="leader-row border-t border-border">
                    <IconTile size="sm" tone={index === 0 ? 'primary' : 'muted'}>{index + 1}</IconTile>
                    <strong className="ui-grow">{student.display_name || 'Learner'}</strong>
                    <b>{formatLeaderboardValue(board.key, student?.stats?.[board.key])}</b>
                  </div>
                ))}
              </section>
            );
          })}

          <SectionTitle title="Students">
            <span>{students.length > 0 ? `${Math.min(teacherStudentsVisible, students.length)} of ${students.length}` : ''}</span>
          </SectionTitle>
          {students.length === 0 ? (
            <StatusMessage icon="solar:users-group-rounded-bold" title="No students yet" message="Students appear here once they join." />
          ) : (
            <div className="ui-list">
              {students.slice(0, teacherStudentsVisible).map((student) => {
                const isOpen = expandedStudentId === student.user_id;
                const stats = student.stats || {};
                const loadingPosts = loadingTeacherStudentPosts && teacherSelectedStudent?.user_id === student.user_id;
                const details = [
                  ['Time', `${formatMinutesSpent(stats.minutes_today ?? 0)} today`, `${formatMinutesSpent(stats.minutes_last_7_days ?? 0)} in 7 days, ${formatMinutesSpent(stats.total_minutes ?? 0)} total`],
                  ['Streak', `${stats.current_streak ?? 0} days`, `Best ${stats.longest_streak ?? 0}, ${stats.active_days_last_30 ?? 0} active days in 30`],
                  ['Book lessons', `${stats.book_lessons_completed ?? 0}/${overview?.total_book_lessons ?? 0}`, `${stats.book_progress_percent ?? 0}% complete`],
                  ['Posts', `${stats.posts_last_7_days ?? 0} in 7 days`, `${stats.total_posts ?? 0} total`],
                  ['Conversation', stats.scenario_completed_today ? 'Completed' : 'Not done', 'Today'],
                  ['Picture', stats.picture_completed_today ? 'Completed' : 'Not done', 'Today'],
                ];
                return (
                  <div key={student.user_id}>
                    <button type="button" className="ui-list-row" aria-expanded={isOpen} onClick={tap(() => setExpandedStudentId(isOpen ? null : student.user_id))}>
                      <span className="ui-avatar" aria-hidden="true">{student.avatar_url || '😊'}</span>
                      <span className="truncate">{student.display_name || 'Learner'}</span>
                      {stats.was_active_today && <Badge tone="success">Active today</Badge>}
                      <Icon icon="solar:alt-arrow-down-linear" className={`ui-chevron transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                    </button>
                    {isOpen && (
                      <div className="flex flex-col gap-3 px-4 pb-4">
                        <p className="text-sm text-muted-foreground break-all">
                          {student.email && <>{student.email}<br /></>}
                          Last active {student.last_active_at ? getTimeAgo(student.last_active_at) : 'never'} · Joined {formatDashboardDate(student.joined_at)}
                        </p>
                        <div className="ui-grid-2">
                          {details.map(([label, value, note]) => (
                            <div key={label} className="ui-callout"><strong>{label}</strong><p className="font-bold">{value}</p><p className="!text-xs !text-muted-foreground">{note}</p></div>
                          ))}
                        </div>
                        <Button variant="secondary" size="sm" block loading={loadingPosts} disabled={!stats.total_posts} onClick={tap(() => loadTeacherStudentPosts(student))}>
                          {stats.total_posts ? 'View posts' : 'No posts yet'}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {teacherStudentsVisible < students.length && (
            <Button variant="secondary" block onClick={tap(() => setTeacherStudentsVisible((count) => count + 50))}>Show more ({students.length - teacherStudentsVisible} left)</Button>
          )}
        </>
      );
    }
    return (
      <Screen header={<ScreenHeader title="Teacher dashboard" subtitle={teacherDashboardData?.generated_at ? `Updated ${getTimeAgo(teacherDashboardData.generated_at)}` : 'Student activity'} onBack={goBack}
        trailing={<IconButton icon="solar:refresh-bold" label="Refresh dashboard" spin={loadingTeacherDashboard} disabled={loadingTeacherDashboard} onClick={tap(loadTeacherDashboard)} />} />}
      >
        {content}
      </Screen>
    );
  }

  function renderTeacherStudentPosts() {
    let content;
    if (teacherStudentPostsError) {
      content = <StatusMessage icon="solar:danger-triangle-bold" tone="danger" title="Couldn't load posts" message={teacherStudentPostsError} />;
    } else if (loadingTeacherStudentPosts && teacherStudentPosts.length === 0) {
      content = <Loading label="Loading posts…" />;
    } else if (teacherStudentPosts.length === 0) {
      content = <StatusMessage icon="solar:chat-round-dots-bold" title="No posts yet" message="This student has not posted to the community." />;
    } else {
      content = teacherStudentPosts.map((post) => (
        <button key={post.id} type="button" className="ui-card" onClick={tap(() => openTeacherStudentPost(post))}>
          {postSummary(post, { clamp: true })}
          <p className="mt-3 !text-[13px]">{getTimeAgo(post.created_at)} · {post.perfect_count || 0} perfect · {post.corrections_count || 0} corrections{post.audio_url ? ' · Recording' : ''}</p>
        </button>
      ));
    }
    return (
      <Screen header={<ScreenHeader title={teacherSelectedStudent?.display_name || 'Student posts'} subtitle="Community posts" onBack={goBack}
        trailing={<IconButton icon="solar:refresh-bold" label="Refresh posts" spin={loadingTeacherStudentPosts} disabled={loadingTeacherStudentPosts || !teacherSelectedStudent?.user_id} onClick={tap(() => loadTeacherStudentPosts(teacherSelectedStudent))} />} />}
      >
        {content}
      </Screen>
    );
  }

  function renderMyPosts() {
    return (
      <Screen header={<ScreenHeader title="My posts" onBack={goBack} />}>
        {loadingMyPosts ? <Loading label="Loading your posts…" /> : myPosts.length === 0 ? (
          <StatusMessage icon="solar:chat-round-dots-bold" title="No posts yet" message="Answers you share in Community appear here.">
            <Button className="mt-4" onClick={tap(() => { setShowMyPosts(false); if (activeTab !== 'community') navigateToTab('community'); })}>Go to Community</Button>
          </StatusMessage>
        ) : myPosts.map((post) => (
          <article key={post.id} className="ui-card">
            {postSummary(post)}
            {post.audio_url && <div className="mt-3">{renderPostAudio(post.id, post.audio_url)}</div>}
            <div className="flex items-center justify-between gap-3 mt-3">
              <p className="!text-[13px]">{getTimeAgo(post.created_at)}{post.perfect_count > 0 ? ` · ${post.perfect_count} perfect` : ''}</p>
              <IconButton
                icon="solar:trash-bin-trash-bold"
                label="Delete post"
                tone="danger"
                disabled={deletingPostId === post.id}
                onClick={tap(() => showConfirm({ title: 'Delete post?', message: "This can't be undone.", onConfirm: () => deleteMyPost(post.id) }))}
              />
            </div>
          </article>
        ))}
      </Screen>
    );
  }

  function renderDashboard() {
    const tabs = { home: renderHome, courses: renderCourses, community: renderCommunity, profile: renderProfile };
    const page = showStreaksPage ? renderStreaks
      : showTeacherStudentPosts ? renderTeacherStudentPosts
        : showTeacherDashboard ? renderTeacherDashboard
          : showMyPosts ? renderMyPosts
            : showLeaderboard ? renderLeaderboard : null;
    const showPost = activeTab === 'community' && communityView === 'post_detail' && selectedPost;
    const showExercise = activeTab === 'community' && !showPost && activeExerciseType;

    return (
      <div className="app-dashboard min-h-screen bg-background text-foreground">
        <div data-tab={activeTab} key={`tab-${tabTransitionKey}`} className="dashboard-pane tab-slide-right">
          {tabs[activeTab]()}
        </div>
        {showExercise && renderExercise()}
        {showPost && renderPostDetail()}
        {page && <div className="ui-overlay">{page()}</div>}
        <PrimaryNavigation activeTab={activeTab} hidden={!!(page || showPost || showExercise)} onNavigate={(tab) => { triggerHaptic(); navigateToTab(tab); }} />
      </div>
    );
  }

  // ---------- SPEAKING PRACTICE ----------

  function renderSpeakingModes() {
    return (
      <Screen header={<ScreenHeader title="Speaking practice" onBack={goBack} />}>
        {loadingSpeakingModes ? <Loading label="Loading…" /> : speakingModes.length === 0 ? (
          <StatusMessage icon="solar:microphone-3-bold" title="No speaking practice yet" message="Check back soon." />
        ) : speakingModes.map((mode) => {
          const isSelected = selectedSpeakingMode === mode.id;
          return (
            <section key={mode.id} className="ui-card is-flush">
              <button type="button" className="ui-list-row" aria-expanded={isSelected} onClick={tap(() => loadSpeakingLessons(mode.id))}>
                <IconTile icon="solar:microphone-3-bold" />
                <span>{mode.name || 'Practice'}{mode.description && <p>{mode.description}</p>}</span>
                <Icon icon="solar:alt-arrow-down-linear" className={`ui-chevron transition-transform ${isSelected ? 'rotate-180' : ''}`} />
              </button>
              {isSelected && (
                <div className="course-lessons">
                  {loadingSpeakingLessons ? <Loading compact /> : speakingLessons.length === 0 ? <p className="p-3">No lessons yet.</p> : speakingLessons.map((lesson) => {
                    const completed = isSpeakingLessonCompleted(lesson.id);
                    return (
                      <button key={lesson.id} type="button" className="lesson-row" onClick={() => openSpeakingLesson(lesson)}>
                        <IconTile tone={completed ? 'success' : 'primary'} icon={completed ? 'solar:check-circle-bold' : 'solar:microphone-3-bold'} />
                        <span className="ui-grow"><strong>{lesson.title}</strong>{lesson.prompt_text && <small>{lesson.prompt_text}</small>}</span>
                        <Icon icon="solar:alt-arrow-right-linear" className="ui-chevron" />
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </Screen>
    );
  }

  function renderSpeakingLesson() {
    const title = activeSpeakingLesson.title || "Speaking practice";
    if (speakingLessonItems.length === 0) {
      return <Screen center header={<ScreenHeader title={title} onBack={goBack} />}><Loading label="Loading lesson…" /></Screen>;
    }
    if (speakingLessonComplete) {
      return (
        <Screen center footer={<Button block onClick={goBack}>Continue</Button>}>
          <audio autoPlay src="/Quiz pass123.mp3" />
          <StatusMessage celebrate title="Speaking complete" arabic="أحسنت!" message={`You practised ${speakingLessonItems.length} phrases.`} />
        </Screen>
      );
    }
    const item = speakingLessonItems[currentSpeakingItemIndex];
    const isLast = currentSpeakingItemIndex === speakingLessonItems.length - 1;
    const isTranslate = currentSpeakingModeType === 'speaking_translate';
    const clearAttempt = () => {
      setSpeakingItemCorrect(false);
      setSpeechFeedback(null);
      setSpokenText("");
      setSpeechError("");
      setAiFeedback(null);
    };
    const next = tap(() => {
      if (isLast) {
        setSpeakingLessonComplete(true);
        playCelebrationSound();
        saveSpeakingLessonProgress(activeSpeakingLesson.id);
        return;
      }
      setTransitionDirection("forward");
      setCurrentSpeakingItemIndex((index) => index + 1);
      clearAttempt();
    });
    return (
      <Screen
        contentKey={currentSpeakingItemIndex}
        header={<ScreenHeader title={title} onBack={goBack} progress={(currentSpeakingItemIndex / speakingLessonItems.length) * 100} />}
        footer={speechFeedback && !isCheckingAnswer ? (
          <>
            {!speakingItemCorrect && <Button variant="secondary" className="flex-1" onClick={tap(clearAttempt)}>Try again</Button>}
            <Button className="flex-1" onClick={next}>{!speakingItemCorrect ? 'Skip' : isLast ? 'Finish' : 'Continue'}</Button>
          </>
        ) : null}
      >
        <p className="ui-eyebrow text-center">{isTranslate ? 'Say this in Arabic' : 'Say this phrase'}</p>
        <PhraseCard arabic={isTranslate ? null : item.arabic_text} english={item.english_text} />
        {!speechFeedback && (
          <div className="ui-recorder">
            <MicButton recording={isRecording} loading={isCheckingAnswer} onClick={tap(() => (isRecording ? stopRecording() : (clearAttempt(), startRecording())))} />
            <p role="status">{isCheckingAnswer ? 'Checking your answer…' : isRecording ? 'Recording… tap to stop' : 'Tap to record'}</p>
            {!isTranslate && !isRecording && <Button variant="tint" size="sm" icon="solar:volume-loud-bold" onClick={tap(() => speakArabic(item.arabic_text))}>Listen first</Button>}
          </div>
        )}
        {speechError && <p className="ui-error" role="alert">{speechError}</p>}
        {renderSpeechFeedback({ expected: isTranslate ? item.arabic_text : null })}
        {loadingAiFeedback && <Loading compact label="Preparing feedback…" />}
        {aiFeedback && !loadingAiFeedback && (
          <div className="ui-card ui-stack">
            <h3>AI tutor feedback</h3>
            {aiFeedback.feedback && <p>{aiFeedback.feedback}</p>}
            {aiFeedback.corrections?.map((correction, index) => (
              <div key={index} className="ui-stack">
                <div className="ui-callout is-danger"><strong>You said</strong><p dir="rtl" lang="ar">{correction.said}</p></div>
                <div className="ui-callout is-success"><strong>Better</strong><p dir="rtl" lang="ar">{correction.better}</p></div>
                {correction.explanation && <p>{correction.explanation}</p>}
              </div>
            ))}
            {aiFeedback.encouragement && <p>{aiFeedback.encouragement}</p>}
          </div>
        )}
      </Screen>
    );
  }

  // ---------- WORD OF THE DAY ----------

  function renderWordOfTheDay() {
    const title = "Word of the Day";
    if (loadingWotd) {
      return <Screen center header={<ScreenHeader title={title} onBack={goBack} />}><Loading label="Loading today's word…" /></Screen>;
    }
    if (!currentWotd) {
      return (
        <Screen center header={<ScreenHeader title={title} onBack={goBack} />} footer={<Button block onClick={tap(loadWordOfTheDay)}>Try again</Button>}>
          <StatusMessage icon="solar:sun-bold" title="No word to show" message="Check your connection, then try again." />
        </Screen>
      );
    }

    const steps = 2 + wotdExamples.length;
    const goTo = (phase) => tap(() => { setTransitionDirection("forward"); setWotdPhase(phase); });

    if (wotdPhase === "intro") {
      return (
        <Screen center back={goingBack} contentKey="intro" header={<ScreenHeader title={title} onBack={goBack} />} footer={<Button block onClick={goTo("word")}>Start</Button>}>
          <StatusMessage icon="solar:sun-bold" arabic="كلمة اليوم" title="Today's phrase" message="Learn one phrase and see how it is used." />
        </Screen>
      );
    }
    if (wotdPhase === "word") {
      return (
        <Screen
          center
          back={goingBack}
          contentKey="word"
          header={<ScreenHeader title={title} onBack={goBack} progress={(1 / steps) * 100} />}
          footer={<CarouselActions onPrevious={goBack} onListen={tap(() => speakAiAudio(currentWotd.arabic_text))} onNext={goTo(wotdExamples.length > 0 ? "examples" : "complete")} nextLabel={wotdExamples.length > 0 ? "See examples" : "Finish"} />}
        >
          <PhraseCard arabic={currentWotd.arabic_text} transliteration={currentWotd.transliteration} english={currentWotd.english_text} />
        </Screen>
      );
    }
    if (wotdPhase === "examples" && wotdExamples[wotdExampleIndex]) {
      const example = wotdExamples[wotdExampleIndex];
      const isLast = wotdExampleIndex === wotdExamples.length - 1;
      return (
        <Screen
          center
          back={goingBack}
          contentKey={`example-${wotdExampleIndex}`}
          header={<ScreenHeader title={`Example ${wotdExampleIndex + 1} of ${wotdExamples.length}`} onBack={goBack} progress={((2 + wotdExampleIndex) / steps) * 100} />}
          footer={<CarouselActions onPrevious={goBack} onListen={tap(() => speakAiAudio(example.example_arabic))} onNext={isLast ? goTo("complete") : tap(() => { setTransitionDirection("forward"); setWotdExampleIndex((index) => index + 1); })} nextLabel={isLast ? "Finish" : "Next"} />}
        >
          <PhraseCard size="md" arabic={example.example_arabic} english={example.example_english} note={example.notes} />
        </Screen>
      );
    }
    return (
      <Screen
        center
        contentKey="complete"
        header={<ScreenHeader title={title} onBack={goBack} close />}
        footer={<>
          <IconButton icon="solar:share-bold" label="Share the app" className="is-large" onClick={shareIhyaArabicApp} />
          <Button className="flex-1" onClick={goBack}>Back to home</Button>
        </>}
      >
        <StatusMessage celebrate title="Well done" message="Come back tomorrow for a new phrase." />
        <PhraseCard size="md" arabic={currentWotd.arabic_text} english={currentWotd.english_text} />
      </Screen>
    );
  }

  // ---------- PICTURE OF THE DAY ----------

  function renderPictureVocabHint() {
    return (
      <div className="ui-stack">
        <SectionTitle title="Useful words">
          <IconButton icon="solar:close-circle-linear" label="Hide useful words" tone="quiet" onClick={tap(() => setShowPictureHint(false))} />
        </SectionTitle>
        <div className="hint-list">
          {pictureVocab.map((item, index) => (
            <div key={index}>
              <strong dir="rtl" lang="ar">{item.arabic_text || item.arabic}</strong>
              <small>{item.english_text || item.english}</small>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const listenTo = (text) => <IconButton icon="solar:volume-loud-bold" label="Listen" tone="primary" onClick={() => { triggerHapticOnly(); speakArabic(text); }} />;

  function renderChallenge(step, index) {
    const isCorrection = step.type === 'correction_challenge';
    const result = challengeResult[index];
    const done = challengeCompleted[index];
    const isCurrent = index === pictureFeedbackIndex;
    return (
      <>
        <Badge>{isCorrection ? 'Practise a correction' : 'Follow-up question'}</Badge>
        {isCorrection ? (
          <>
            {step.instruction && <p>{step.instruction}</p>}
            <div className="ui-callout is-danger"><strong>You said</strong><p dir="rtl" lang="ar">{step.original}</p></div>
            <div className="ui-callout is-success flex items-center gap-3">
              <div className="ui-grow"><strong className="text-[13px]">Say this</strong><p dir="rtl" lang="ar">{step.corrected}</p></div>
              {listenTo(step.corrected)}
            </div>
          </>
        ) : (
          <>
            <p dir="rtl" lang="ar" className="post-answer">{step.prompt}</p>
            {step.promptTranslation && <p>{step.promptTranslation}</p>}
            {step.starterWords?.length > 0 && (
              <div className="ui-chips" dir="rtl" lang="ar">{step.starterWords.map((word, wordIndex) => <span key={wordIndex} className="ui-callout ui-arabic !py-1 text-lg">{word}</span>)}</div>
            )}
            {!step.starterWords && step.hint && <p dir="rtl" lang="ar" className="ui-arabic">{step.hint}</p>}
          </>
        )}
        {result && (!done || result.good || !isCorrection) && (
          <div className={`ui-callout ${result.good ? 'is-success' : 'is-danger'}`} role="status"><p>{result.feedback}</p></div>
        )}
        {done && !result && <Badge tone="muted">Skipped</Badge>}
        {isCurrent && !done && (
          <div className="ui-recorder">
            <MicButton
              recording={challengeRecording}
              loading={challengeChecking}
              seconds={isCorrection ? 10 : 60}
              onClick={tap(() => (challengeRecording ? stopChallengeRecording(index) : startChallengeRecording(index)))}
            />
            <p role="status">{challengeChecking ? 'Checking your answer…' : challengeRecording ? 'Recording… tap to stop' : result ? 'Tap to try again' : 'Tap to record'}</p>
            {!challengeRecording && !challengeChecking && (
              <Button variant="ghost" size="sm" onClick={tap(() => setChallengeCompleted((previous) => ({ ...previous, [index]: true })))}>Skip</Button>
            )}
          </div>
        )}
      </>
    );
  }

  const vocabUsageLabel = (used, total) => {
    const ratio = used / (total || 1);
    if (ratio >= 0.75) return 'You used most of the words';
    return ratio >= 0.5 ? 'You used a good number of the words' : 'You used some of the words';
  };

  function renderFeedbackStep(step, index) {
    if (step.type === 'correction_challenge' || step.type === 'speak_challenge') return renderChallenge(step, index);
    if (step.type === 'improvement') {
      return (
        <>
          <Badge tone="accent">Take it further</Badge>
          <p className="!text-foreground">{step.suggestion}</p>
          {step.example && (
            <div className="ui-callout is-primary flex items-center gap-3">
              <p dir="rtl" lang="ar" className="ui-grow">{step.example}</p>
              {listenTo(step.example)}
            </div>
          )}
        </>
      );
    }
    if (step.type === 'vocab_check') {
      return (
        <>
          <Badge tone="success">Useful words</Badge>
          <h3>{vocabUsageLabel(step.used?.length ?? 0, pictureVocab.length)}</h3>
          {step.used?.length > 0 && <div className="ui-callout is-success"><strong>Used</strong><p dir="rtl" lang="ar">{step.used.join('، ')}</p></div>}
          {step.missed?.length > 0 && <div className="ui-callout"><strong>Try next time</strong><p dir="rtl" lang="ar">{step.missed.join('، ')}</p></div>}
        </>
      );
    }
    return (
      <>
        {step.snippet && <p dir="rtl" lang="ar" className="post-answer">{step.snippet}</p>}
        <p className="!text-foreground">{step.analysis}</p>
        {step.tip && <div className="ui-callout is-primary"><strong><Icon icon="solar:lightbulb-bolt-bold" />Tip</strong><p>{step.tip}</p></div>}
        {step.teach && (
          <div className="ui-callout is-success flex items-center gap-3">
            <div className="ui-grow"><strong className="text-[13px]">{step.teach.label}</strong><p dir="rtl" lang="ar">{step.teach.arabic}</p><p>{step.teach.english}</p></div>
            {listenTo(step.teach.arabic)}
          </div>
        )}
      </>
    );
  }

  function renderPictureOfTheDay() {
    const pageTitle = "Picture of the Day";
    if (loadingPictureLessons) {
      return <Screen center header={<ScreenHeader title={pageTitle} onBack={goBack} />}><Loading label="Loading today's picture…" /></Screen>;
    }
    if (!activePictureLesson) {
      return (
        <Screen center header={<ScreenHeader title={pageTitle} onBack={goBack} />} footer={<Button block onClick={tap(loadPictureOfTheDay)}>Try again</Button>}>
          <StatusMessage icon="solar:gallery-bold" title="No picture to show" message="Check your connection, then try again." />
        </Screen>
      );
    }

    const lesson = activePictureLesson;
    const header = (extra) => <ScreenHeader title={lesson.title} subtitle={pageTitle} onBack={goBack} {...extra} />;
    const startDescribing = tap(() => { setTransitionDirection("forward"); openPictureDescribePractice(); });

    if (picturePhase === "vocab") {
      const item = pictureVocab[pictureVocabIndex];
      if (!item) {
        return (
          <Screen center header={header()} footer={<Button block onClick={startDescribing}>View picture</Button>}>
            <StatusMessage icon="solar:gallery-bold" title="Ready to describe it?" message="There are no new words for today's picture." />
          </Screen>
        );
      }
      const isLast = pictureVocabIndex === pictureVocab.length - 1;
      return (
        <Screen
          center
          back={goingBack}
          contentKey={`vocab-${pictureVocabIndex}`}
          header={header({ subtitle: `Word ${pictureVocabIndex + 1} of ${pictureVocab.length}`, progress: ((pictureVocabIndex + 1) / pictureVocab.length) * 100 })}
          footer={(
            <CarouselActions
              onPrevious={goBack}
              onListen={tap(() => speakArabic(item.arabic_text || item.arabic))}
              onNext={isLast ? startDescribing : tap(() => { setTransitionDirection("forward"); setPictureVocabIndex((index) => index + 1); })}
              nextLabel={isLast ? "Describe it" : "Next"}
            />
          )}
        >
          <PhraseCard arabic={item.arabic_text || item.arabic} english={item.english_text || item.english} note={item.note} />
        </Screen>
      );
    }

    if (picturePhase === "picture") {
      const analysis = ['Listening to your recording…', 'Reading your sentences…', 'Checking grammar…', 'Checking the words you used…', 'Preparing your feedback…', 'Almost ready…'];
      const reminder = pictureVocab.length > 0 ? pictureVocab[analysisStep % pictureVocab.length] : null;
      return (
        <div className="ui-screen">
          {header()}
          <main className="ui-screen-main is-centered">
            <div className="ui-screen-content">
              <img src={lesson.image_url} alt="Today's picture to describe" className="picture-frame" />
            </div>
          </main>
          <div className="ui-dock">
            <div className="ui-dock-inner">
              {pictureCheckingAnswer ? (
                <div className="ui-stack text-center" role="status">
                  <p className="font-bold">{analysis[Math.min(analysisStep, analysis.length - 1)]}</p>
                  <ProgressBar value={Math.min(((analysisStep + 1) / analysis.length) * 100, 95)} label="Analysis progress" />
                  {reminder && <div className="ui-callout text-center"><p>Did you say this one?</p><p dir="rtl" lang="ar" className="text-center">{reminder.arabic_text || reminder.arabic}</p><p>{reminder.english_text || reminder.english}</p></div>}
                </div>
              ) : (
                <>
                  {speechError && <p className="ui-error" role="alert">{speechError}</p>}
                  {showPictureHint && renderPictureVocabHint()}
                  <p className="ui-lead text-center" role="status">
                    {pictureRecording ? `Recording… ${formatAudioTime(pictureRecordingTime)} of ${formatAudioTime(PICTURE_MAX_RECORD_SECONDS)}` : 'Describe everything you can see, in Arabic.'}
                  </p>
                  {pictureRecording && <ProgressBar value={(pictureRecordingTime / PICTURE_MAX_RECORD_SECONDS) * 100} label="Recording time" />}
                  <div className="ui-dock-controls">
                    {pictureVocab.length > 0 ? (
                      <IconButton icon="solar:lightbulb-bolt-bold" label="Useful words" tone={showPictureHint ? 'primary' : undefined} className="is-large" aria-pressed={showPictureHint} onClick={tap(() => setShowPictureHint(!showPictureHint))} />
                    ) : <span />}
                    <MicButton recording={pictureRecording} onClick={tap(() => (pictureRecording ? stopPictureRecording() : startPictureRecording()))} />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      );
    }

    const retry = {
      silence: { icon: 'solar:microphone-3-bold', title: "We didn't hear anything", message: 'Check your microphone and speak clearly in Arabic.' },
      not_arabic: { icon: 'solar:microphone-3-bold', title: 'Please speak in Arabic', message: 'It sounded like another language. Describe the picture again using the useful words.' },
      too_short: { icon: 'solar:pen-bold', title: 'Say a little more', message: 'Aim for three or four sentences and mention the details you can see.' },
    }[picturePhase];
    if (retry) {
      return (
        <Screen center contentKey={picturePhase} header={header()} footer={<Button block onClick={tap(() => { setPictureTranscript(""); setPicturePhase("picture"); })}>Try again</Button>}>
          <StatusMessage {...retry} />
        </Screen>
      );
    }

    if (picturePhase === "feedback") {
      const step = pictureFeedbackSteps[pictureFeedbackIndex];
      const isFinished = !step;
      const mustAnswer = step && ['correction_challenge', 'speak_challenge'].includes(step.type) && !challengeCompleted[pictureFeedbackIndex];
      const rating = pictureScore && { excellent: ['Excellent', 'success'], good: ['Good', 'success'] }[pictureScore] || ['Fair', 'primary'];
      return (
        <Screen
          contentKey={`feedback-${pictureFeedbackIndex}`}
          header={header({ subtitle: 'Your feedback', progress: (pictureFeedbackIndex / Math.max(pictureFeedbackSteps.length, 1)) * 100 })}
          footer={isFinished
            ? <Button block onClick={tap(() => setPicturePhase("completed"))}>Done</Button>
            : <Button block disabled={mustAnswer || challengeChecking || challengeRecording} onClick={tap(() => { setTransitionDirection("forward"); setPictureFeedbackIndex(pictureFeedbackIndex + 1); })}>Continue</Button>}
        >
          {isFinished ? (
            <>
              <StatusMessage icon="solar:cup-star-bold" arabic="أحسنت!" title={pictureScore ? `${rating[0]} work` : 'Good work'} message={pictureVocabStats ? `${vocabUsageLabel(pictureVocabStats.vocabUsed, pictureVocabStats.vocabTotal)}.` : 'You finished today’s feedback.'} />
              <img src={lesson.image_url} alt="" className="picture-frame is-compact" />
            </>
          ) : (
            <>
              {pictureFeedbackIndex === 0 && (
                <>
                  <img src={lesson.image_url} alt="" className="picture-frame is-compact" />
                  {pictureScore && <Badge tone={rating[1]} icon="solar:star-bold">{rating[0]}</Badge>}
                  {pictureTranscript && <div className="ui-callout"><strong>What you said</strong><p dir="rtl" lang="ar">{pictureTranscript}</p></div>}
                </>
              )}
              <div className="ui-card ui-stack">{renderFeedbackStep(step, pictureFeedbackIndex)}</div>
            </>
          )}
        </Screen>
      );
    }

    if (picturePhase === "completed") {
      return (
        <Screen center contentKey="completed" header={<ScreenHeader title={pageTitle} onBack={goBack} close />} footer={<Button block onClick={goBack}>Back to home</Button>}>
          <StatusMessage celebrate arabic="أحسنت!" title="Picture complete" message="Come back tomorrow for a new one." />
        </Screen>
      );
    }

    return (
      <Screen back={goingBack} contentKey="intro" header={header()} footer={<Button block onClick={tap(() => { setTransitionDirection("forward"); setPictureVocabIndex(0); setPicturePhase("vocab"); })}>Learn the words</Button>}>
        <img src={lesson.image_url} alt="Today's picture" className="picture-frame" />
        <div className="text-center">
          {lesson.title_ar && <p className="ui-arabic text-2xl font-semibold" dir="rtl" lang="ar">{lesson.title_ar}</p>}
          <p className="ui-lead">Look closely. First you will learn some useful words, then describe everything you can see.</p>
        </div>
      </Screen>
    );
  }

  // ---------- QUIZ ----------

  function renderQuiz() {
    if (quizFinished && hearts > 0) {
      return (
        <Screen center contentKey="passed" footer={<Button block onClick={goBack}>Continue learning</Button>}>
          <audio autoPlay src="/Quiz pass123.mp3" />
          <StatusMessage celebrate arabic="أحسنت!" title="Lesson complete" message={`You finished ${activeLesson.title}.`}>
            <div className="ui-stat-row">
              <div><strong>{questions.length}</strong><small>{questions.length === 1 ? 'Question' : 'Questions'}</small></div>
              <div><strong>{hearts}/5</strong><small>Hearts left</small></div>
            </div>
          </StatusMessage>
        </Screen>
      );
    }
    if (quizFinished) {
      return (
        <Screen
          center
          contentKey="failed"
          header={<ScreenHeader title="Quiz" onBack={goBack} close />}
          footer={<div className="ui-stack">
            <Button block onClick={tap(startQuiz)}>Try again</Button>
            <Button variant="secondary" block onClick={goBack}>Leave lesson</Button>
          </div>}
        >
          <StatusMessage icon="solar:heart-broken-bold" tone="secondary" title="Out of hearts" message="Review the lesson if you need to, then have another go." />
        </Screen>
      );
    }

    const question = questions[currentQuestionIndex];
    if (!question) return <Screen center header={<ScreenHeader title="Quiz" onBack={goBack} close />}><Loading label="Loading quiz…" /></Screen>;
    const isCorrect = answerResult === 'correct';
    const isLast = currentQuestionIndex === questions.length - 1;
    return (
      <Screen
        center
        contentKey={question.id}
        header={(
          <ScreenHeader
            title={`Question ${currentQuestionIndex + 1} of ${questions.length}`}
            onBack={goBack}
            close
            progress={((currentQuestionIndex + (hasAnswered ? 1 : 0)) / questions.length) * 100}
            trailing={<span className="ui-hearts" aria-label={`${hearts} hearts left`}><Icon icon="solar:heart-bold" />{hearts}</span>}
          />
        )}
        footer={(
          <div className="ui-stack">
            {hasAnswered && (
              <p className={`quiz-feedback ${isCorrect ? '' : 'is-wrong'}`} role="status">
                <Icon icon={isCorrect ? 'solar:check-circle-bold' : 'solar:close-circle-bold'} />
                {isCorrect ? 'Correct, well done' : 'Not quite. The right answer is highlighted.'}
              </p>
            )}
            {hasAnswered
              ? <Button block onClick={tap(goToNextQuestion)}>{isLast ? 'Finish quiz' : 'Next question'}</Button>
              : <Button block disabled={selectedOptionId === null} onClick={handleConfirmAnswer}>Check answer</Button>}
          </div>
        )}
      >
        <h2 className="quiz-question" dir="auto">{question.prompt_text}</h2>
        <div className="quiz-choices">
          {question.options.map((option, index) => {
            const isSelected = selectedOptionId === option.id;
            const state = !hasAnswered ? (isSelected ? 'is-selected' : '')
              : option.is_correct ? 'is-correct' : isSelected ? 'is-wrong' : '';
            return (
              <button key={option.id} type="button" className={`quiz-choice ${state}`} aria-pressed={isSelected} disabled={hasAnswered} onClick={() => handleOptionClick(option)}>
                <IconTile size="sm" icon={state === 'is-correct' ? 'solar:check-circle-bold' : state === 'is-wrong' ? 'solar:close-circle-bold' : undefined}>{String.fromCharCode(65 + index)}</IconTile>
                <span className={/[\u0600-\u06FF]/.test(option.text) ? 'is-arabic' : undefined}>{option.text}</span>
              </button>
            );
          })}
        </div>
      </Screen>
    );
  }

  // ---------- BOOK LESSON ----------

  function renderLesson() {
    const next = tap(() => goToLessonStep(1));
    const stepIndex = Math.max(0, lessonSteps.indexOf(lessonPhase));
    const header = (extra) => (
      <ScreenHeader title={activeLesson.title} onBack={goBack} close={lessonPhase === "lesson"} progress={(stepIndex / lessonSteps.length) * 100} {...extra} />
    );
    const shared = { back: goingBack, contentKey: lessonPhase, header: header() };

    const intro = {
      intro_grammar: { image: '/images/explanation-icon.webp', title: 'The story explained', text: "Let's look at the story in more detail." },
      intro_vocab: { image: '/images/vocab-book.webp', title: 'New words', text: "Let's go over the words you have just met." },
      intro_drills: { image: '/images/sentence-practice.webp', title: 'Words in sentences', text: 'See how the new words are used.' },
    }[lessonPhase];
    if (intro) {
      return (
        <Screen {...shared} center footer={<Button block onClick={next}>Continue</Button>}>
          <img src={intro.image} alt="" className="lesson-illustration" />
          <div className="lesson-intro"><h2>{intro.title}</h2><p className="ui-lead">{intro.text}</p></div>
        </Screen>
      );
    }

    const carousel = {
      grammar: [grammarNotes, grammarIndex, setGrammarIndex],
      vocab: [vocabItems, vocabIndex, setVocabIndex],
      explain: [explanations, explanationIndex, setExplanationIndex],
    }[lessonPhase];
    if (carousel) {
      const [items, index, setIndex] = carousel;
      const item = items[index];
      const arabic = item && (item.content_ar || item.arabic || item.arabic_sentence);
      return (
        <Screen
          {...shared}
          center
          contentKey={`${lessonPhase}-${index}`}
          header={header({ subtitle: `${index + 1} of ${items.length}` })}
          footer={(
            <CarouselActions
              onPrevious={goBack}
              onListen={arabic ? tap(() => speakArabic(arabic)) : null}
              onNext={index < items.length - 1 ? tap(() => { setTransitionDirection("forward"); setIndex(index + 1); }) : next}
              nextLabel={index < items.length - 1 ? 'Next' : 'Continue'}
            />
          )}
        >
          {item && lessonPhase === "grammar" ? (
            <div className="ui-card ui-stack">
              <h2 className="text-xl font-bold" dir="auto">{item.title}</h2>
              <p className="!text-base whitespace-pre-line !text-foreground">{item.content_en}</p>
              {item.content_ar && <div className="ui-callout is-primary"><p dir="rtl" lang="ar" className="whitespace-pre-line">{item.content_ar}</p></div>}
            </div>
          ) : item && (
            <PhraseCard size={lessonPhase === "explain" ? 'md' : undefined} arabic={arabic} english={item.english || item.english_sentence} note={item.note} />
          )}
        </Screen>
      );
    }

    if (lessonPhase === "speaking") {
      const prompt = speakingExercises[0]?.prompt_ar;
      return (
        <Screen {...shared} center footer={<Button block variant={speechFeedback ? 'primary' : 'secondary'} disabled={isCheckingAnswer} onClick={next}>{speechFeedback ? 'Continue' : 'Skip'}</Button>}>
          <p className="ui-eyebrow text-center">Say this out loud</p>
          <PhraseCard arabic={prompt} />
          <div className="ui-recorder">
            <MicButton recording={isRecording} loading={isCheckingAnswer} onClick={tap(() => (isRecording ? stopRecording() : startRecording()))} />
            <p role="status">{isCheckingAnswer ? 'Checking your answer…' : isRecording ? 'Recording… tap to stop' : speechFeedback ? 'Tap to try again' : 'Tap to record'}</p>
            {!isRecording && !isCheckingAnswer && <Button variant="tint" size="sm" icon="solar:volume-loud-bold" onClick={tap(() => speakArabic(prompt))}>Listen first</Button>}
          </div>
          {speechError && <p className="ui-error" role="alert">{speechError}</p>}
          {renderSpeechFeedback()}
        </Screen>
      );
    }

    const lessonAudio = activeLesson.audio_url && (
      <audio
        ref={audioRef}
        src={activeLesson.audio_url}
        preload="auto"
        onError={(event) => console.error('Lesson audio failed to load:', event.target.error?.code)}
        onTimeUpdate={(event) => {
          const element = event.target;
          // Story paragraphs share one recording, so stop at the end of the chosen one.
          if (playingParagraphId && playingParagraphEnd != null && element.currentTime >= playingParagraphEnd) {
            element.pause();
            setAudioPlaying(false);
            setPlayingParagraphId(null);
            setPlayingParagraphEnd(null);
            return;
          }
          if (activeLesson.lesson_format !== "blocks" && element.duration > 0) {
            setAudioProgress((element.currentTime / element.duration) * 100);
          }
        }}
        onEnded={() => {
          setDialogueFinished(true);
          setAudioPlaying(false);
          setAudioCompleted(true);
          setAudioProgress(100);
          setDialogueAudioStarted(false);
          setIsDialogueSlow(false);
          setShowDialogueReview(true);
          setPlayingParagraphId(null);
          setPlayingParagraphEnd(null);
        }}
      />
    );
    const toggleAudio = () => {
      if (audioPlaying) return handlePauseDialogue();
      if (dialogueAudioStarted && !audioCompleted) return handleResumeDialogue();
      handleStartLessonAudio();
    };

    if (lessonPhase === "relisten") {
      return (
        <Screen {...shared} center footer={<Button block variant={audioCompleted ? 'primary' : 'secondary'} onClick={next}>{audioCompleted ? 'Continue to quiz' : 'Skip to quiz'}</Button>}>
          {lessonAudio}
          <div className="lesson-intro"><h2>Listen once more</h2><p className="ui-lead">This time without the text. Trust your ears.</p></div>
          <div className="relisten-play">
            <svg className="progress-ring" viewBox="0 0 100 100" aria-hidden="true">
              <circle cx="50" cy="50" r="46" />
              <circle cx="50" cy="50" r="46" pathLength="100" strokeDasharray={`${audioProgress} 100`} opacity={audioProgress > 0 ? 1 : 0} />
            </svg>
            <button type="button" onClick={toggleAudio} aria-label={audioPlaying ? 'Pause' : 'Play'}>
              <Icon icon={audioPlaying ? 'solar:pause-bold' : audioCompleted ? 'solar:restart-bold' : 'solar:play-bold'} />
            </button>
          </div>
        </Screen>
      );
    }

    if (lessonPhase === "pre_quiz") {
      const ready = questions.length > 0;
      return (
        <Screen {...shared} center footer={ready
          ? <Button block onClick={tap(startQuiz)}>Start quiz</Button>
          : <Button block loading={loadingQuestions} onClick={() => { lessonContentCache.current.delete(activeLesson.id); openLesson(activeLesson); }}>Reload lesson</Button>}
        >
          {ready
            ? <StatusMessage icon="solar:question-circle-bold" arabic="مُستَعِد؟" title="Ready for the quiz?" message={`${questions.length} ${questions.length === 1 ? 'question' : 'questions'}, five hearts. Pass it to complete the lesson.`} />
            : <StatusMessage icon="solar:danger-triangle-bold" title="The quiz didn't load" message="Check your connection and reload the lesson." />}
        </Screen>
      );
    }

    // The story itself
    const isBlocks = activeLesson.lesson_format === "blocks";
    const byOrder = (a, b) => (a.order_index ?? 0) - (b.order_index ?? 0);
    const paragraphs = lessonBlocks.filter((block) => block.block_type === "paragraph").sort(byOrder);
    const dialogue = lessonBlocks.filter((block) => block.block_type === "dialogue").sort(byOrder);
    const isLoading = loadingQuestions || loadingBlocks;
    const isEmpty = isBlocks && !isLoading && paragraphs.length === 0 && dialogue.length === 0;
    const showsPlayer = !isLoading && !isEmpty && activeLesson.audio_url && paragraphs.length === 0;
    const canContinue = !isLoading && !isEmpty && (paragraphs.length > 0
      ? !activeLesson.audio_url || clickedParagraphs.has(paragraphs[paragraphs.length - 1].id) || audioCompleted
      : !activeLesson.audio_url || audioCompleted);
    const hasTranslations = [...paragraphs, ...dialogue].some((block) => block.text_en);
    const showTranslations = paragraphs.length > 0 ? showParagraphTranslations : showDialogueTranslations;
    const setShowTranslations = paragraphs.length > 0 ? setShowParagraphTranslations : setShowDialogueTranslations;
    const visibleLines = !activeLesson.audio_url || showDialogueReview ? dialogue : dialogue.slice(0, revealedCount);

    return (
      <Screen
        {...shared}
        footer={isEmpty
          ? <Button block onClick={() => { lessonContentCache.current.delete(activeLesson.id); openLesson(activeLesson); }}>Reload lesson</Button>
          : showsPlayer && !audioCompleted
            ? <Button block icon={audioPlaying ? 'solar:pause-bold' : 'solar:play-bold'} onClick={toggleAudio}>{audioPlaying ? 'Pause' : dialogueAudioStarted ? 'Resume' : 'Play the story'}</Button>
            : <Button block disabled={!canContinue} loading={isLoading} onClick={next}>Continue</Button>}
      >
        {lessonAudio}
        <div className="lesson-intro">
          <h2 dir="auto">{activeLesson.title}</h2>
          {activeLesson.description && <p className="ui-lead" dir="auto">{activeLesson.description}</p>}
        </div>

        {isLoading ? <Loading label="Loading your lesson…" /> : isEmpty ? (
          <StatusMessage icon="solar:danger-triangle-bold" title="This lesson didn't load" message="Check your connection and try again." />
        ) : (
          <>
            <div className="lesson-controls">
              {hasTranslations && (
                <Button variant="secondary" size="sm" icon="solar:document-text-bold" aria-pressed={showTranslations} onClick={tap(() => setShowTranslations((shown) => !shown))}>Translation</Button>
              )}
              {showsPlayer && dialogueAudioStarted && !audioCompleted && (
                <Button variant="secondary" size="sm" aria-pressed={isDialogueSlow} onClick={toggleDialogueSpeed}>Slow 0.8×</Button>
              )}
              {showsPlayer && audioCompleted && (
                <Button variant="secondary" size="sm" icon="solar:restart-bold" onClick={handleStartLessonAudio}>Play again</Button>
              )}
            </div>

            {paragraphs.length > 0 && activeLesson.audio_url && <p className="ui-lead text-center">Tap each paragraph to hear it. Tap again while it plays to slow it down.</p>}
            {paragraphs.map((block) => {
              const isPlaying = playingParagraphId === block.id && audioPlaying;
              return (
                <button
                  key={block.id}
                  type="button"
                  className={`story-paragraph ${isPlaying ? 'is-playing' : clickedParagraphs.has(block.id) ? 'is-heard' : ''}`}
                  onClick={() => {
                    setClickedParagraphs((previous) => new Set([...previous, block.id]));
                    handleParagraphClick(block);
                  }}
                >
                  <IconTile size="sm" tone={isPlaying ? 'primary' : clickedParagraphs.has(block.id) ? 'success' : 'primary'} icon={isPlaying ? 'solar:volume-loud-bold' : clickedParagraphs.has(block.id) ? 'solar:check-circle-bold' : 'solar:play-bold'} />
                  <span>
                    <span dir="rtl" lang="ar">{block.text_ar}</span>
                    {showParagraphTranslations && block.text_en && <em>{block.text_en}</em>}
                    {isPlaying && <em>{isSlowSpeed ? 'Playing slowly' : 'Playing'}</em>}
                  </span>
                </button>
              );
            })}

            {dialogue.length > 0 && (visibleLines.length > 0 ? (
              <div className="dialogue-lines">
                {visibleLines.map((line) => <DialogueLine key={line.id} line={line} showTranslation={showDialogueTranslations} follow={audioPlaying} />)}
              </div>
            ) : (
              <StatusMessage icon="solar:volume-loud-bold" title="Listen to the story" message="Each line appears as it is spoken." />
            ))}

            {!isBlocks && activeLesson.transcript_ar && <div className="ui-card"><p dir="rtl" lang="ar" className="post-answer whitespace-pre-line">{activeLesson.transcript_ar}</p></div>}
            {activeLesson.notes && <div className="ui-callout"><strong>Notes</strong><p className="whitespace-pre-line">{activeLesson.notes}</p></div>}
          </>
        )}
      </Screen>
    );
  }

  // ---------- DIALOGS (shown above whichever screen is open) ----------

  function renderOverlays() {
    return (
      <>
        {transitioning && !activeLesson && (
          <div className="transition-overlay"><div className="transition-card"><Leapfrog size="40" speed="2.5" color="var(--primary)" /></div></div>
        )}

        {showReportProblem && (
          <Dialog
            title="Report a problem"
            message="Tell us what went wrong and we'll look into it."
            icon="solar:bug-bold"
            onClose={goBack}
            actions={<>
              <Button variant="secondary" disabled={reportProblemSubmitting} onClick={goBack}>Cancel</Button>
              <Button loading={reportProblemSubmitting} disabled={!reportProblemText.trim()} onClick={tap(submitReportProblem)}>Send</Button>
            </>}
          >
            <div className="mt-4">
              <textarea className="ui-field" aria-label="Describe the problem" placeholder="What happened?" rows={5} maxLength={4000} value={reportProblemText} disabled={reportProblemSubmitting} onChange={(e) => setReportProblemText(e.target.value)} />
              {reportProblemText.length > 3500 && <p className="ui-field-count">{reportProblemText.length}/4000</p>}
            </div>
          </Dialog>
        )}

        {showSignOutConfirm && (
          <Dialog
            title="Sign out?"
            message="Your progress is saved. You can sign back in at any time."
            icon="solar:logout-3-bold"
            tone="danger"
            onClose={goBack}
            actions={<>
              <Button variant="secondary" onClick={goBack}>Cancel</Button>
              <Button variant="danger" onClick={() => { setShowSignOutConfirm(false); handleSignOut(); }}>Sign out</Button>
            </>}
          />
        )}

        {showProfileSetup && (
          <Dialog
            title={userProfile?.avatar_url ? 'Edit profile' : 'Set up your profile'}
            message="Other learners see this in Community."
            dismissible={!!userProfile}
            onClose={goBack}
            actions={<>
              {userProfile && <Button variant="secondary" onClick={goBack}>Cancel</Button>}
              <Button disabled={!profileSetupName.trim()} onClick={tap(saveUserProfile)}>Save</Button>
            </>}
          >
            <div className="avatar-options" role="group" aria-label="Avatar">
              {AVATAR_OPTIONS.map((emoji) => (
                <button key={emoji} type="button" aria-label={`Avatar ${emoji}`} aria-pressed={(profileSetupAvatar || '😊') === emoji} onClick={tap(() => setProfileSetupAvatar(emoji))}>{emoji}</button>
              ))}
            </div>
            <input type="text" className="ui-field" aria-label="Display name" placeholder="Display name" value={profileSetupName} maxLength={20} onChange={(e) => setProfileSetupName(e.target.value)} />
          </Dialog>
        )}

        {showReportModal && (
          <Dialog
            title="Report this content"
            message="Tell us why it isn't appropriate."
            icon="solar:flag-linear"
            tone="danger"
            onClose={goBack}
            actions={<>
              <Button variant="secondary" onClick={goBack}>Cancel</Button>
              <Button variant="danger" disabled={!reportReason.trim()} onClick={tap(submitReport)}>Report</Button>
            </>}
          >
            <textarea className="ui-field mt-4" aria-label="Reason" rows={3} placeholder="What is the issue?" value={reportReason} onChange={(e) => setReportReason(e.target.value)} />
          </Dialog>
        )}

        {confirmModal && (
          <Dialog
            title={confirmModal.title}
            message={confirmModal.message}
            icon={confirmModal.variant === 'warning' ? 'solar:danger-triangle-bold' : 'solar:trash-bin-trash-bold'}
            tone={confirmModal.variant === 'warning' ? 'primary' : 'danger'}
            onClose={goBack}
            actions={<>
              <Button variant="secondary" onClick={goBack}>{confirmModal.cancelLabel || 'Cancel'}</Button>
              <Button variant="danger" onClick={tap(() => { setConfirmModal(null); confirmModal.onConfirm(); })}>{confirmModal.confirmLabel || 'Delete'}</Button>
            </>}
          />
        )}

        {limitModal && (
          <Dialog
            title={limitModal.title || 'Daily limit reached'}
            message={limitModal.message}
            icon="solar:clock-circle-bold"
            onClose={goBack}
            actions={<Button onClick={goBack}>Got it</Button>}
          />
        )}

        {showExitSheet && (
          <Dialog
            title="Leave the app?"
            message="Your saved progress will be here when you come back."
            icon="solar:logout-3-bold"
            onClose={goBack}
            actions={<>
              <Button variant="secondary" onClick={goBack}>Stay</Button>
              <Button variant="danger" onClick={tap(() => { setShowExitSheet(false); CapacitorApp.exitApp(); })}>Exit</Button>
            </>}
          />
        )}

        {infoToast && (
          <div className="ui-toast" role="status"><Icon icon={infoToast.icon} aria-hidden="true" />{infoToast.message}</div>
        )}
      </>
    );
  }

  // ---------- CURRENT SCREEN ----------

  function renderScreen() {
    if (forceUpdate) {
      return (
        <Screen center footer={<Button block onClick={() => window.open(forceUpdate.update_url || ANDROID_DOWNLOAD_URL, '_system')}>Update now</Button>}>
          <StatusMessage title="Time to update" message="A new version of the app is ready. Update to keep learning.">
            <img src="/clemency-icon.png" alt="" width="140" height="140" className="object-contain mt-4 brightness-150" />
          </StatusMessage>
        </Screen>
      );
    }

    if (showSplash) return <SplashScreen />;

    if (isPasswordRecovery || !user) {
      const mode = isPasswordRecovery ? 'recovery' : authForgotMode ? 'forgot' : authMode;
      return (
        <AuthScreen key={mode} mode={mode}
          email={authEmail} setEmail={setAuthEmail}
          password={isPasswordRecovery ? newPassword : authPassword}
          setPassword={isPasswordRecovery ? setNewPassword : setAuthPassword}
          confirmPassword={newPasswordConfirm} setConfirmPassword={setNewPasswordConfirm}
          showPassword={showPassword} setShowPassword={setShowPassword}
          error={authError}
          success={isPasswordRecovery && recoverySuccess ? 'Password updated. Returning to your lessons…' : resetSent ? 'Reset link sent! Check your email.' : ''}
          onSubmit={isPasswordRecovery ? handleSetNewPassword : authForgotMode ? handleForgotPassword : authMode === 'signin' ? handleSignIn : handleSignUp}
          onModeChange={nextMode => {
            triggerHaptic();
            setAuthForgotMode(nextMode === 'forgot');
            if (nextMode !== 'forgot') setAuthMode(nextMode);
            setAuthError('');
            setResetSent(false);
            setShowPassword(false);
          }}
        />
      );
    }

    if (activeLesson?.lesson_format === 'prebook') {
      return (
        <PreBookLesson
          items={prebookItems}
          loading={loadingPrebookItems || loadingQuestions}
          error={prebookLoadError}
          backRef={childBackRef}
          onComplete={() => { saveLessonProgress(3); backToLessons(); }}
          onExit={backToLessons}
          onRequestExit={() => confirmLeave({ title: 'Leave this lesson?', message: "Your progress in this lesson won't be saved.", onLeave: backToLessons })}
        />
      );
    }
    if (activeLesson) return quizActive ? renderQuiz() : renderLesson();
    if (activeSpeakingLesson) return renderSpeakingLesson();
    if (scenarioPhase) {
      return (
        <ScenarioChat
          scenarioData={scenarioData}
          user={user}
          markScenarioCompletedForToday={markScenarioCompletedForToday}
          onComplete={() => { triggerHeavyHaptic(); }}
          onExit={() => { setTransitionDirection("back"); setScenarioPhase(false); }}
          backRef={childBackRef}
          supabase={supabase}
          triggerHaptic={triggerHaptic}
          triggerHeavyHaptic={triggerHeavyHaptic}
        />
      );
    }
    if (practiceMode === "wotd") return renderWordOfTheDay();
    if (practiceMode === "picture-describe") return renderPictureOfTheDay();
    if (practiceMode === "speaking") return renderSpeakingModes();
    return renderDashboard();
  }

  return (
    <>
      {renderScreen()}
      {user && !forceUpdate && !showSplash && renderOverlays()}
    </>
  );
}

export default App;
