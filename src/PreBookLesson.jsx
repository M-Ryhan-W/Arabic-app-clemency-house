import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Icon } from '@iconify/react';
import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { BackButton, Button, IconButton, Loading, PhraseCard, ProgressBar, Screen, ScreenHeader, StatusMessage } from './components/ui';
import './PreBookLesson.css';

/* ═══════════ HAPTICS ═══════════ */
const haptic = async () => {
  try { if (Capacitor.isNativePlatform()) await Haptics.impact({ style: ImpactStyle.Light }); } catch (e) { }
};
const hapticHeavy = async () => {
  try { if (Capacitor.isNativePlatform()) await Haptics.impact({ style: ImpactStyle.Heavy }); } catch (e) { }
};

/* ═══════════ SOUNDS ═══════════ */
let _ctx = null;
const getCtx = () => {
  if (!_ctx || _ctx.state === 'closed') _ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (_ctx.state === 'suspended') _ctx.resume();
  return _ctx;
};

const playCorrectSound = () => {
  try {
    const c = getCtx();
    const o1 = c.createOscillator(); const g1 = c.createGain();
    o1.connect(g1); g1.connect(c.destination);
    o1.frequency.value = 523; o1.type = 'sine';
    g1.gain.setValueAtTime(0.08, c.currentTime);
    g1.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.15);
    o1.start(c.currentTime); o1.stop(c.currentTime + 0.15);
    const o2 = c.createOscillator(); const g2 = c.createGain();
    o2.connect(g2); g2.connect(c.destination);
    o2.frequency.value = 659; o2.type = 'sine';
    g2.gain.setValueAtTime(0.08, c.currentTime + 0.08);
    g2.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.2);
    o2.start(c.currentTime + 0.08); o2.stop(c.currentTime + 0.2);
  } catch (e) { }
};

const playWrongSound = () => {
  try {
    const c = getCtx();
    const o = c.createOscillator(); const g = c.createGain();
    o.connect(g); g.connect(c.destination);
    o.frequency.setValueAtTime(250, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(150, c.currentTime + 0.1);
    o.type = 'sine';
    g.gain.setValueAtTime(0.07, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.12);
    o.start(); o.stop(c.currentTime + 0.12);
  } catch (e) { }
};

const playComboSound = () => {
  try {
    const c = getCtx();
    [523, 659, 784, 1047].forEach((freq, i) => {
      const o = c.createOscillator(); const g = c.createGain();
      o.connect(g); g.connect(c.destination);
      o.frequency.value = freq; o.type = 'sine';
      const t = c.currentTime + i * 0.07;
      g.gain.setValueAtTime(0.06, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
      o.start(t); o.stop(t + 0.15);
    });
  } catch (e) { }
};

const playLetterSound = () => {
  try {
    const c = getCtx();
    const o = c.createOscillator(); const g = c.createGain();
    o.connect(g); g.connect(c.destination);
    o.frequency.setValueAtTime(600, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(200, c.currentTime + 0.05);
    o.type = 'sine';
    g.gain.setValueAtTime(0.05, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.06);
    o.start(c.currentTime); o.stop(c.currentTime + 0.06);
  } catch (e) { }
};

/* ═══════════ ARABIC HELPERS ═══════════ */
const DIACRITICS_RE = /[\u0610-\u061A\u064B-\u065F\u0670]/;

function splitArabic(word) {
  const clusters = [];
  for (const char of word) {
    if (DIACRITICS_RE.test(char) && clusters.length > 0) {
      clusters[clusters.length - 1] += char;
    } else if (char !== ' ') {
      clusters.push(char);
    }
  }
  return clusters;
}

function baseLen(word) {
  return word.replace(/[\u0610-\u061A\u064B-\u065F\u0670\u0640 ]/g, '').length;
}

function shuffle(arr) {
  const s = [...arr];
  for (let i = s.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [s[i], s[j]] = [s[j], s[i]];
  }
  if (arr.length >= 3 && s.every((v, i) => v === arr[i])) return shuffle(arr);
  return s;
}

/* ═══════════ STEP GENERATOR ═══════════ */
function makeOptions(word, allWords, field, count = 3) {
  const correct = { text: word[field], isCorrect: true };
  const available = allWords.filter(w => w[field] !== word[field]);
  const distractors = shuffle(available)
    .slice(0, Math.min(count, available.length))
    .map(w => ({ text: w[field], isCorrect: false }));
  return shuffle([correct, ...distractors]);
}

function generateSteps(words) {
  const steps = [];

  words.forEach((word, i) => {
    // 1. Flashcard
    steps.push({ type: 'flashcard', word });

    // 2. Sentence 1
    if (word.sentence_1_ar) {
      steps.push({ type: 'sentence', word, sentenceAr: word.sentence_1_ar, sentenceEn: word.sentence_1_en });
    }

    // 3. Build word (or match if too short / multi-word)
    const isMulti = word.word_ar.includes(' ');
    if (!isMulti && baseLen(word.word_ar) >= 2) {
      const letters = splitArabic(word.word_ar);
      steps.push({
        type: 'build', word, letters,
        shuffled: shuffle(letters.map((ch, idx) => ({ ch, idx })))
      });
    } else {
      steps.push({ type: 'match', word, options: makeOptions(word, words, 'word_en') });
    }

    // 4. Sentence 2
    if (word.sentence_2_ar) {
      steps.push({ type: 'sentence', word, sentenceAr: word.sentence_2_ar, sentenceEn: word.sentence_2_en });
    }

    // 5. Review previous word (match)
    if (i >= 1) {
      steps.push({ type: 'match', word: words[i - 1], options: makeOptions(words[i - 1], words, 'word_en') });
    }

    // 6. Review 2 words back (recall)
    if (i >= 2 && i % 2 === 0) {
      steps.push({ type: 'recall', word: words[i - 2], options: makeOptions(words[i - 2], words, 'word_ar') });
    }
  });

  // Final review round - all words shuffled
  const shuffledWords = shuffle([...words]);
  shuffledWords.forEach((word, i) => {
    if (i % 2 === 0) {
      steps.push({ type: 'recall', word, options: makeOptions(word, words, 'word_ar') });
    } else {
      steps.push({ type: 'match', word, options: makeOptions(word, words, 'word_en') });
    }
  });

  return steps;
}

/* ═══════════ COMPONENT ═══════════ */
export default function PreBookLesson({ items, loading = false, error = '', onComplete, onExit, onRequestExit, backRef }) {
  const steps = useMemo(() => items && items.length > 0 ? generateSteps(items) : [], [items]);

  const [stepIdx, setStepIdx] = useState(0);
  const [xp, setXp] = useState(0);
  const [streak, setStreak] = useState(0);
  const [maxStreak, setMaxStreak] = useState(0);
  const [totalCorrect, setTotalCorrect] = useState(0);
  const [totalExercises, setTotalExercises] = useState(0);
  const [completed, setCompleted] = useState(false);
  const [xpPopup, setXpPopup] = useState(null);

  // Per-step state
  const [revealed, setRevealed] = useState(false);
  const [selectedOpt, setSelectedOpt] = useState(null);
  const [answered, setAnswered] = useState(false);
  const [placed, setPlaced] = useState([]);
  const [usedSet, setUsedSet] = useState(new Set());
  const [shakeIdx, setShakeIdx] = useState(-1);
  const [buildDone, setBuildDone] = useState(false);
  const advanceTimer = useRef(null);
  const xpTimer = useRef(null);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const speakArabic = useCallback(async (text) => {
    if (!text || isSpeaking) return;
    setIsSpeaking(true);
    const lang = 'ar-SA';
    const rate = 0.85;

    if (Capacitor.isNativePlatform()) {
      try {
        try { await TextToSpeech.stop(); } catch (_) {}
        await TextToSpeech.speak({ text, lang, rate, volume: 1.0 });
        setIsSpeaking(false);
        return;
      } catch (e) {
        try {
          await TextToSpeech.speak({ text, lang: 'ar', rate, volume: 1.0 });
          setIsSpeaking(false);
          return;
        } catch (_) {}
      }
    }

    if (window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
        await new Promise(r => setTimeout(r, 50));
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = lang;
        utter.rate = rate;
        utter.volume = 1.0;
        const voices = window.speechSynthesis.getVoices() || [];
        const match = voices.find(v => v.lang === lang) || voices.find(v => v.lang.startsWith('ar'));
        if (match) utter.voice = match;
        utter.onend = () => setIsSpeaking(false);
        utter.onerror = () => setIsSpeaking(false);
        window.speechSynthesis.speak(utter);
      } catch (e) { setIsSpeaking(false); }
    } else {
      setIsSpeaking(false);
    }
  }, [isSpeaking]);

  const step = steps[stepIdx];
  const progress = steps.length > 0 ? (stepIdx / steps.length) * 100 : 0;

  // Reset per-step state on step change
  useEffect(() => {
    setRevealed(false);
    setSelectedOpt(null);
    setAnswered(false);
    setPlaced([]);
    setUsedSet(new Set());
    setShakeIdx(-1);
    setBuildDone(false);
    setIsSpeaking(false);
    try {
      if (Capacitor.isNativePlatform()) TextToSpeech.stop();
      else window.speechSynthesis?.cancel();
    } catch (_) {}
  }, [stepIdx]);

  function addXp(base) {
    const mult = streak >= 5 ? 3 : streak >= 3 ? 2 : 1;
    const earned = base * mult;
    setXp(x => x + earned);
    setXpPopup({ amount: earned, mult, key: Date.now() });
    if (mult > 1) playComboSound();
    clearTimeout(xpTimer.current);
    xpTimer.current = setTimeout(() => setXpPopup(null), 1200);
  }

  function handleCorrect() {
    const newStreak = streak + 1;
    setStreak(newStreak);
    setMaxStreak(m => Math.max(m, newStreak));
    setTotalCorrect(c => c + 1);
    setTotalExercises(e => e + 1);
    addXp(10);
    playCorrectSound();
    haptic();
  }

  function handleWrong() {
    setStreak(0);
    setTotalExercises(e => e + 1);
    playWrongSound();
    hapticHeavy();
  }

  function advance() {
    if (stepIdx < steps.length - 1) {
      setStepIdx(s => s + 1);
    } else {
      setCompleted(true);
      playComboSound();
    }
  }

  function autoAdvance(ms = 1200) {
    clearTimeout(advanceTimer.current);
    advanceTimer.current = setTimeout(advance, ms);
  }

  // ── MCQ handler ──
  function handleOption(opt) {
    if (answered) return;
    setSelectedOpt(opt);
    setAnswered(true);
    haptic();
    if (opt.isCorrect) {
      handleCorrect();
      autoAdvance(1000);
    } else {
      handleWrong();
      autoAdvance(2000);
    }
  }

  // ── Build handler ──
  function handleLetterTap(shuffIdx) {
    if (usedSet.has(shuffIdx) || buildDone) return;
    const expectedChar = step.letters[placed.length];
    const tappedChar = step.shuffled[shuffIdx].ch;
    haptic();

    if (tappedChar === expectedChar) {
      const newPlaced = [...placed, tappedChar];
      const newUsed = new Set([...usedSet, shuffIdx]);
      setPlaced(newPlaced);
      setUsedSet(newUsed);
      playLetterSound();

      if (newPlaced.length === step.letters.length) {
        setBuildDone(true);
        handleCorrect();
        autoAdvance(1200);
      }
    } else {
      setShakeIdx(shuffIdx);
      playWrongSound();
      setTimeout(() => setShakeIdx(-1), 400);
    }
  }

  // The header button, Android back and browser back all do the same thing.
  const unavailable = loading || !!error || !items || items.length === 0;
  const accuracy = totalExercises > 0 ? totalCorrect / totalExercises : 1;
  const finish = () => onComplete({ xp, maxStreak, accuracy });
  const goBack = () => {
    if (unavailable) onExit();
    else if (completed) finish();
    else onRequestExit();
  };
  const handleBack = () => { haptic(); goBack(); };
  useEffect(() => {
    backRef.current = goBack;
  });
  useEffect(() => () => {
    backRef.current = null;
    clearTimeout(advanceTimer.current);
    clearTimeout(xpTimer.current);
    try {
      if (Capacitor.isNativePlatform()) TextToSpeech.stop();
      else window.speechSynthesis?.cancel();
    } catch { /* nothing playing */ }
  }, [backRef]);

  // ── Loading state ──
  if (unavailable) {
    return (
      <Screen center header={<ScreenHeader title="New words" onBack={handleBack} />} footer={loading ? null : <Button block onClick={handleBack}>Back to lessons</Button>}>
        {loading
          ? <Loading label="Loading your lesson…" />
          : <StatusMessage icon="solar:danger-triangle-bold" title="This lesson didn't load" message={error || 'Check your connection and try again.'} />}
      </Screen>
    );
  }

  // ── Completion screen ──
  if (completed) {
    const stars = accuracy >= 0.9 ? 3 : accuracy >= 0.7 ? 2 : 1;
    return (
      <Screen center footer={<Button block onClick={handleBack}>Continue</Button>}>
        <StatusMessage celebrate arabic="أحسنت!" title="Lesson complete">
          <div className="prebook-stars-row" role="img" aria-label={`${stars} out of 3 stars`}>
            {[1, 2, 3].map(i => (
              <motion.div
                key={i}
                initial={{ scale: 0, rotate: -30 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ delay: 0.3 + i * 0.15, type: 'spring', stiffness: 300 }}
              >
                <Icon icon={i <= stars ? "solar:star-bold" : "solar:star-linear"} className={`prebook-star ${i <= stars ? 'earned' : 'empty'}`} />
              </motion.div>
            ))}
          </div>
          <div className="ui-stat-row">
            <div><strong>{xp}</strong><small>XP earned</small></div>
            <div><strong>{maxStreak}</strong><small>Best streak</small></div>
            <div><strong>{Math.round(accuracy * 100)}%</strong><small>Accuracy</small></div>
          </div>
        </StatusMessage>
      </Screen>
    );
  }

  if (!step) return null;

  const renderOptions = (rtl) => (
    <div className="quiz-choices">
      {step.options.map((opt, i) => {
        const state = !answered ? '' : opt.isCorrect ? 'is-correct' : selectedOpt === opt ? 'is-wrong' : '';
        return (
          <motion.button
            key={i}
            type="button"
            className={`quiz-choice ${state}`}
            onClick={() => handleOption(opt)}
            disabled={answered}
            animate={state === 'is-wrong' ? { x: [0, -6, 6, -6, 6, 0] } : {}}
            transition={{ duration: 0.3 }}
          >
            <span className="ui-icon-tile is-primary is-sm" aria-hidden="true">{String.fromCharCode(65 + i)}</span>
            <span dir={rtl ? 'rtl' : undefined} lang={rtl ? 'ar' : undefined} className={rtl ? 'is-arabic' : undefined}>{opt.text}</span>
          </motion.button>
        );
      })}
    </div>
  );

  // ── Main UI ──
  const canContinue = step.type === 'sentence' || (step.type === 'flashcard' && revealed);
  const listenText = step.type === 'sentence' ? step.sentenceAr : step.word.word_ar;
  return (
    <div className="ui-screen">
      <header className="ui-screen-header prebook-header">
        <BackButton close onClick={handleBack} />
        <ProgressBar value={progress} label="Lesson progress" />
        <div className="prebook-header-stats">
          <span className="prebook-xp-badge" aria-label={`${xp} XP`}><Icon icon="solar:star-bold" />{xp}</span>
          {streak >= 2 && <span className="prebook-streak-badge" aria-label={`${streak} in a row`}><Icon icon="solar:fire-bold" />{streak}</span>}
        </div>
      </header>

      <AnimatePresence>
        {xpPopup && (
          <motion.div
            key={xpPopup.key}
            className={`prebook-xp-float ${xpPopup.mult > 1 ? 'combo' : ''}`}
            initial={{ opacity: 0, y: 0, scale: 0.5 }}
            animate={{ opacity: 1, y: -30, scale: 1 }}
            exit={{ opacity: 0, y: -60 }}
            transition={{ duration: 0.8 }}
          >
            +{xpPopup.amount} XP{xpPopup.mult > 1 && ` (×${xpPopup.mult})`}
          </motion.div>
        )}
      </AnimatePresence>

      <main className="ui-screen-main is-centered">
        <AnimatePresence mode="wait">
          <motion.div
            key={stepIdx}
            className="ui-screen-content"
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -24 }}
            transition={{ duration: 0.18 }}
          >
            {step.type === 'flashcard' && (
              <>
                <p className="ui-eyebrow text-center">New word</p>
                <PhraseCard arabic={step.word.word_ar} transliteration={step.word.word_transliteration} english={revealed ? step.word.word_en : null} />
              </>
            )}

            {step.type === 'sentence' && (
              <>
                <p className="ui-eyebrow text-center">In a sentence</p>
                <PhraseCard size="md" arabic={step.sentenceAr} english={step.sentenceEn} />
                <p className="ui-lead text-center"><span dir="rtl" lang="ar" className="ui-arabic text-xl text-primary">{step.word.word_ar}</span> means {step.word.word_en}</p>
              </>
            )}

            {step.type === 'build' && (
              <>
                <p className="ui-eyebrow text-center">Spell the word</p>
                <h2 className="quiz-question">{step.word.word_en}</h2>
                <div className="prebook-build-slots" dir="rtl">
                  {step.letters.map((_, i) => (
                    <div key={i} className={`prebook-slot ${i < placed.length ? 'filled' : 'empty'}`}><span>{placed[i] || ''}</span></div>
                  ))}
                </div>
                <div className="prebook-letter-pool" dir="rtl">
                  {step.shuffled.map((item, i) => (
                    <motion.button
                      key={i}
                      type="button"
                      className={`prebook-letter-btn ${usedSet.has(i) ? 'used' : ''}`}
                      onClick={() => handleLetterTap(i)}
                      disabled={usedSet.has(i)}
                      animate={shakeIdx === i ? { x: [0, -8, 8, -8, 8, 0] } : {}}
                      transition={shakeIdx === i ? { duration: 0.3 } : {}}
                    >
                      {item.ch}
                    </motion.button>
                  ))}
                </div>
                {buildDone && <p className="quiz-feedback" role="status"><Icon icon="solar:check-circle-bold" />Correct</p>}
              </>
            )}

            {step.type === 'match' && (
              <>
                <p className="ui-eyebrow text-center">What does this mean?</p>
                <PhraseCard arabic={step.word.word_ar} />
                {renderOptions(false)}
              </>
            )}

            {step.type === 'recall' && (
              <>
                <p className="ui-eyebrow text-center">How do you say this?</p>
                <h2 className="quiz-question">{step.word.word_en}</h2>
                {renderOptions(true)}
              </>
            )}
          </motion.div>
        </AnimatePresence>
      </main>

      {(canContinue || step.type === 'flashcard') && (
        <footer className="ui-action-bar">
          <IconButton icon="solar:volume-loud-bold" label="Listen" tone="primary" className="is-large" onClick={() => { haptic(); speakArabic(listenText); }} />
          {canContinue
            ? <Button className="flex-1" onClick={() => { haptic(); advance(); }}>Continue</Button>
            : <Button className="flex-1" onClick={() => { haptic(); setRevealed(true); }}>Show meaning</Button>}
        </footer>
      )}
    </div>
  );
}
