import React, { useState, useRef, useEffect } from "react";
import { Icon } from "@iconify/react";
import { useReducedMotion } from "motion/react";
import { Leapfrog } from 'ldrs/react';
import 'ldrs/react/Leapfrog.css';
import { Capacitor } from '@capacitor/core';
import { VoiceRecorder } from '@independo/capacitor-voice-recorder';
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './supabaseClient';
import { Button, Dialog, IconButton, IconTile, Loading, MicButton, Screen, ScreenHeader, SectionTitle, StatusMessage } from './components/ui';

const LEVELS = [
  { key: "easy", icon: "solar:leaf-bold", tone: "success", labelAr: "مبتدئ", label: "Starter", desc: "Slow, simple, everyday phrases" },
  { key: "intermediate", icon: "solar:flame-bold", tone: "primary", labelAr: "متوسط", label: "Progressing", desc: "More natural, slightly longer replies" },
  { key: "advanced", icon: "solar:bolt-bold", tone: "secondary", labelAr: "متقدم", label: "Advanced", desc: "Full-speed Arabic with rich vocabulary" },
];

const MAX_AUDIO_BASE64_LENGTH = 5 * 1024 * 1024;
const SCENARIO_VOICE_POOL = [
  "ar-XA-Chirp3-HD-Puck", "ar-XA-Chirp3-HD-Aoede",
  "ar-XA-Chirp3-HD-Charon", "ar-XA-Chirp3-HD-Kore",
  "ar-XA-Chirp3-HD-Fenrir", "ar-XA-Chirp3-HD-Leda",
];

const getScenarioTtsCacheKey = (text, voice) => `${voice || "default"}::${text || ""}`;

const buildFallbackKeyPhrases = (messages, limit = 4) => {
  const seen = new Set();
  const phrases = [];
  const aiTexts = (messages || [])
    .filter(m => m?.role === "ai" && m?.text)
    .map(m => String(m.text));

  for (const text of aiTexts) {
    const candidates = text
      .split(/[.؟?!،؛\n]+/u)
      .map(s => s.trim())
      .filter(s => /[\u0600-\u06FF]/.test(s) && s.length >= 4);

    for (const candidate of candidates) {
      const normalized = candidate.replace(/\s+/g, " ");
      const dedupeKey = normalized.replace(/[\u064B-\u065F\u0670]/g, "");
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      phrases.push({ arabic: normalized, english: "Phrase from your conversation" });
      if (phrases.length >= limit) return phrases;
    }
  }

  return phrases;
};

// ===== Scenario Sound Effects =====
let _scenarioAudioCtx = null;
const getScenarioAudioCtx = () => {
  if (!_scenarioAudioCtx || _scenarioAudioCtx.state === 'closed') {
    _scenarioAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (_scenarioAudioCtx.state === 'suspended') _scenarioAudioCtx.resume();
  return _scenarioAudioCtx;
};

// Soft "message received" chime — gentle rising tone
const playReceiveSound = () => {
  try {
    const ctx = getScenarioAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(440, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.08);
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.04, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.12);
  } catch (e) { }
};

// "Message sent" pop — quick soft thud
const playSendSound = () => {
  try {
    const ctx = getScenarioAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(520, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(280, ctx.currentTime + 0.05);
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.06);
    osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.06);
  } catch (e) { }
};

// Recording start beep
const playRecordStartSound = () => {
  try {
    const ctx = getScenarioAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.1);
    osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.1);
  } catch (e) { }
};

// Recording stop beep — lower
const playRecordStopSound = () => {
  try {
    const ctx = getScenarioAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(440, ctx.currentTime);
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
    osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.08);
  } catch (e) { }
};

// Force audio routing back to media channel after getUserMedia releases
// Android WebView switches to phone/communication channel during recording
// Play a short silent audio clip at low volume to reclaim the media audio route
const resetAudioRouteToMedia = () => {
  try {
    const silence = new Audio("data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA/+M4wAAAAAAAAAAAAEluZm8AAAAPAAAAAwAAAbAAqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV////////////////////////////////////////////AAAAAExhdmM1OC4xMwAAAAAAAAAAAAAAACQAAAAAAAAAAAGwjp+ungAAAAAAAAAAAAAAAAAAAAD/4zgAAAAAAAAAAABJbmZvAAAADwAAAAMAAAGwAKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1f///////////////////////////////////////////wAAAABMYXZjNTguMTMAAAAAAAAAAAAAAACkAAAAAAAAAAAAAbCOn6+eAAAAAAAAAAAAAAAAAAAA");
    silence.volume = 0.01;
    silence.play().then(() => {
      setTimeout(() => { silence.pause(); silence.remove(); }, 500);
    }).catch(() => {});
    // Play a second one after a short delay to ensure the route switches
    setTimeout(() => {
      try {
        const silence2 = new Audio("data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA/+M4wAAAAAAAAAAAAEluZm8AAAAPAAAAAwAAAbAAqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV////////////////////////////////////////////AAAAAExhdmM1OC4xMwAAAAAAAAAAAAAAACQAAAAAAAAAAAGwjp+ungAAAAAAAAAAAAAAAAAAAAD/4zgAAAAAAAAAAABJbmZvAAAADwAAAAMAAAGwAKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1dXV1f///////////////////////////////////////////wAAAABMYXZjNTguMTMAAAAAAAAAAAAAAACkAAAAAAAAAAAAAbCOn6+eAAAAAAAAAAAAAAAAAAAA");
        silence2.volume = 0.01;
        silence2.play().then(() => {
          setTimeout(() => { silence2.pause(); silence2.remove(); }, 500);
        }).catch(() => {});
      } catch (e) {}
    }, 200);
  } catch (e) { }
};

const scenarioContext = {
  cafe: "You are visiting an Arabic café. Order your favorite drink and a snack from the waiter.",
  restaurant: "You are dining at an Arabic restaurant. Browse the menu and order food from the waiter.",
  groceries: "You are at a local grocery store. Pick up fruits, vegetables, and household items from the shopkeeper.",
  hotel: "You are checking into a hotel. Talk to the receptionist about your reservation and get your room key.",
  airport: "You are at the airport check-in counter. Present your passport and check in for your flight.",
  directions: "You are lost in a new city. Ask a local on the street for directions to the mosque, library, or market.",
  market: "You are exploring a traditional market. Negotiate the price of spices and goods with the vendor.",
  clothes: "You are at a clothing store. Ask the assistant to help you find the right sizes and colors.",
  bookstore: "You are visiting a bookstore. Ask the clerk to help you find an Arabic book suited to your level.",
  meeting: "You are at a social gathering. Introduce yourself to a friendly new person and have a casual chat.",
  invitation: "You are talking to a friend. Invite them to a dinner or a party, and discuss the details.",
  family: "You are at a family gathering. Chat with your relative about life, work, and family news.",
  pharmacy: "You are feeling unwell. Explain your symptoms to the pharmacist and ask for recommendations.",
  taxi: "You are taking a taxi. Tell the driver where you want to go, and ask about the route and fare.",
  bank: "You are at the bank. Speak to the teller to open an account or exchange money.",
  school: "It's your first day at school. Meet your teacher, introduce yourself, and talk about your favorite subjects.",
  gym: "You are at a fitness club. Talk to the gym trainer about signing up and your fitness goals.",
  doctor: "You have a doctor's appointment. Explain your symptoms to the doctor to get advice and treatment.",
  library: "You are at the public library. Ask the librarian about borrowing books or finding a quiet study spot.",
  bakery: "You are at a local bakery. Buy fresh bread, pastries, and sweets from the baker.",
  phone: "You are at a phone store. Talk to the employee about buying a new phone or repairing your broken one.",
  park: "You are relaxing on a bench at the park. Have a friendly chat with someone sitting next to you.",
  post_office: "You are at the post office. Speak to the clerk to send a package or buy stamps.",
  barber: "You are at the barber shop. Explain to the barber how you want your hair cut.",
  neighbor: "You just moved in. Meet your new neighbor, introduce yourself, and chat about the area.",
  travel_agent: "You are at a travel agency. Talk to the agent about planning a trip and suggest activities.",
  mechanic: "Your car has a problem. Explain the issue to the mechanic and ask what needs to be fixed.",
  birthday: "You're at a friend's birthday party. Chat with other guests and celebrate.",
  rent: "You are looking to rent an apartment. Talk to the landlord, ask for a tour, and discuss the price.",
  wedding: "You are a guest at a wedding. Celebrate and chat with the other guests about the ceremony.",
};

const scenarioVocab = {
  "cafe": [{ ar: "قهوة", en: "Coffee" }, { ar: "شاي", en: "Tea" }, { ar: "حليب", en: "Milk" }, { ar: "حساب", en: "Bill" }, { ar: "سكر", en: "Sugar" }, { ar: "كعكة", en: "Cake" }, { ar: "فنجان", en: "Cup" }, { ar: "بارد", en: "Cold" }, { ar: "ساخن", en: "Hot" }],
  "restaurant": [{ ar: "طاولة", en: "Table" }, { ar: "قائمة", en: "Menu" }, { ar: "لذيذ", en: "Delicious" }, { ar: "دجاج", en: "Chicken" }, { ar: "ماء", en: "Water" }, { ar: "لحم", en: "Meat" }, { ar: "أرز", en: "Rice" }, { ar: "سلطة", en: "Salad" }, { ar: "حلوى", en: "Dessert" }],
  "groceries": [{ ar: "فواكه", en: "Fruits" }, { ar: "خضار", en: "Vegetables" }, { ar: "كم السعر", en: "How much?" }, { ar: "خبز", en: "Bread" }, { ar: "طماطم", en: "Tomato" }, { ar: "بيض", en: "Eggs" }, { ar: "حليب", en: "Milk" }, { ar: "كيس", en: "Bag" }, { ar: "طازج", en: "Fresh" }],
  "hotel": [{ ar: "غرفة", en: "Room" }, { ar: "حجز", en: "Reservation" }, { ar: "ليلة", en: "Night" }, { ar: "مفتاح", en: "Key" }, { ar: "جواز سفر", en: "Passport" }, { ar: "سرير", en: "Bed" }, { ar: "إفطار", en: "Breakfast" }, { ar: "طابق", en: "Floor" }, { ar: "مصعد", en: "Elevator" }],
  "airport": [{ ar: "جواز سفر", en: "Passport" }, { ar: "تذكرة", en: "Ticket" }, { ar: "حقيبة", en: "Bag" }, { ar: "رحلة", en: "Flight" }, { ar: "طائرة", en: "Airplane" }, { ar: "بوابة", en: "Gate" }, { ar: "مغادرة", en: "Departure" }, { ar: "وصول", en: "Arrival" }, { ar: "مقعد", en: "Seat" }],
  "directions": [{ ar: "أين", en: "Where" }, { ar: "يمين", en: "Right" }, { ar: "يسار", en: "Left" }, { ar: "طريق", en: "Road" }, { ar: "مسجد", en: "Mosque" }, { ar: "قريب", en: "Near" }, { ar: "بعيد", en: "Far" }, { ar: "شارع", en: "Street" }, { ar: "أمام", en: "In front" }],
  "market": [{ ar: "سعر", en: "Price" }, { ar: "غالي", en: "Expensive" }, { ar: "رخيص", en: "Cheap" }, { ar: "أريد", en: "I want" }, { ar: "ممكن", en: "Is it possible" }, { ar: "تفضل", en: "Here you go" }, { ar: "كيلو", en: "Kilo" }, { ar: "بهارات", en: "Spices" }, { ar: "خصم", en: "Discount" }],
  "clothes": [{ ar: "قميص", en: "Shirt" }, { ar: "سروال", en: "Pants" }, { ar: "مقاس", en: "Size" }, { ar: "لون", en: "Color" }, { ar: "حذاء", en: "Shoes" }, { ar: "أكبر", en: "Larger" }, { ar: "أصغر", en: "Smaller" }, { ar: "فستان", en: "Dress" }, { ar: "جاكيت", en: "Jacket" }],
  "bookstore": [{ ar: "كتاب", en: "Book" }, { ar: "قصة", en: "Story" }, { ar: "قراءة", en: "Reading" }, { ar: "قاموس", en: "Dictionary" }, { ar: "عربي", en: "Arabic" }, { ar: "لغة", en: "Language" }, { ar: "صفحة", en: "Page" }, { ar: "مؤلف", en: "Author" }, { ar: "رف", en: "Shelf" }],
  "meeting": [{ ar: "اسمي", en: "My name" }, { ar: "تشرفنا", en: "Nice to meet you" }, { ar: "طالب", en: "Student" }, { ar: "من أين", en: "From where" }, { ar: "عمل", en: "Work" }, { ar: "جامعة", en: "University" }, { ar: "بلد", en: "Country" }, { ar: "هواية", en: "Hobby" }, { ar: "سعيد", en: "Happy" }],
  "invitation": [{ ar: "دعوة", en: "Invitation" }, { ar: "متى", en: "When" }, { ar: "وقت", en: "Time" }, { ar: "موعد", en: "Appointment" }, { ar: "غداً", en: "Tomorrow" }, { ar: "عشاء", en: "Dinner" }, { ar: "مكان", en: "Place" }, { ar: "ضيوف", en: "Guests" }, { ar: "طعام", en: "Food" }],
  "family": [{ ar: "عائلة", en: "Family" }, { ar: "أخ", en: "Brother" }, { ar: "أخت", en: "Sister" }, { ar: "كيف حال", en: "How is..." }, { ar: "أب", en: "Father" }, { ar: "أم", en: "Mother" }, { ar: "جد", en: "Grandfather" }, { ar: "أطفال", en: "Children" }, { ar: "زوجة", en: "Wife" }],
  "pharmacy": [{ ar: "صيدلية", en: "Pharmacy" }, { ar: "دواء", en: "Medicine" }, { ar: "مريض", en: "Sick" }, { ar: "ألم", en: "Pain" }, { ar: "صداع", en: "Headache" }, { ar: "طبيب", en: "Doctor" }, { ar: "حرارة", en: "Fever" }, { ar: "وصفة", en: "Prescription" }, { ar: "حبوب", en: "Pills" }],
  "taxi": [{ ar: "سيارة أجرة", en: "Taxi" }, { ar: "إلى أين", en: "Where to" }, { ar: "مطار", en: "Airport" }, { ar: "توقف", en: "Stop" }, { ar: "عنوان", en: "Address" }, { ar: "هنا", en: "Here" }, { ar: "كم", en: "How much" }, { ar: "سريع", en: "Fast" }, { ar: "شارع", en: "Street" }],
  "bank": [{ ar: "بنك", en: "Bank" }, { ar: "نقود", en: "Money" }, { ar: "حساب", en: "Account" }, { ar: "صرف", en: "Exchange" }, { ar: "دولار", en: "Dollar" }, { ar: "بطاقة", en: "Card" }, { ar: "سحب", en: "Withdraw" }, { ar: "إيداع", en: "Deposit" }, { ar: "رصيد", en: "Balance" }],
  "school": [{ ar: "مدرسة", en: "School" }, { ar: "معلم", en: "Teacher" }, { ar: "صف", en: "Class" }, { ar: "درس", en: "Lesson" }, { ar: "كتاب", en: "Book" }, { ar: "سؤال", en: "Question" }, { ar: "واجب", en: "Homework" }, { ar: "امتحان", en: "Exam" }, { ar: "قلم", en: "Pen" }],
  "gym": [{ ar: "نادي", en: "Gym" }, { ar: "رياضة", en: "Sport" }, { ar: "وزن", en: "Weight" }, { ar: "تدريب", en: "Training" }, { ar: "صحة", en: "Health" }, { ar: "اشتراك", en: "Subscription" }, { ar: "عضلات", en: "Muscles" }, { ar: "جري", en: "Running" }, { ar: "مدرب", en: "Trainer" }],
  "doctor": [{ ar: "طبيب", en: "Doctor" }, { ar: "مستشفى", en: "Hospital" }, { ar: "موعد", en: "Appointment" }, { ar: "علاج", en: "Treatment" }, { ar: "ألم", en: "Pain" }, { ar: "مريض", en: "Sick" }, { ar: "فحص", en: "Checkup" }, { ar: "دواء", en: "Medicine" }, { ar: "راحة", en: "Rest" }],
  "library": [{ ar: "مكتبة", en: "Library" }, { ar: "استعارة", en: "Borrow" }, { ar: "هدوء", en: "Quiet" }, { ar: "بطاقة", en: "Card" }, { ar: "كتاب", en: "Book" }, { ar: "قراءة", en: "Read" }, { ar: "رف", en: "Shelf" }, { ar: "إعادة", en: "Return" }, { ar: "مقعد", en: "Seat" }],
  "bakery": [{ ar: "مخبز", en: "Bakery" }, { ar: "خبز", en: "Bread" }, { ar: "حلوى", en: "Sweets" }, { ar: "طازج", en: "Fresh" }, { ar: "كعكة", en: "Cake" }, { ar: "لذيذ", en: "Delicious" }, { ar: "معجنات", en: "Pastries" }, { ar: "فرن", en: "Oven" }, { ar: "قطعة", en: "Piece" }],
  "phone": [{ ar: "هاتف", en: "Phone" }, { ar: "شاشة", en: "Screen" }, { ar: "تصليح", en: "Repair" }, { ar: "شاحن", en: "Charger" }, { ar: "جديد", en: "New" }, { ar: "مشكلة", en: "Problem" }, { ar: "غلاف", en: "Case" }, { ar: "كاميرا", en: "Camera" }, { ar: "ضمان", en: "Warranty" }],
  "park": [{ ar: "حديقة", en: "Park" }, { ar: "طقس", en: "Weather" }, { ar: "جميل", en: "Beautiful" }, { ar: "جلوس", en: "Sitting" }, { ar: "أشجار", en: "Trees" }, { ar: "مشمس", en: "Sunny" }, { ar: "هواء", en: "Air" }, { ar: "زهور", en: "Flowers" }, { ar: "مشي", en: "Walking" }],
  "post_office": [{ ar: "بريد", en: "Post" }, { ar: "رسالة", en: "Letter" }, { ar: "طابع", en: "Stamp" }, { ar: "عنوان", en: "Address" }, { ar: "طرد", en: "Package" }, { ar: "إرسال", en: "Send" }, { ar: "استلام", en: "Receive" }, { ar: "وزن", en: "Weight" }, { ar: "نموذج", en: "Form" }],
  "barber": [{ ar: "حلاق", en: "Barber" }, { ar: "شعر", en: "Hair" }, { ar: "قص", en: "Cut" }, { ar: "قصير", en: "Short" }, { ar: "طويل", en: "Long" }, { ar: "لحية", en: "Beard" }, { ar: "مرآة", en: "Mirror" }, { ar: "مشط", en: "Comb" }, { ar: "تسريحة", en: "Hairstyle" }],
  "neighbor": [{ ar: "جار", en: "Neighbor" }, { ar: "بيت", en: "House" }, { ar: "جديد", en: "New" }, { ar: "منطقة", en: "Area" }, { ar: "أهلاً", en: "Welcome" }, { ar: "مساعدة", en: "Help" }, { ar: "شارع", en: "Street" }, { ar: "هادئ", en: "Quiet" }, { ar: "سوق", en: "Market" }],
  "travel_agent": [{ ar: "سفر", en: "Travel" }, { ar: "طائرة", en: "Airplane" }, { ar: "فندق", en: "Hotel" }, { ar: "عطلة", en: "Holiday" }, { ar: "دولار", en: "Dollar" }, { ar: "تذكرة", en: "Ticket" }, { ar: "شاطئ", en: "Beach" }, { ar: "جبل", en: "Mountain" }, { ar: "برنامج", en: "Program" }],
  "mechanic": [{ ar: "ميكانيكي", en: "Mechanic" }, { ar: "سيارة", en: "Car" }, { ar: "مشكلة", en: "Problem" }, { ar: "إصلاح", en: "Fix" }, { ar: "محرك", en: "Engine" }, { ar: "زيت", en: "Oil" }, { ar: "إطار", en: "Tire" }, { ar: "فرامل", en: "Brakes" }, { ar: "تكلفة", en: "Cost" }],
  "birthday": [{ ar: "عيد ميلاد", en: "Birthday" }, { ar: "هدية", en: "Gift" }, { ar: "عمر", en: "Age" }, { ar: "مبروك", en: "Congratulations" }, { ar: "سنة", en: "Year" }, { ar: "حفلة", en: "Party" }, { ar: "شموع", en: "Candles" }, { ar: "أغنية", en: "Song" }, { ar: "صديق", en: "Friend" }],
  "rent": [{ ar: "شقة", en: "Apartment" }, { ar: "إيجار", en: "Rent" }, { ar: "شهر", en: "Month" }, { ar: "عقد", en: "Contract" }, { ar: "غرفة", en: "Room" }, { ar: "مفتاح", en: "Key" }, { ar: "مطبخ", en: "Kitchen" }, { ar: "حمام", en: "Bathroom" }, { ar: "شرفة", en: "Balcony" }],
  "wedding": [{ ar: "زفاف", en: "Wedding" }, { ar: "عروس", en: "Bride" }, { ar: "عريس", en: "Groom" }, { ar: "احتفال", en: "Celebration" }, { ar: "مبروك", en: "Congratulations" }, { ar: "جميل", en: "Beautiful" }, { ar: "موسيقى", en: "Music" }, { ar: "رقص", en: "Dancing" }, { ar: "ضيوف", en: "Guests" }],
};

export default function ScenarioChat({
  scenarioData,
  user,
  markScenarioCompletedForToday,
  onComplete,
  onExit,
  backRef,
  supabase,
  triggerHaptic,
  triggerHeavyHaptic
}) {
  const [scenarioPhase, setScenarioPhase] = useState("difficulty");
  const [scenarioDifficulty, setScenarioDifficulty] = useState(null);
  const [scenarioMessages, setScenarioMessages] = useState([]);
  const [scenarioRecording, setScenarioRecording] = useState(false);
  const [scenarioLoading, setScenarioLoading] = useState(false);
  const [scenarioKeyPhrases, setScenarioKeyPhrases] = useState([]);
  const [showScenarioHelp, setShowScenarioHelp] = useState(false);
  const [helpLoading, setHelpLoading] = useState(false);
  const [helpData, setHelpData] = useState(null);
  const [scenarioTurnCount, setScenarioTurnCount] = useState(0);
  const [scenarioRecordingSeconds, setScenarioRecordingSeconds] = useState(0);
  const [scenarioEnded, setScenarioEnded] = useState(false);
  const [scenarioFinalElapsed, setScenarioFinalElapsed] = useState(null); // Frozen time for summary
  const [streamingAiText, setStreamingAiText] = useState("");
  const [displayedStreamText, setDisplayedStreamText] = useState("");
  const [scenarioKeyPhrasesLoading, setScenarioKeyPhrasesLoading] = useState(false);

  const [playingAudioUrl, setPlayingAudioUrl] = useState(null); // Track which audio is playing
  const [scenarioVoice, setScenarioVoice] = useState(null); // Track assigned TTS voice

  // Smooth typewriter: reveal streamingAiText character by character
  const streamTargetRef = useRef("");
  const typewriterRef = useRef(null);

  useEffect(() => {
    streamTargetRef.current = streamingAiText;

    if (!streamingAiText) {
      // Stream ended — clear displayed text and stop interval
      if (typewriterRef.current) { clearInterval(typewriterRef.current); typewriterRef.current = null; }
      setDisplayedStreamText("");
      return;
    }

    // Start the typewriter interval if not already running
    if (!typewriterRef.current) {
      typewriterRef.current = setInterval(() => {
        setDisplayedStreamText(prev => {
          const target = streamTargetRef.current;
          if (!target) {
            clearInterval(typewriterRef.current);
            typewriterRef.current = null;
            return "";
          }
          if (prev.length >= target.length) return prev;
          // Reveal 1-3 characters per tick for a natural feel
          const charsToAdd = Math.min(2, target.length - prev.length);
          return target.slice(0, prev.length + charsToAdd);
        });
      }, 20);
    }

    return () => {};
  }, [streamingAiText]);

  // Cleanup typewriter on unmount
  useEffect(() => {
    return () => {
      if (typewriterRef.current) { clearInterval(typewriterRef.current); typewriterRef.current = null; }
    };
  }, []);

  const scenarioRecorderRef = useRef(null);
  const scenarioStreamRef = useRef(null);
  const scenarioChunksRef = useRef([]);
  const scenarioChatEndRef = useRef(null);
  const reducedMotion = useReducedMotion();
  const scenarioScrollPinned = useRef(true);
  const scenarioMessagesRef = useRef([]);
  const scenarioAudioRef = useRef(null);
  const scenarioStartTimeRef = useRef(null);
  const scenarioCountdownRef = useRef(null);
  const scenarioTtsCache = useRef({});
  const scenarioVoiceRef = useRef(null);
  const scenarioHelpCache = useRef({}); // Cache help responses keyed by last AI message text
  const audioContextRef = useRef(null);
  const analyserRef = useRef(null);
  const maxAudioLevelRef = useRef(0); // Track peak audio level during recording
  const mountedRef = useRef(true);
  const [micError, setMicError] = useState("");
  const speechFramesRef = useRef(0); // Count frames with significant audio (sustained speech detection)


  const speakArabic = (text) => {
    try { window.speechSynthesis.cancel(); } catch (e) { }
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ar-SA';
      u.rate = 0.8;
      const voices = window.speechSynthesis?.getVoices?.() || [];
      const arabicVoice = voices.find(v => v.lang?.toLowerCase().startsWith('ar'));
      if (arabicVoice) u.voice = arabicVoice;
      window.speechSynthesis.speak(u);
    } catch (e) { }
  };


  const speakEnglish = (text) => {
    try { window.speechSynthesis.cancel(); } catch (e) { }
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      u.rate = 1.0;
      window.speechSynthesis.speak(u);
    } catch (e) { }
  };

  const speakAiAudio = async (text, onComplete) => {
    if (!text) return;
    try {
      // Tapping the phrase that is playing pauses it
      if (scenarioAudioRef.current && playingAudioUrl === text) {
        scenarioAudioRef.current.pause();
        setPlayingAudioUrl(null);
        return;
      }

      const playAudio = (audioBase64) => {
        if (!mountedRef.current) return;
        if (scenarioAudioRef.current) scenarioAudioRef.current.pause();
        const audio = new Audio(`data:audio/mp3;base64,${audioBase64}`);
        // Slow the AI's voice for lower difficulties so learners can follow.
        if (scenarioDifficulty === "easy") audio.playbackRate = 0.8;
        else if (scenarioDifficulty === "intermediate") audio.playbackRate = 0.85;
        else audio.playbackRate = 1.0;
        scenarioAudioRef.current = audio;
        setPlayingAudioUrl(text);

        audio.onended = () => {
          setPlayingAudioUrl(null);
          if (onComplete) onComplete();
        };
        audio.onpause = () => {
            // Only clear if it was paused intentionally, not ended
            // (onended fires separately)
            if (scenarioAudioRef.current === audio && audio.currentTime !== audio.duration) {
                setPlayingAudioUrl(null);
            }
        };

        audio.play().catch(e => {
          console.error("Audio playback failed:", e);
          setPlayingAudioUrl(null);
        });
      };

      // Check cache first
      const activeVoice = scenarioVoiceRef.current || scenarioVoice;
      const cacheKey = getScenarioTtsCacheKey(text, activeVoice);
      if (scenarioTtsCache.current[cacheKey]) {
        playAudio(scenarioTtsCache.current[cacheKey]);
        return;
      }

      const { data, error } = await supabase.functions.invoke("scenario-chat", {
        body: { action: "generate-tts", text, voice: activeVoice }
      });
      if (error) throw error;
      const parsed = typeof data === 'string' ? JSON.parse(data) : data;
      if (parsed.audioBase64) {
        scenarioTtsCache.current[cacheKey] = parsed.audioBase64;
        playAudio(parsed.audioBase64);
      } else {
        throw new Error("No audio returned");
      }
    } catch (e) {
      console.error("High-quality TTS failed:", e);
    }
  };

  async function startScenarioChat(difficulty) {
    // Generate a random voice for this session
    const newVoice = SCENARIO_VOICE_POOL[Math.floor(Math.random() * SCENARIO_VOICE_POOL.length)];
    scenarioVoiceRef.current = newVoice;
    setScenarioVoice(newVoice);

    setScenarioDifficulty(difficulty);
    setScenarioPhase("briefing");
    setScenarioMessages([]);
    setScenarioKeyPhrases([]);
    setScenarioLoading(true);
    setScenarioTurnCount(0);
    setScenarioEnded(false);
    setScenarioKeyPhrasesLoading(false);
    keyPhrasesFetchedRef.current = false;
    scenarioStartTimeRef.current = Date.now();

    try {
      const { data, error } = await supabase.functions.invoke("scenario-chat", {
        body: { action: "start", difficulty, turnCount: 0 }
      });
      console.log('Scenario start raw:', { data, error });
      // Handle rate limit
      if (data?.error === "daily_limit") {
        setScenarioMessages([{
          role: "ai",
          text: data.message || "You've reached your daily limit. Come back tomorrow!",
          translation: "",
          hint: "",
          keyPhrase: null,
          isTranslationVisible: false,
          isRateLimit: true,
        }]);
        setScenarioLoading(false);
        return;
      }
      if (!error && data) {
        const parsed = typeof data === 'string' ? JSON.parse(data) : data;
        console.log('Scenario start parsed:', parsed);
        if (parsed.message) {
          const aiMsg = {
            role: "ai",
            text: parsed.message,
            translation: "",
            hint: "",
            keyPhrase: parsed.keyPhrase || null,
            isTranslationVisible: false,
          };
          setScenarioMessages([aiMsg]);
          scenarioMessagesRef.current = [aiMsg];
          if (parsed.keyPhrase) {
            setScenarioKeyPhrases(prev => prev.length >= 5 ? prev : [...prev, parsed.keyPhrase]);
          }
          // Audio playback is now delayed until the user clicks "Ready" on the briefing page

        } else {
          // AI returned empty message
          const fallbackMsg = { role: 'ai', text: 'مرحباً! أهلاً وسهلاً', translation: 'Hello! Welcome!', hint: 'Try greeting back with مرحباً or السلام عليكم', keyPhrase: { arabic: 'أهلاً وسهلاً', english: 'Welcome' }, isTranslationVisible: false };
          setScenarioMessages([fallbackMsg]);
          scenarioMessagesRef.current = [fallbackMsg];
        }
      } else {
        console.error('Scenario start error:', error);
        const fallbackMsg = { role: 'ai', text: 'مرحباً! كيف حالك؟', translation: 'Hello! How are you?', hint: 'Try saying مرحباً (Hello) or بخير (Fine)', keyPhrase: { arabic: 'كيف حالك', english: 'How are you?' }, isTranslationVisible: false };
        setScenarioMessages([fallbackMsg]);
        scenarioMessagesRef.current = [fallbackMsg];
      }
    } catch (e) {
      console.error("Error starting scenario:", e);
    }
    setScenarioLoading(false);
  }

  async function startScenarioRecording() {
    // Enforce 4-minute time limit — don't allow new recordings past 240s
    const elapsed = scenarioStartTimeRef.current ? Math.floor((Date.now() - scenarioStartTimeRef.current) / 1000) : 0;
    if (elapsed >= 240) {
      setScenarioFinalElapsed(elapsed);
      setScenarioEnded(true);
      triggerHaptic();
      return;
    }

    setMicError("");
    const micBlocked = "Allow microphone access in your settings, then try again.";
    try {
      // Request microphone permission explicitly first.
      // On Capacitor (Android/iOS), getUserMedia alone doesn't reliably trigger
      // the native OS permission dialog — go through the VoiceRecorder plugin.
      if (Capacitor.isNativePlatform()) {
        try {
          const permission = await VoiceRecorder.requestAudioRecordingPermission();
          if (!permission?.value) {
            console.error("Microphone permission denied (native).");
            setMicError(micBlocked);
            return;
          }
        } catch (e) {
          console.warn('Native mic permission request failed:', e);
          setMicError(micBlocked);
          return;
        }
      } else {
        try {
          const permResult = await navigator.permissions.query({ name: 'microphone' });
          if (permResult.state === 'denied') {
            console.error("Microphone permission denied.");
            setMicError(micBlocked);
            return;
          }
        } catch (permErr) {
          console.log('Permissions API not supported, will request via getUserMedia');
        }
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      scenarioChunksRef.current = [];
      scenarioStreamRef.current = stream;

      // Set up audio level monitoring to detect actual speech
      maxAudioLevelRef.current = 0;
      speechFramesRef.current = 0;
      try {
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        audioContextRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        analyserRef.current = analyser;
        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        const monitorLevel = () => {
          if (!analyserRef.current) return;
          analyser.getByteFrequencyData(dataArray);
          const avg = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;
          if (avg > maxAudioLevelRef.current) maxAudioLevelRef.current = avg;
          // Count frames with meaningful audio level (sustained speech detection)
          if (avg > 12) speechFramesRef.current++;
          requestAnimationFrame(monitorLevel);
        };
        monitorLevel();
      } catch (e) {
        console.warn("Audio analysis not available:", e);
      }

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      scenarioRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          scenarioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        // Stop audio analysis
        analyserRef.current = null;
        if (audioContextRef.current) {
          try { audioContextRef.current.close(); } catch (e) {}
          audioContextRef.current = null;
        }
        // Stop all tracks to release the microphone
        stream.getTracks().forEach(t => t.stop());
        scenarioStreamRef.current = null;
        // Force Android back to media audio channel after mic release
        resetAudioRouteToMedia();
        // The conversation was closed while recording
        if (!mountedRef.current) return;

        // If no speech detected: peak too low OR not enough sustained audio frames
        // ~60 frames/sec via requestAnimationFrame, so 30 frames ≈ 0.5s of speech
        if (maxAudioLevelRef.current < 12 || speechFramesRef.current < 30) {
          playReceiveSound();
          const silenceMsg = {
            role: "ai",
            text: "لَمْ أَسْمَعْ شَيْئًا. هَلْ يُمْكِنُكَ تَكْرَارُ ذَلِكَ مِنْ فَضْلِكَ؟",
            translation: "I didn't hear anything. Can you repeat that please?",
            hint: "Speak clearly into the microphone and try again.",
            keyPhrase: null,
            isTranslationVisible: true,
          };
          setScenarioMessages(prev => {
            const updated = [...prev, silenceMsg];
            scenarioMessagesRef.current = updated;
            return updated;
          });
          setScenarioLoading(false);
          return;
        }

        const recordedMime = recorder.mimeType || 'audio/webm;codecs=opus';
        const blob = new Blob(scenarioChunksRef.current, { type: recordedMime });

        const reader = new FileReader();
        reader.onloadend = async () => {
          const base64String = reader.result;
          const base64Audio = base64String.split(',')[1];
          await sendScenarioAudio(base64Audio, recordedMime);
        };
        reader.readAsDataURL(blob);
      };

      recorder.start();
      setScenarioRecording(true);
      triggerHaptic();
      playRecordStartSound();

      if (scenarioAudioRef.current) scenarioAudioRef.current.pause();
      window.speechSynthesis?.cancel();

      setScenarioRecordingSeconds(0);
      if (scenarioCountdownRef.current) clearInterval(scenarioCountdownRef.current);
      scenarioCountdownRef.current = setInterval(() => {
        setScenarioRecordingSeconds(prev => {
          if (prev >= 20) {
            clearInterval(scenarioCountdownRef.current);
            if (scenarioRecorderRef.current?.state === 'recording') {
              scenarioRecorderRef.current.stop();
            }
            setScenarioRecording(false);
            return 20;
          }
          return prev + 1;
        });
      }, 1000);
    } catch (e) {
      console.error("Scenario recording error:", e);
      setMicError(e?.name === "NotAllowedError" ? micBlocked : "The microphone couldn't start. Please try again.");
      setScenarioRecording(false);
    }
  }

  function stopScenarioRecording() {
    // Require at least 1 second of recording to avoid sending noise/silence
    if (scenarioRecordingSeconds < 1) return;
    clearInterval(scenarioCountdownRef.current);
    if (scenarioRecorderRef.current?.state === 'recording') {
      scenarioRecorderRef.current.stop();
    }
    setScenarioRecording(false);
    triggerHaptic();
    playRecordStopSound();
  }

  async function requestHelp() {
    const lastAi = [...scenarioMessagesRef.current].reverse().find(m => m.role === 'ai');
    if (!lastAi || helpLoading) return;
    triggerHaptic();

    // Check cache first — keyed by the AI message text
    const cacheKey = lastAi.text;
    if (scenarioHelpCache.current[cacheKey]) {
      setHelpData(scenarioHelpCache.current[cacheKey]);
      return;
    }

    setHelpLoading(true);
    setHelpData(null);
    try {
      const history = scenarioMessagesRef.current.map(m => ({
        role: m.role,
        text: m.text,
      }));
      const { data, error } = await supabase.functions.invoke("scenario-chat", {
        body: {
          action: "help",
          lastAiMessage: lastAi.text,
          difficulty: scenarioDifficulty,
          conversationHistory: history,
        }
      });
      if (!error && data) {
        const parsed = typeof data === 'string' ? JSON.parse(data) : data;
        scenarioHelpCache.current[cacheKey] = parsed;
        setHelpData(parsed);
      } else {
        console.error("Help request failed:", error);
        setHelpData({ explanation: "Sorry, help isn't available right now. Try again in a moment.", suggestedResponse: "", suggestedResponseTranslation: "" });
      }
    } catch (e) {
      console.error("Help request error:", e);
      setHelpData({ explanation: "Something went wrong. Please try again.", suggestedResponse: "", suggestedResponseTranslation: "" });
    }
    setHelpLoading(false);
  }

  const [showExitConfirm, setShowExitConfirm] = useState(false); // Back button confirm

  async function sendScenarioAudio(base64, mimeType) {
    if (!base64 || base64.length > MAX_AUDIO_BASE64_LENGTH) {
      console.error("Scenario audio too large, skipping");
      setScenarioLoading(false);
      return;
    }

    setScenarioLoading(true);
    setStreamingAiText("");
    let accumulatedText = "";
    let streamTimeout;

    try {
      const history = scenarioMessagesRef.current.map(m => ({
        role: m.role,
        text: m.text,
      }));

      const elapsedSeconds = scenarioStartTimeRef.current ? Math.floor((Date.now() - scenarioStartTimeRef.current) / 1000) : 0;

      // Get user session JWT for auth (supabase.functions.invoke does this internally)
      const { data: { session } } = await supabase.auth.getSession();
      const accessToken = session?.access_token || SUPABASE_ANON_KEY;

      // Use raw fetch for SSE streaming (supabase.functions.invoke doesn't support streaming)
      const abortCtrl = new AbortController();
      streamTimeout = setTimeout(() => abortCtrl.abort(), 90000); // 90s timeout

      const response = await fetch(`${SUPABASE_URL}/functions/v1/scenario-chat`, {
        method: "POST",
        signal: abortCtrl.signal,
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${accessToken}`,
          "apikey": SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({
          action: "reply-stream",
          difficulty: scenarioDifficulty,
          conversationHistory: history,
          audioBase64: base64,
          mimeType: mimeType,
          elapsedSeconds,
          turnCount: scenarioTurnCount,
          voice: scenarioVoiceRef.current || scenarioVoice,
        }),
      });

      if (!response.ok) {
        // Handle rate limit
        if (response.status === 429) {
          const errData = await response.json().catch(() => ({}));
          throw new Error(errData.message || "Daily limit reached. Come back tomorrow!");
        }
        throw new Error(`HTTP ${response.status}`);
      }
      if (!response.body) {
        throw new Error("No response body");
      }

      // Read SSE stream
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      accumulatedText = "";
      let gotTranscript = false;
      let gotDoneEvent = false;

      // Extract event handling into helper so we can reuse for leftover buffer
      const handleSSEEvent = (event) => {
        if (event.type === "transcript") {
          gotTranscript = true;
          if (event.text && event.text.trim()) {
            playSendSound();
            const userMsg = { role: "user", text: event.text };
            setScenarioMessages(prev => {
              const updated = [...prev, userMsg];
              scenarioMessagesRef.current = updated;
              return updated;
            });
            setScenarioLoading(false);
          }
        }

        if (event.type === "chunk") {
          accumulatedText += event.text;
          setStreamingAiText(accumulatedText);
        }

        if (event.type === "done") {
          gotDoneEvent = true;
          setStreamingAiText("");
          playReceiveSound();

          if (event.emptyTranscript) {
            const retryMsg = {
              role: "ai",
              text: event.message || "لَمْ أَسْمَعْ شَيْئًا",
              translation: event.translation || "I didn't hear anything. Please try again.",
              hint: event.hint || "Make sure to speak clearly into the microphone",
              keyPhrase: null,
              isTranslationVisible: true,
            };
            setScenarioMessages(prev => {
              const updated = [...prev, retryMsg];
              scenarioMessagesRef.current = updated;
              return updated;
            });
          } else {
            const aiMsg = {
              role: "ai",
              text: event.message || accumulatedText,
              translation: "",
              hint: "",
              keyPhrase: event.keyPhrase || null,
              isTranslationVisible: false,
            };
            setScenarioMessages(prev => {
              const updated = [...prev, aiMsg];
              scenarioMessagesRef.current = updated;
              return updated;
            });
            setScenarioTurnCount(prev => prev + 1);

            setHelpData(null);
            if (event.audioBase64) {
              try {
                scenarioTtsCache.current[getScenarioTtsCacheKey(event.message || accumulatedText, scenarioVoiceRef.current || scenarioVoice)] = event.audioBase64;
                if (scenarioAudioRef.current) scenarioAudioRef.current.pause();
                const audio = new Audio(`data:audio/mp3;base64,${event.audioBase64}`);
                if (scenarioDifficulty === "easy") audio.playbackRate = 0.8;
                else if (scenarioDifficulty === "intermediate") audio.playbackRate = 0.85;
                else audio.playbackRate = 1.0;
                scenarioAudioRef.current = audio;
                audio.play().catch(e => console.error("Audio play failed:", e));
              } catch (e) {
                console.error("TTS playback error:", e);
              }
            } else {
              speakAiAudio(event.message || accumulatedText);
            }

            // End if server says so, or if 5-minute limit exceeded
            const elapsed = scenarioStartTimeRef.current ? Math.floor((Date.now() - scenarioStartTimeRef.current) / 1000) : 0;
            if (event.isEnding || elapsed >= 240) {
              // Freeze elapsed time now before transitioning
              setScenarioFinalElapsed(elapsed);
              setTimeout(() => {
                setScenarioEnded(true);
                triggerHaptic();
              }, 1500);
            }
          }
        }

        if (event.type === "error") {
          console.error("SSE error event:", event.message);
          throw new Error(event.message);
        }
      };

      // Parse SSE lines from a text block
      const parseSSELines = (text) => {
        for (const line of text.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data: ")) continue;
          const jsonStr = trimmed.slice(6).trim();
          if (!jsonStr) continue;
          let event;
          try { event = JSON.parse(jsonStr); } catch { continue; }
          handleSSEEvent(event);
        }
      };

      while (true) {
        const { done, value } = await reader.read();

        if (value) {
          buffer += decoder.decode(value, { stream: !done });
        }
        if (done) {
          buffer += decoder.decode();
        }

        // Normalize line endings
        buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

        // Process all complete events (separated by \n\n)
        let eventEnd;
        while ((eventEnd = buffer.indexOf("\n\n")) !== -1) {
          const eventBlock = buffer.slice(0, eventEnd);
          buffer = buffer.slice(eventEnd + 2);
          parseSSELines(eventBlock);
        }

        if (done) {
          // Process any remaining data in buffer (server may not send trailing \n\n)
          if (buffer.trim()) {
            parseSSELines(buffer);
            buffer = "";
          }
          break;
        }
      }

      clearTimeout(streamTimeout);

      // Safety net: if stream ended but we never got a "done" event,
      // use whatever text we accumulated so the response isn't lost
      if (!gotDoneEvent && accumulatedText.trim()) {
        setStreamingAiText("");
        const fallbackMsg = {
          role: "ai",
          text: accumulatedText,
          translation: "",
          hint: "",
          keyPhrase: null,
          isTranslationVisible: false,
        };
        setScenarioMessages(prev => {
          const updated = [...prev, fallbackMsg];
          scenarioMessagesRef.current = updated;
          return updated;
        });
        setScenarioTurnCount(prev => prev + 1);
        speakAiAudio(accumulatedText);
      }

    } catch (e) {
      console.error("Scenario reply exception:", e);
      clearTimeout(streamTimeout);
      setStreamingAiText("");

      // If we have accumulated text (e.g. timeout or partial stream), use it as fallback
      if (accumulatedText && accumulatedText.trim()) {
        const fallbackMsg = {
          role: "ai",
          text: accumulatedText,
          translation: "",
          hint: "",
          keyPhrase: null,
          isTranslationVisible: false,
        };
        setScenarioMessages(prev => {
          const updated = [...prev, fallbackMsg];
          scenarioMessagesRef.current = updated;
          return updated;
        });
        setScenarioTurnCount(prev => prev + 1);
        speakAiAudio(accumulatedText);
      } else {
        const errorMsg = {
          role: "ai",
          text: "عُذْرًا، حَدَثَ خَطَأٌ. حَاوِلْ مَرَّةً أُخْرَى.",
          translation: "Sorry, something went wrong. Please try again.",
          hint: "Tap the microphone and try again.",
          keyPhrase: null,
          isTranslationVisible: true,
        };
        setScenarioMessages(prev => {
          const updated = [...prev, errorMsg];
          scenarioMessagesRef.current = updated;
          return updated;
        });
      }
    }
    setScenarioLoading(false);
  }

  // The header button, Android back and browser back all do the same thing.
  function goBack() {
    if (showExitConfirm) setShowExitConfirm(false);
    else if (scenarioPhase !== "chat") onExit();
    else if (helpData) setHelpData(null);
    else setShowExitConfirm(true);
  }
  const handleBack = () => { triggerHaptic(); goBack(); };
  useEffect(() => {
    backRef.current = goBack;
  });
  useEffect(() => () => { backRef.current = null; }, [backRef]);

  // Cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      try { if (scenarioCountdownRef.current) { clearInterval(scenarioCountdownRef.current); scenarioCountdownRef.current = null; } } catch (e) { }
      try {
        if (scenarioRecorderRef.current && scenarioRecorderRef.current.state !== 'inactive') {
          scenarioRecorderRef.current.stop();
          scenarioRecorderRef.current = null;
        }
      } catch (e) { }
      try {
        if (scenarioStreamRef.current) {
          scenarioStreamRef.current.getTracks().forEach(t => t.stop());
          scenarioStreamRef.current = null;
        }
      } catch (e) { }
      try {
        if (scenarioAudioRef.current) {
          scenarioAudioRef.current.pause();
          scenarioAudioRef.current = null;
        }
      } catch (e) { }
      try {
        if (audioContextRef.current) {
          audioContextRef.current.close();
          audioContextRef.current = null;
        }
      } catch (e) { }
    };
  }, []);

  // Release audio session when app goes to background (prevents phone-call audio mode)
  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) {
        try {
          if (audioContextRef.current) { audioContextRef.current.close(); audioContextRef.current = null; }
          if (analyserRef.current) analyserRef.current = null;
          if (scenarioRecorderRef.current?.state === 'recording') {
            scenarioRecorderRef.current.stop();
            setScenarioRecording(false);
            if (scenarioCountdownRef.current) { clearInterval(scenarioCountdownRef.current); scenarioCountdownRef.current = null; }
          }
          if (scenarioStreamRef.current) {
            scenarioStreamRef.current.getTracks().forEach(t => t.stop());
            scenarioStreamRef.current = null;
          }
        } catch (e) {}
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // Auto-scroll chat
  useEffect(() => {
    if (scenarioChatEndRef.current && scenarioScrollPinned.current) {
      scenarioChatEndRef.current.scrollIntoView({ behavior: reducedMotion || displayedStreamText ? 'instant' : 'smooth', block: 'end' });
    }
  }, [scenarioMessages, scenarioLoading, displayedStreamText, reducedMotion]);

  // When the scenario ends, fetch curated key phrases from the full conversation
  // in a single call. Replaces the per-turn metadata extraction that used to run
  // on every reply-stream turn.
  const keyPhrasesFetchedRef = useRef(false);
  useEffect(() => {
    if (!scenarioEnded || keyPhrasesFetchedRef.current) return;
    keyPhrasesFetchedRef.current = true;
    const history = (scenarioMessagesRef.current || []).map(m => ({ role: m.role, text: m.text }));
    if (!history.length) return;
    (async () => {
      setScenarioKeyPhrasesLoading(true);
      try {
        const { data, error } = await supabase.functions.invoke("scenario-chat", {
          body: { action: "extract-phrases", conversationHistory: history },
        });
        if (error) {
          console.error("extract-phrases failed:", error);
          const fallback = buildFallbackKeyPhrases(scenarioMessagesRef.current, 4);
          if (fallback.length) setScenarioKeyPhrases(fallback);
          return;
        }
        const parsed = typeof data === 'string' ? JSON.parse(data) : data;
        const phrases = Array.isArray(parsed?.keyPhrases) ? parsed.keyPhrases : [];
        if (phrases.length) {
          setScenarioKeyPhrases(phrases.slice(0, 5));
        } else {
          const fallback = buildFallbackKeyPhrases(scenarioMessagesRef.current, 4);
          if (fallback.length) setScenarioKeyPhrases(fallback);
        }
      } catch (e) {
        console.error("extract-phrases exception:", e);
        const fallback = buildFallbackKeyPhrases(scenarioMessagesRef.current, 4);
        if (fallback.length) setScenarioKeyPhrases(fallback);
      } finally {
        setScenarioKeyPhrasesLoading(false);
      }
    })();
  }, [scenarioEnded]);

  async function translateMessage(index, message) {
    triggerHaptic();
    const patch = (changes) => setScenarioMessages(prev => prev.map((m, i) => (i === index ? { ...m, ...changes } : m)));
    patch({ isTranslationVisible: true });
    if (message.translation) return;
    try {
      const { data } = await supabase.functions.invoke("scenario-chat", {
        body: { action: "translate", text: message.text },
      });
      const translation = typeof data === 'string' ? JSON.parse(data).translation : data?.translation;
      patch({ translation: translation || "Translation unavailable" });
    } catch {
      patch({ translation: "Translation unavailable" });
    }
  }

  // ---------- CHOOSE A LEVEL ----------
  if (scenarioPhase === "difficulty") {
    return (
      <Screen header={<ScreenHeader title="Conversation practice" onBack={handleBack} />}>
        <div className="ui-status">
          <IconTile size="xl">{scenarioData?.emoji}</IconTile>
          <h2>{scenarioData?.title}</h2>
          {scenarioData?.titleAr && <p dir="rtl" lang="ar" className="ui-arabic text-lg">{scenarioData.titleAr}</p>}
        </div>
        <SectionTitle title="Choose your level" />
        {LEVELS.map((level) => (
          <button key={level.key} type="button" className="ui-card is-row" onClick={() => { triggerHaptic(); startScenarioChat(level.key); }}>
            <IconTile icon={level.icon} tone={level.tone} />
            <span className="ui-grow">
              <h3>{level.label} <span lang="ar" className="ui-arabic font-medium text-muted-foreground">{level.labelAr}</span></h3>
              <p>{level.desc}</p>
            </span>
            <Icon icon="solar:alt-arrow-right-linear" className="ui-chevron" />
          </button>
        ))}
      </Screen>
    );
  }

  // ---------- BRIEFING ----------
  if (scenarioPhase === "briefing") {
    const words = scenarioVocab[scenarioData?.id] || [];
    const setting = scenarioContext[scenarioData?.id] || scenarioData?.setting;
    const limitMessage = scenarioMessages[0]?.isRateLimit ? scenarioMessages[0].text : null;
    const failed = !scenarioLoading && scenarioMessages.length === 0;
    return (
      <Screen
        header={<ScreenHeader title={scenarioData?.title} subtitle={LEVELS.find((level) => level.key === scenarioDifficulty)?.label} onBack={handleBack} />}
        footer={limitMessage
          ? <Button block onClick={handleBack}>Back to home</Button>
          : failed
            ? <Button block onClick={() => { triggerHaptic(); startScenarioChat(scenarioDifficulty); }}>Try again</Button>
            : (
              <Button
                block
                icon={scenarioLoading ? undefined : "solar:chat-round-dots-bold"}
                loading={scenarioLoading}
                onClick={() => {
                  triggerHaptic();
                  markScenarioCompletedForToday?.();
                  scenarioStartTimeRef.current = Date.now();
                  setScenarioPhase("chat");
                  setTimeout(() => speakAiAudio(scenarioMessages[0].text), 300);
                }}
              >
                Start conversation
              </Button>
            )}
      >
        {limitMessage ? (
          <StatusMessage icon="solar:clock-circle-bold" title="Daily limit reached" message={limitMessage} />
        ) : failed ? (
          <StatusMessage icon="solar:danger-triangle-bold" title="Couldn't start the conversation" message="Check your connection and try again." />
        ) : (
          <>
            <div className="ui-card ui-stack">
              <h3>The situation</h3>
              <p className="!text-base">{setting || "Practise your Arabic in this everyday situation."}</p>
            </div>
            {words.length > 0 && (
              <section className="ui-stack">
                <SectionTitle title="Useful words"><span>Tap to listen</span></SectionTitle>
                <div className="hint-list">
                  {words.map((word) => (
                    <button key={word.ar} type="button" onClick={() => { triggerHaptic(); speakAiAudio(word.ar); }}>
                      <strong dir="rtl" lang="ar">{word.ar}</strong>
                      <small>{word.en}</small>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </Screen>
    );
  }

  // ---------- CONVERSATION ----------
  if (scenarioPhase === "chat") {
    const canAskForHelp = !scenarioLoading && !scenarioRecording && scenarioMessages.some((message) => message.role === 'ai');
    return (
      <div className="ui-screen">
        <ScreenHeader title={scenarioData?.title} subtitle="Conversation practice" onBack={handleBack} />
        <main
          className="ui-screen-main"
          onScroll={(event) => {
            const el = event.currentTarget;
            scenarioScrollPinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
          }}
        >
          <div className="ui-screen-content" aria-live="polite">
            {scenarioMessages.map((message, index) => (
              <div key={index} className={`chat-bubble ${message.role === 'user' ? 'is-user' : 'is-ai'}`}>
                <div dir="rtl" lang="ar">{message.text}</div>
                {message.role === 'ai' && (
                  <div className="chat-tools">
                    {message.isTranslationVisible
                      ? <p>{message.translation || 'Translating…'}</p>
                      : <Button variant="ghost" size="sm" onClick={() => translateMessage(index, message)}>Translate</Button>}
                    <IconButton
                      icon={playingAudioUrl === message.text ? "solar:pause-bold" : "solar:volume-loud-bold"}
                      label={playingAudioUrl === message.text ? "Pause" : "Listen"}
                      tone={playingAudioUrl === message.text ? "primary" : undefined}
                      onClick={() => { triggerHaptic(); speakAiAudio(message.text); }}
                    />
                  </div>
                )}
              </div>
            ))}
            {displayedStreamText && <div className="chat-bubble is-ai" aria-hidden="true"><div dir="rtl" lang="ar">{displayedStreamText}</div></div>}
            {scenarioLoading && !displayedStreamText && (
              <div className="chat-bubble is-ai" role="status" aria-label="Waiting for a reply"><Leapfrog size="26" speed="2.5" color="var(--primary)" /></div>
            )}
            <div ref={scenarioChatEndRef} />
          </div>
        </main>

        <div className="ui-dock">
          <div className="ui-dock-inner">
            {scenarioEnded ? (
              <Button block trailingIcon="solar:alt-arrow-right-linear" onClick={() => { triggerHaptic(); setScenarioPhase("summary"); onComplete?.(); }}>Finish and review</Button>
            ) : (
              <>
                {helpData && (
                  <div className="ui-callout is-primary max-h-[34dvh] overflow-y-auto">
                    <div className="flex items-start gap-2">
                      <p className="ui-grow">{helpData.explanation}</p>
                      <IconButton icon="solar:close-circle-linear" label="Close help" tone="quiet" onClick={() => { triggerHaptic(); setHelpData(null); }} />
                    </div>
                    {helpData.suggestedResponse && (
                      <div className="flex items-center gap-3 mt-3">
                        <div className="ui-grow">
                          <p className="font-bold">Try saying</p>
                          <p dir="rtl" lang="ar">{helpData.suggestedResponse}</p>
                          {helpData.suggestedResponseTranslation && <p>{helpData.suggestedResponseTranslation}</p>}
                        </div>
                        <IconButton icon="solar:volume-loud-bold" label="Listen" tone="primary" onClick={() => { triggerHaptic(); speakAiAudio(helpData.suggestedResponse); }} />
                      </div>
                    )}
                  </div>
                )}
                {micError && <p className="ui-error" role="alert">{micError}</p>}
                <div className="ui-dock-controls">
                  <IconButton
                    icon={helpLoading ? "solar:refresh-bold" : "solar:magic-stick-3-bold"}
                    label="Help me reply"
                    tone="primary"
                    className="is-large"
                    spin={helpLoading}
                    disabled={!canAskForHelp || helpLoading}
                    aria-pressed={!!helpData}
                    onClick={() => (helpData ? (triggerHaptic(), setHelpData(null)) : requestHelp())}
                  />
                  <MicButton
                    recording={scenarioRecording}
                    loading={scenarioLoading}
                    seconds={20}
                    prompt={!scenarioRecording && !scenarioLoading && !playingAudioUrl}
                    onClick={() => (scenarioRecording ? stopScenarioRecording() : startScenarioRecording())}
                  />
                </div>
                <p className="ui-lead text-center" role="status">
                  {scenarioRecording ? 'Recording… tap to stop' : scenarioLoading ? 'Waiting for a reply…' : 'Tap to answer in Arabic'}
                </p>
              </>
            )}
          </div>
        </div>

        {showExitConfirm && (
          <Dialog
            title="Leave this conversation?"
            message="You won't be able to do it again today."
            icon="solar:danger-triangle-bold"
            onClose={() => setShowExitConfirm(false)}
            actions={<>
              <Button variant="secondary" onClick={handleBack}>Stay</Button>
              <Button variant="danger" onClick={() => { triggerHaptic(); onExit(); }}>Leave</Button>
            </>}
          />
        )}
      </div>
    );
  }

  // ---------- SUMMARY ----------
  const elapsed = scenarioFinalElapsed ?? 0;
  const minutes = Math.floor(elapsed / 60);
  return (
    <Screen
      contentKey="summary"
      header={<ScreenHeader title={scenarioData?.title} onBack={handleBack} close />}
      footer={<Button block onClick={handleBack}>Back to home</Button>}
    >
      <StatusMessage celebrate arabic="أحسنت!" title="Conversation complete" message="Nice work speaking Arabic today.">
        <div className="ui-stat-row">
          <div><strong>{scenarioTurnCount}</strong><small>Replies</small></div>
          <div><strong>{minutes > 0 ? `${minutes}m ` : ''}{elapsed % 60}s</strong><small>Speaking time</small></div>
        </div>
      </StatusMessage>
      {(scenarioKeyPhrasesLoading || scenarioKeyPhrases.length > 0) && <SectionTitle title="Phrases to remember" />}
      {scenarioKeyPhrasesLoading && scenarioKeyPhrases.length === 0 ? <Loading compact label="Finding your key phrases…" /> : scenarioKeyPhrases.map((phrase) => (
        <div key={phrase.arabic} className="ui-card is-row">
          <span className="ui-grow">
            <p dir="rtl" lang="ar" className="post-answer">{phrase.arabic}</p>
            <p>{phrase.english}</p>
          </span>
          <IconButton icon="solar:volume-loud-bold" label="Listen" tone="primary" onClick={() => { triggerHaptic(); speakAiAudio(phrase.arabic); }} />
        </div>
      ))}
    </Screen>
  );
}
