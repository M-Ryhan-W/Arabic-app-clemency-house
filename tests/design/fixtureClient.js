// Synthetic data for visual QA of the real app. No network, credentials, or writes.
export const SUPABASE_URL = "http://127.0.0.1:4174/fixture-disabled";
export const SUPABASE_ANON_KEY = "not-a-real-key";
const params = new URLSearchParams(window.location.search);
const screen = params.get("screen");
const role = params.get("role"); // teacher | admin
const failing = (params.get("fail") || "").split(","); // table or function names
let user =
  screen === "signin" || screen === "recovery"
    ? null
    : { id: "design-preview", email: "learner@example.test" };
let onAuth = () => {};
const today = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/London",
}).format(new Date());
const stages = [1, 2, 3].map((id) => ({
  id,
  order: id,
  name: ["First conversations", "Everyday connections", "Express yourself"][
    id - 1
  ],
  description: "Build your Arabic, one conversation at a time.",
}));
const lessons = stages.flatMap((stage) =>
  [1, 2, 3].map((n) => ({
    id: stage.id * 10 + n,
    stage_id: stage.id,
    order: n,
    title: ["A warm welcome", "Meeting someone new", "Making yourself at home"][
      n - 1
    ],
    lesson_format: "blocks",
    audio_url: "/Quiz pass123.mp3",
    cover_image_url: "/stage-cover-1.webp",
  })),
);
// 11: dialogue · 12: story paragraphs · 13: new words · 21: nothing but a quiz
lessons[2].lesson_format = "prebook";
const byLesson = (ids, rows) =>
  ids.flatMap((lesson_id) =>
    rows.map((row, index) => ({
      id: `${lesson_id}-${index}`,
      lesson_id,
      order: index,
      order_index: index,
      ...row,
    })),
  );
const speakers = [
  { id: "a", display_name_ar: "أحمد", bubble_side: "left" },
  { id: "b", display_name_ar: "سارة", bubble_side: "right" },
];
const lines = [
  ["أَهْلًا وَسَهْلًا، كَيْفَ حَالُكِ؟", "Welcome, how are you?"],
  ["بِخَيْرٍ، الحَمْدُ لِلَّهِ. وَأَنْتَ؟", "I'm well, praise be to God. And you?"],
  ["أَنَا بِخَيْرٍ. تَفَضَّلِي بِالجُلُوسِ.", "I'm well. Please, have a seat."],
  ["شُكْرًا جَزِيلًا عَلَى حُسْنِ الضِّيَافَةِ.", "Thank you very much for your hospitality."],
];
const hoursAgo = (hours) => new Date(Date.now() - hours * 3600e3).toISOString();
const dayAgo = (days) =>
  new Date(Date.parse(today) - days * 864e5).toISOString().slice(0, 10);
const quizPrompts = [
  { question_type: "mcq", prompt_text: "What does «أَهْلًا وَسَهْلًا» mean?" },
  { question_type: "mcq", prompt_text: "How do you ask a woman how she is?" },
  { question_type: "mcq", prompt_text: "Which reply means “I'm well”?" },
];
const prompts = byLesson(
  [11, 12, 21],
  params.has("longquiz") ? [...quizPrompts, ...quizPrompts] : quizPrompts,
);
const choices = [
  ["Welcome", "Goodbye", "Thank you very much indeed", "Please sit down"],
  ["كَيْفَ حَالُكِ؟", "أَيْنَ البَيْتُ؟", "مَا اسْمُكَ؟"],
  ["بِخَيْرٍ", "شُكْرًا", "تَفَضَّلْ"],
];
const students = [
  ["student-1", "Layla", "🌸", 14, 96, 8],
  ["student-2", "Omar with a rather long display name", "🦁", 6, 41, 3],
  ["student-3", "Hana", "🌙", 0, 0, 0],
];
const tables = {
  stages,
  lessons,
  profiles: [
    { id: "design-preview", display_name: "Design Preview", avatar_url: "🌿" },
    ...students.map(([id, display_name, avatar_url]) => ({ id, display_name, avatar_url })),
  ],
  user_roles: role ? [{ user_id: "design-preview", role }] : [],
  lesson_progress: [
    { user_id: "design-preview", lesson_id: 11, hearts_left: 4 },
    ...(params.has("unlock")
      ? [{ user_id: "design-preview", lesson_id: 12, hearts_left: 5 }]
      : []),
  ],
  user_daily_stats: [
    {
      user_id: "design-preview",
      date: today,
      daily_goal_minutes: 10,
      total_minutes_spent: 4,
    },
    ...[1, 2, 5, 6, 7, 12].map((days) => ({
      user_id: "design-preview",
      date: dayAgo(days),
      daily_goal_minutes: 10,
      total_minutes_spent: 11,
    })),
  ],
  lesson_blocks: [
    ...byLesson(
      [11],
      lines.map(([text_ar, text_en], index) => ({
        block_type: "dialogue",
        text_ar,
        text_en,
        start_time_seconds: index * 0.4,
        end_time_seconds: index * 0.4 + 0.4,
        speakers: speakers[index % 2],
      })),
    ),
    ...byLesson(
      [12],
      lines.slice(0, 3).map(([text_ar, text_en], index) => ({
        block_type: "paragraph",
        text_ar: `${text_ar} ${lines[3][0]}`,
        text_en: `${text_en} ${lines[3][1]}`,
        start_time_seconds: index * 0.4,
        end_time_seconds: index * 0.4 + 0.4,
      })),
    ),
    ...byLesson([21], [{ block_type: "dialogue", text_ar: lines[0][0], text_en: lines[0][1], start_time_seconds: 0, end_time_seconds: 1, speakers: speakers[0] }]),
  ],
  questions: prompts,
  question_options: prompts.flatMap((question) =>
    choices[question.order % 3].map((text, index) => ({
      id: `${question.id}-${index}`,
      question_id: question.id,
      text,
      is_correct: index === 0,
    })),
  ),
  lesson_vocab: byLesson(
    [11],
    [
      { arabic: "أَهْلًا", english: "Welcome", note: "Often repeated back as a reply." },
      { arabic: "الضِّيَافَة", english: "Hospitality" },
    ],
  ),
  lesson_explanations: byLesson(
    [11],
    [{ arabic_sentence: lines[3][0], english_sentence: lines[3][1] }],
  ),
  lesson_notes: byLesson(
    [11],
    [{ title: "Speaking to a man or a woman", content_en: "The ending changes with the person you are talking to.\nUse كَ for a man and كِ for a woman.", content_ar: "كَيْفَ حَالُكَ؟\nكَيْفَ حَالُكِ؟" }],
  ),
  lesson_speaking_exercises: byLesson([11], [{ prompt_ar: lines[0][0] }]),
  prebook_items: byLesson(
    [13],
    [
      { word_ar: "بَيْت", word_en: "House", word_transliteration: "bayt", sentence_1_ar: "هٰذَا بَيْتٌ كَبِيرٌ", sentence_1_en: "This is a big house" },
      { word_ar: "بَاب", word_en: "Door", word_transliteration: "bāb" },
      { word_ar: "مِفْتَاح", word_en: "Key", word_transliteration: "miftāḥ" },
    ],
  ),
  picture_describe_lessons: [
    {
      id: "picture-1",
      title: "A morning at the café",
      title_ar: "صَبَاحٌ فِي المَقْهَى",
      image_url: "/images/daily-question.webp",
      follow_up_question: "مَاذَا تَشْرَبُ فِي الصَّبَاحِ؟",
      follow_up_translation: "What do you drink in the morning?",
      follow_up_starters: ["أَشْرَبُ", "فِي الصَّبَاحِ", "عَادَةً"],
    },
  ],
  picture_describe_vocab: [
    { lesson_id: "picture-1", arabic_text: "مَقْهًى", english_text: "Café" },
    { lesson_id: "picture-1", arabic_text: "قَهْوَة", english_text: "Coffee", note: "Feminine noun" },
  ],
  word_of_the_day: [
    {
      id: "sample-word",
      arabic_text: "مَرْحَبًا",
      english_text: "Hello",
      transliteration: "Marhaban",
    },
  ],
  word_of_the_day_examples: [
    {
      id: "example",
      word_id: "sample-word",
      example_arabic: "مَرْحَبًا بِكَ",
      example_english: "Hello to you",
      order_index: 1,
    },
  ],
  community_posts: [
    { id: "post-1", user_id: "student-3", activity_type: "daily_question", prompt_text: "كَيْفَ حَالُكَ؟", answer_text: "أَنَا بِخَيْرٍ وَالحَمْدُ لِلَّهِ، شُكْرًا لَكَ", perfect_count: 2, created_at: hoursAgo(1) },
    { id: "post-2", user_id: "student-1", activity_type: "read_aloud", prompt_text: lines[3][0], audio_url: "/Quiz pass123.mp3", perfect_count: 0, created_at: hoursAgo(5) },
    { id: "post-4", user_id: "design-preview", activity_type: "daily_question", prompt_text: "مَا اسْمُكَ؟", answer_text: "اِسْمِي سَلْمَان", perfect_count: 1, created_at: hoursAgo(50) },
    { id: "post-3", user_id: "student-2", activity_type: "translate", prompt_text: "Please, have a seat.", answer_text: "تَفَضَّلْ بِالجُلُوسِ", perfect_count: 1, created_at: hoursAgo(30) },
  ],
  community_corrections: [
    { id: "correction-1", post_id: "post-3", user_id: "student-1", correction_text: "Lovely. For a woman, say تَفَضَّلِي.", is_ai: false, upvotes: 3, downvotes: 0, created_at: hoursAgo(20) },
    { id: "correction-2", post_id: "post-3", user_id: "design-preview", correction_text: "Great work!", is_ai: false, upvotes: 0, downvotes: 0, created_at: hoursAgo(10) },
  ],
};

function from(table) {
  let rows = [...(tables[table] || [])];
  let single = false;
  let write = false;
  const result = () => ({
    data: write || failing.includes(table) ? null : single ? rows[0] || null : rows,
    error: failing.includes(table) ? { message: "Preview: request failed" } : null,
    count: rows.length,
  });
  const chain = new Proxy(
    {},
    {
      get(_, method) {
        if (method === "then")
          return (resolve, reject) =>
            Promise.resolve(result()).then(resolve, reject);
        if (method === "catch")
          return (reject) => Promise.resolve(result()).catch(reject);
        return (...args) => {
          if (method === "single" || method === "maybeSingle") single = true;
          if (["insert", "update", "upsert", "delete"].includes(method))
            write = true;
          if (method === "eq")
            rows = rows.filter(
              (row) => !(args[0] in row) || row[args[0]] === args[1],
            );
          if (method === "in")
            rows = rows.filter(
              (row) => !(args[0] in row) || args[1].includes(row[args[0]]),
            );
          if (method === "range") rows = rows.slice(args[0], args[1] + 1);
          return chain;
        };
      },
    },
  );
  return chain;
}

export const supabase = {
  from,
  auth: {
    getUser: async () => ({ data: { user }, error: null }),
    getSession: async () => ({
      data: { session: user ? { user } : null },
      error: null,
    }),
    onAuthStateChange(callback) {
      onAuth = callback;
      const timer = setTimeout(
        () =>
          callback(
            screen === "recovery" ? "PASSWORD_RECOVERY" : "INITIAL_SESSION",
            user ? { user } : null,
          ),
        0,
      );
      return {
        data: { subscription: { unsubscribe: () => clearTimeout(timer) } },
      };
    },
    signInWithPassword: async () => ({
      error: { message: "Preview only: no sign-in request was sent." },
    }),
    signUp: async () => ({
      error: { message: "Preview only: no account was created." },
    }),
    resetPasswordForEmail: async () => ({ error: null }),
    updateUser: async () => ({ error: null }),
    signOut: async () => {
      user = null;
      onAuth("SIGNED_OUT", null);
      return { error: null };
    },
  },
  rpc: async (name) => ({
    data:
      name === "get_daily_exercises"
        ? {
            daily_question: {
              id: "question",
              question_ar: "كَيْفَ حَالُكَ؟",
              question_en: "How are you?",
            },
            read_aloud: lines.slice(0, 3).map(([arabic_text, english_text], id) => ({ id, arabic_text, english_text })),
            translate: lines.slice(1).map(([arabic_text, english_text], id) => ({ id, arabic_text, english_text })),
          }
        : [],
    error: null,
  }),
  functions: {
    invoke: async (name, options) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (failing.includes(name))
        return { data: null, error: { message: "Preview: request failed" } };
      const reply = functionReplies[name];
      return {
        data: (typeof reply === "function" ? await reply(options?.body || {}) : reply) ?? null,
        error: null,
      };
    },
  },
};

const picturePosts = (id) =>
  tables.community_posts.filter((post) => post.user_id === id);
let correctionAttempts = 0;
const pictureFeedback = {
  is_arabic: true,
  correct: true,
  transcript:
    "فِي الصُّورَةِ مَقْهًى جَمِيلٌ وَأَرَى رَجُلًا يَشْرَبُ قَهْوَة مَعَ صَدِيقِهِ فِي الصَّبَاحِ",
  rating: "good",
  steps: [
    { type: "segment", snippet: "مَقْهًى جَمِيلٌ", analysis: "Clear opening, and the adjective agrees with the noun.", tip: "Add a colour to paint a fuller picture.", teach: { label: "Useful phrase", arabic: "فِي الخَلْفِيَّةِ", english: "in the background" } },
    { type: "correction_challenge", instruction: "Add the article when you talk about one particular thing.", original: "يَشْرَبُ قَهْوَة", corrected: "يَشْرَبُ القَهْوَةَ" },
    { type: "improvement", suggestion: "Describe how the place feels.", example: "المَكَانُ هَادِئٌ وَمُرِيحٌ" },
  ],
};

// A second of a quiet tone, standing in for the AI voice
const tone = (() => {
  const rate = 8000;
  const view = new DataView(new ArrayBuffer(44 + rate));
  const write = (at, text) => [...text].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
  write(0, "RIFF"); view.setUint32(4, 36 + rate, true); write(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
  write(36, "data"); view.setUint32(40, rate, true);
  for (let i = 0; i < rate; i++) view.setUint8(44 + i, 128 + 24 * Math.sin((2 * Math.PI * 330 * i) / rate));
  return btoa(String.fromCharCode(...new Uint8Array(view.buffer)));
})();

window.voiceRequests = [];
const voiceReply = async (text) => {
  window.voiceRequests.push(text);
  await new Promise((resolve) => setTimeout(resolve, Number(params.get("voicedelay")) || 0));
  return { audioBase64: tone };
};

const functionReplies = {
  "teacher-dashboard": {
    overview: { student_count: 3, active_today: 1, total_book_lessons: 9 },
    generated_at: new Date().toISOString(),
    students: students.map(([user_id, display_name, avatar_url, streak, minutes, posts], index) => ({
      user_id,
      display_name,
      avatar_url,
      email: `${user_id}@example.test`,
      last_active_at: posts ? hoursAgo(index * 20 + 1) : null,
      joined_at: hoursAgo(2000),
      stats: {
        was_active_today: index === 0,
        minutes_today: index === 0 ? 12 : 0,
        minutes_last_7_days: minutes,
        total_minutes: minutes * 6,
        current_streak: streak,
        longest_streak: streak + 3,
        active_days_last_30: streak,
        book_lessons_completed: posts,
        book_progress_percent: posts * 10,
        posts_last_7_days: posts,
        total_posts: posts * 2,
        scenario_completed_today: index === 0,
        picture_completed_today: false,
      },
    })),
  },
  "teacher-posts": ({ student_id, studentId, user_id, userId }) => ({
    posts: picturePosts(student_id || studentId || user_id || userId || "student-1"),
  }),
  "speech-check": ({ exerciseType, mimeType }) => {
    if (!mimeType) return { ok: false, _error: "Preview: no recording format was sent" };
    if (exerciseType === "picture-describe" || !/check$/.test(exerciseType)) return pictureFeedback;
    // The first correction attempt fails, so that trying again can be checked.
    const pass = exerciseType === "speak-check" || correctionAttempts++ > 0;
    return { ok: true, pass, transcript: "يَشْرَبُ القَهْوَةَ", feedback: pass ? "Good, that was clear." : "Almost. Say the article in القهوة." };
  },
  "scenario-chat": ({ action, text }) =>
    action === "generate-tts" ? voiceReply(text) : ({
      "get-scenario": {
        id: "cafe",
        title: "At the café",
        titleAr: "في المقهى",
        emoji: "☕",
        setting: "You are visiting a café. Greet the barista and order a drink.",
      },
      start: { message: "أَهْلًا وَسَهْلًا! مَاذَا تُرِيدُ أَنْ تَشْرَبَ؟" },
      translate: { translation: "Welcome! What would you like to drink?" },
      help: { explanation: "The barista is asking what you want to drink.", suggestedResponse: "أُرِيدُ قَهْوَةً مِنْ فَضْلِكَ", suggestedResponseTranslation: "I would like a coffee, please" },
      "extract-phrases": { keyPhrases: [{ arabic: "مِنْ فَضْلِكَ", english: "Please" }, { arabic: "أُرِيدُ قَهْوَةً", english: "I would like a coffee" }] },
    })[action],
};
