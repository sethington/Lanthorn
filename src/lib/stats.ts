// Reading statistics: how much you read and when (a log over every book, kept by day), how you read each book (pace, depth, immersion), and the small
// rewards that go with it (a daily goal, a streak, levels and badges). Everything is counted from what the reader does and stays on this computer.
//
//   Pace       words per minute while reading, by day, by session, by chapter; where in a chapter you lingered
//   Depth      how much of a book you really read (passed at a reading pace), skimmed past, or have not reached; scenes seen; the world explored
//   Immersion  per second of reading: the world on screen, sound on, steady reading, nothing else open; and flow, an unbroken stretch of five minutes or more

export type Day = { secs: number; words: number; imm: number; flow: number; hours: number[]; books: Record<string, number>; world: number; sound: number; steady: number; focus: number; explore: number };
/** One sitting: per minute [seconds read, words, immersion seconds]. */
export type Session = { t0: number; t1: number; secs: number; words: number; imm: number; longest: number; book: string; m: [number, number, number][] };
export type Log = { v: 1; days: Record<string, Day>; sessions: Session[]; goal: number; badges: Record<string, string>; xp: number };
export type ChapterStats = { secs: number; words: number; back: number; cov: number[]; dw: number[] };
export type BookStats = { v: 1; ch: Record<number, ChapterStats>; seen: Record<string, 1>; explore: number; secs: number; words: number; furthest: number };

export const GOALS = [5, 10, 15, 20, 30, 45, 60];
export const FLOW_SECS = 300;
const IDLE_MS = 25_000;
const GAP_MS = 10 * 60_000;
const MAX_WPS = 14; // words a second: faster than this is skimming
export const BUCKETS = 100;

// ---- storage (a small interface, so tests can use a plain object)
export type Store = { get(k: string): string | null; set(k: string, v: string): void };
export const browserStore = (): Store => ({
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* optional */ } },
});
const LOG_KEY = "lanthorn:reading:v1";
const BOOK_KEY = (id: string) => `lanthorn:stats:${id}`;

export const newDay = (): Day => ({ secs: 0, words: 0, imm: 0, flow: 0, hours: Array(24).fill(0), books: {}, world: 0, sound: 0, steady: 0, focus: 0, explore: 0 });
export const newLog = (): Log => ({ v: 1, days: {}, sessions: [], goal: 15, badges: {}, xp: 0 });
export const newBook = (): BookStats => ({ v: 1, ch: {}, seen: {}, explore: 0, secs: 0, words: 0, furthest: 0 });
const newChapter = (): ChapterStats => ({ secs: 0, words: 0, back: 0, cov: Array(BUCKETS).fill(0), dw: Array(BUCKETS).fill(0) });

export function loadLog(s: Store): Log {
  try { const raw = s.get(LOG_KEY); if (raw) { const j = JSON.parse(raw); return { ...newLog(), ...j, days: j.days ?? {}, sessions: j.sessions ?? [], badges: j.badges ?? {} }; } } catch { /* none */ }
  return newLog();
}
export function loadBook(s: Store, id: string): BookStats {
  try { const raw = s.get(BOOK_KEY(id)); if (raw) return { ...newBook(), ...JSON.parse(raw) }; } catch { /* none */ }
  return newBook();
}
export const saveLog = (s: Store, l: Log) => s.set(LOG_KEY, JSON.stringify(l));
export const saveBook = (s: Store, id: string, b: BookStats) => s.set(BOOK_KEY(id), JSON.stringify(b));

export const dayKey = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const fromKey = (k: string) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d, 12).getTime(); };
export const addDays = (k: string, n: number) => dayKey(fromKey(k) + n * 86_400_000);

// ---- what the app tells the tracker, once a second
export type Tick = {
  now: number; book: string;
  /** the chapter, its length in words, and the reading line's place in it (words from its start) */
  ch: number; chWords: number; pos: number;
  /** the place in the whole book, in words, and the book's length */
  gpos: number; total: number;
  /** the reader is on screen, the window visible and in front */
  active: boolean; idleMs: number;
  world: boolean; sound: boolean; controlling: boolean; panels: boolean;
  /** the scene under the reading line, if there is one: "chapterKey:index" */
  scene: string | null;
};

export type Event = { kind: "goal" | "badge" | "streak" | "level"; id?: string; text: string };

export class Tracker {
  log: Log;
  book: BookStats;
  bookId = "";
  private lastNow = 0;
  private lastG = -1;
  private lastCh = -1;
  private lastPos = 0;
  private cur: Session | null = null;
  private streak = 0;
  private goalDay = "";
  private ticks = 0;
  private level = 1;
  private s: Store;
  constructor(s: Store) { this.s = s; this.log = loadLog(s); this.book = newBook(); this.level = levelOf(this.log.xp).level; }

  open(id: string) {
    this.save();
    this.bookId = id;
    this.book = id ? loadBook(this.s, id) : newBook();
    this.lastG = -1; this.lastCh = -1; this.cur = null; this.streak = 0;
  }
  save() { saveLog(this.s, this.log); if (this.bookId) saveBook(this.s, this.bookId, this.book); }
  setGoal(m: number) { this.log.goal = GOALS.includes(m) ? m : 15; this.save(); }

  tick(t: Tick): Event[] {
    const out: Event[] = [];
    const dt = this.lastNow ? Math.min(5, Math.max(0.2, (t.now - this.lastNow) / 1000)) : 1;
    const gap = this.lastNow ? t.now - this.lastNow : 0;
    this.lastNow = t.now;
    if (!t.active || t.idleMs > IDLE_MS || gap > GAP_MS) {
      // away or idle: the stretch is broken, the place is noted so the next step is not counted as a jump
      this.streak = 0;
      if (t.active) { this.lastG = t.gpos; this.lastCh = t.ch; this.lastPos = t.pos; }
      else this.lastG = -1;
      if (gap > GAP_MS) this.cur = null;
      return out;
    }
    const delta = this.lastG < 0 ? 0 : t.gpos - this.lastG;
    const jump = Math.abs(delta) > 60 * dt + 40;
    const steady = !jump && delta <= MAX_WPS * dt;
    const key = dayKey(t.now);
    const day = (this.log.days[key] ??= newDay());
    // a session: continues until a gap of ten minutes
    if (!this.cur || this.cur.book !== t.book) {
      this.cur = { t0: t.now, t1: t.now, secs: 0, words: 0, imm: 0, longest: 0, book: t.book, m: [] };
      this.log.sessions.push(this.cur);
      if (this.log.sessions.length > 300) this.log.sessions.splice(0, this.log.sessions.length - 300);
    }
    const ses = this.cur;
    const mi = Math.min(719, Math.floor((t.now - ses.t0) / 60_000));
    while (ses.m.length <= mi) ses.m.push([0, 0, 0]);

    const words = !jump && delta > 0 ? delta : 0;
    const back = !jump && delta < 0 ? -delta : 0;
    const world = t.world || t.controlling, focus = !t.panels;
    const score = (world ? 0.35 : 0) + (t.sound ? 0.2 : 0) + (steady ? 0.25 : 0) + (focus ? 0.2 : 0);
    if (jump) this.streak = 0; else this.streak += dt;
    ses.t1 = t.now; ses.secs += dt; ses.words += words; ses.imm += score * dt; ses.longest = Math.max(ses.longest, this.streak);
    const m = ses.m[mi]; m[0] += dt; m[1] += words; m[2] += score * dt;
    day.secs += dt; day.words += words; day.imm += score * dt; day.hours[new Date(t.now).getHours()] += dt;
    day.books[t.book] = (day.books[t.book] ?? 0) + dt;
    if (world) day.world += dt; if (t.sound) day.sound += dt; if (steady) day.steady += dt; if (focus) day.focus += dt;
    if (t.controlling) day.explore += dt;
    if (this.streak >= FLOW_SECS) day.flow += dt;
    this.log.xp += (dt / 60) * (0.5 + score);

    // the book: chapters, where you lingered, what you read and what you skimmed past
    const b = this.book;
    b.secs += dt; b.words += words; if (t.controlling) b.explore += dt;
    if (t.gpos > b.furthest) b.furthest = Math.min(t.gpos, t.total);
    const c = (b.ch[t.ch] ??= newChapter());
    c.secs += dt; c.words += words; c.back += back;
    if (t.chWords > 0) {
      const bk = (p: number) => Math.max(0, Math.min(BUCKETS - 1, Math.floor((p / t.chWords) * BUCKETS)));
      const here = bk(t.pos);
      if (jump || delta > MAX_WPS * dt) {
        // passed over: what lies between the old place and the new one was skimmed (if the old place was in this chapter)
        if (this.lastCh === t.ch && !jump) for (let i = bk(this.lastPos); i < here; i++) if (c.cov[i] < 1) c.cov[i] = 1;
        if (this.lastCh === t.ch && jump && t.pos > this.lastPos) for (let i = bk(this.lastPos) + 1; i < here; i++) if (c.cov[i] < 1) c.cov[i] = 1;
      } else { c.cov[here] = 2; c.dw[here] += dt; }
    }
    if (t.scene && steady && !jump && Object.keys(b.seen).length < 2000) b.seen[t.scene] = 1;
    this.lastG = t.gpos; this.lastCh = t.ch; this.lastPos = t.pos;

    // the goal, the level and the badges
    if (this.goalDay !== key && day.secs >= this.log.goal * 60) {
      this.goalDay = key;
      out.push({ kind: "goal", text: `Daily goal reached: ${this.log.goal} minutes` });
      const s = streakOf(this.log, key);
      if (s.current > 1) out.push({ kind: "streak", text: `${s.current} days in a row` });
    }
    const lv = levelOf(this.log.xp).level;
    if (lv > this.level) { this.level = lv; out.push({ kind: "level", text: `Level ${lv}` }); }
    if (++this.ticks % 10 === 0) out.push(...this.award(key));
    if (this.ticks % 15 === 0) this.save();
    return out;
  }

  /** Badges earned since the last check. */
  award(key = dayKey(Date.now())): Event[] {
    const out: Event[] = [];
    const ctx = { log: this.log, book: this.book, today: key, bookTotal: 0 };
    for (const bd of BADGES) {
      if (this.log.badges[bd.id]) continue;
      if (bd.test(ctx)) { this.log.badges[bd.id] = key; out.push({ kind: "badge", id: bd.id, text: `${bd.name}: ${bd.desc}` }); }
    }
    return out;
  }
}

// ---- levels, streaks
export function levelOf(xp: number): { level: number; into: number; need: number } {
  let level = 1, floor = 0, need = 20;
  while (xp >= floor + need) { floor += need; level++; need = Math.round(need * 1.35); }
  return { level, into: xp - floor, need };
}
/** Days in a row that met the goal, ending today (or yesterday, if today has not got there yet). */
export function streakOf(log: Log, today: string): { current: number; longest: number; atRisk: boolean; todayMet: boolean } {
  const met = (k: string) => (log.days[k]?.secs ?? 0) >= log.goal * 60;
  const todayMet = met(today);
  let cur = 0, k = todayMet ? today : addDays(today, -1);
  while (met(k)) { cur++; k = addDays(k, -1); }
  const keys = Object.keys(log.days).filter(met).sort();
  let longest = 0, run = 0, prev = "";
  for (const d of keys) { run = prev && addDays(prev, 1) === d ? run + 1 : 1; longest = Math.max(longest, run); prev = d; }
  return { current: cur, longest: Math.max(longest, cur), atRisk: cur > 0 && !todayMet, todayMet };
}

// ---- badges
type Ctx = { log: Log; book: BookStats; today: string; bookTotal: number };
const total = (l: Log, f: (d: Day) => number) => Object.values(l.days).reduce((a, d) => a + f(d), 0);
export type Badge = { id: string; name: string; desc: string; glyph: string; test: (c: Ctx) => boolean };
export const BADGES: Badge[] = [
  { id: "first", name: "First page", desc: "read for a minute", glyph: "◐", test: (c) => total(c.log, (d) => d.secs) >= 60 },
  { id: "hour", name: "An hour in", desc: "an hour of reading", glyph: "◑", test: (c) => total(c.log, (d) => d.secs) >= 3600 },
  { id: "ten", name: "Ten hours", desc: "ten hours of reading", glyph: "●", test: (c) => total(c.log, (d) => d.secs) >= 36000 },
  { id: "streak3", name: "Three days", desc: "met the goal three days running", glyph: "∴", test: (c) => streakOf(c.log, c.today).longest >= 3 },
  { id: "streak7", name: "A week", desc: "met the goal seven days running", glyph: "☷", test: (c) => streakOf(c.log, c.today).longest >= 7 },
  { id: "streak30", name: "A month", desc: "met the goal thirty days running", glyph: "☰", test: (c) => streakOf(c.log, c.today).longest >= 30 },
  { id: "flow", name: "In the flow", desc: "thirty minutes without a break", glyph: "≈", test: (c) => c.log.sessions.some((s) => s.longest >= 1800) },
  { id: "marathon", name: "Marathon", desc: "ninety minutes in one sitting", glyph: "▰", test: (c) => c.log.sessions.some((s) => s.secs >= 5400) },
  { id: "deep", name: "Deep dive", desc: "a twenty-minute sitting at 80% immersion", glyph: "◉", test: (c) => c.log.sessions.some((s) => s.secs >= 1200 && s.imm / s.secs >= 0.8) },
  { id: "night", name: "Night owl", desc: "ten minutes between midnight and four", glyph: "☾", test: (c) => Object.values(c.log.days).some((d) => d.hours.slice(0, 4).reduce((a, b) => a + b, 0) >= 600) },
  { id: "early", name: "Early bird", desc: "ten minutes between four and seven", glyph: "☀", test: (c) => Object.values(c.log.days).some((d) => d.hours.slice(4, 7).reduce((a, b) => a + b, 0) >= 600) },
  { id: "explorer", name: "Explorer", desc: "ten minutes walking about in the world", glyph: "✥", test: (c) => total(c.log, (d) => d.explore) >= 600 },
  { id: "sound", name: "With the music", desc: "an hour reading with sound on", glyph: "♪", test: (c) => total(c.log, (d) => d.sound) >= 3600 },
  { id: "finish", name: "Last page", desc: "reached the end of a book", glyph: "❦", test: (c) => c.book.furthest > 0 && c.bookTotal > 0 && c.book.furthest >= c.bookTotal * 0.98 },
];

// ---- summaries for the screen
export type Summary = {
  secs: number; words: number; days: number; wpm: number; sessions: number; avgSession: number; longestSession: number;
  today: { secs: number; goal: number; met: boolean };
  streak: ReturnType<typeof streakOf>; level: ReturnType<typeof levelOf>; xp: number;
  /** 26 weeks, oldest first, Monday to Sunday, each cell the minutes read (null after today) */
  calendar: { key: string; mins: number; goal: boolean }[][];
  weeks: { start: string; mins: number; wpm: number; imm: number }[];
  /** minutes this week so far, and in the same days of last week */
  thisWeek: number; lastWeek: number;
  /** minutes read by hour of day and by weekday (Monday first) */
  hours: number[]; weekdays: number[];
  bestHour: number; bestWeekday: number;
  daily: { key: string; mins: number; wpm: number; imm: number }[];
  imm: number; factors: { world: number; sound: number; steady: number; focus: number }; flow: number; explore: number;
  lastSession: Session | null;
  busiest: { key: string; mins: number } | null;
  books: { id: string; mins: number }[];
};
const mondayOf = (k: string) => { const d = new Date(fromKey(k)); const w = (d.getDay() + 6) % 7; return addDays(k, -w); };

export function summarize(log: Log, today: string): Summary {
  const days = Object.entries(log.days);
  const secs = days.reduce((a, [, d]) => a + d.secs, 0), words = days.reduce((a, [, d]) => a + d.words, 0);
  const imm = days.reduce((a, [, d]) => a + d.imm, 0);
  const fac = (f: (d: Day) => number) => (secs ? days.reduce((a, [, d]) => a + f(d), 0) / secs : 0);
  const ss = log.sessions.filter((s) => s.secs >= 30);
  const calStart = addDays(mondayOf(today), -25 * 7);
  const calendar: Summary["calendar"] = [];
  for (let w = 0; w < 26; w++) {
    const col: Summary["calendar"][number] = [];
    for (let i = 0; i < 7; i++) {
      const key = addDays(calStart, w * 7 + i);
      const s = log.days[key]?.secs ?? 0;
      col.push({ key, mins: key > today ? -1 : s / 60, goal: s >= log.goal * 60 });
    }
    calendar.push(col);
  }
  const weeks: Summary["weeks"] = [];
  for (let w = 11; w >= 0; w--) {
    const start = addDays(mondayOf(today), -w * 7);
    let s = 0, wd = 0, im = 0;
    for (let i = 0; i < 7; i++) { const d = log.days[addDays(start, i)]; if (d) { s += d.secs; wd += d.words; im += d.imm; } }
    weeks.push({ start, mins: s / 60, wpm: s > 60 ? (wd / s) * 60 : 0, imm: s > 0 ? im / s : 0 });
  }
  const hours = Array(24).fill(0), weekdays = Array(7).fill(0);
  for (const [k, d] of days) { d.hours.forEach((h, i) => (hours[i] += h / 60)); weekdays[(new Date(fromKey(k)).getDay() + 6) % 7] += d.secs / 60; }
  const daily: Summary["daily"] = [];
  for (let i = 29; i >= 0; i--) { const key = addDays(today, -i); const d = log.days[key]; daily.push({ key, mins: d ? d.secs / 60 : 0, wpm: d && d.secs > 60 ? (d.words / d.secs) * 60 : 0, imm: d && d.secs > 0 ? d.imm / d.secs : 0 }); }
  const best = days.reduce<[string, number] | null>((a, [k, d]) => (!a || d.secs > a[1] ? [k, d.secs] : a), null);
  const byBook: Record<string, number> = {};
  for (const [, d] of days) for (const [b, s] of Object.entries(d.books)) byBook[b] = (byBook[b] ?? 0) + s;
  const argmax = (a: number[]) => a.reduce((bi, v, i) => (v > a[bi] ? i : bi), 0);
  const dow = (new Date(fromKey(today)).getDay() + 6) % 7; // the same days of last week, so a week half over is not compared with a whole one
  let lastSame = 0;
  for (let i = 0; i <= dow; i++) lastSame += (log.days[addDays(weeks[10].start, i)]?.secs ?? 0) / 60;
  return {
    secs, words, days: days.filter(([, d]) => d.secs >= 60).length, wpm: secs > 60 ? (words / secs) * 60 : 0,
    sessions: ss.length, avgSession: ss.length ? ss.reduce((a, s) => a + s.secs, 0) / ss.length : 0, longestSession: ss.reduce((a, s) => Math.max(a, s.secs), 0),
    today: { secs: log.days[today]?.secs ?? 0, goal: log.goal, met: (log.days[today]?.secs ?? 0) >= log.goal * 60 },
    streak: streakOf(log, today), level: levelOf(log.xp), xp: log.xp,
    calendar, weeks, thisWeek: weeks[11].mins, lastWeek: lastSame,
    hours, weekdays, bestHour: argmax(hours), bestWeekday: argmax(weekdays), daily,
    imm: secs ? imm / secs : 0, factors: { world: fac((d) => d.world), sound: fac((d) => d.sound), steady: fac((d) => d.steady), focus: fac((d) => d.focus) },
    flow: secs ? days.reduce((a, [, d]) => a + d.flow, 0) / secs : 0, explore: days.reduce((a, [, d]) => a + d.explore, 0),
    lastSession: ss.length ? ss[ss.length - 1] : null,
    busiest: best ? { key: best[0], mins: best[1] / 60 } : null,
    books: Object.entries(byBook).map(([id, s]) => ({ id, mins: s / 60 })).sort((a, b) => b.mins - a.mins),
  };
}

/** One book: how much of it was read, skimmed and left; pace by chapter; where you lingered. */
export type BookSummary = {
  read: number; skimmed: number; unread: number; furthest: number; chapters: { idx: number; read: number; skimmed: number; wpm: number; secs: number; cov: number[]; dw: number[] }[];
  scenesSeen: number; explore: number; secs: number; wpm: number; reread: number;
};
export function summarizeBook(b: BookStats, chapterCount: number, totalWords: number): BookSummary {
  const chapters: BookSummary["chapters"] = [];
  let r = 0, k = 0;
  for (let i = 0; i < chapterCount; i++) {
    const c = b.ch[i];
    const read = c ? c.cov.filter((v) => v === 2).length / BUCKETS : 0, sk = c ? c.cov.filter((v) => v === 1).length / BUCKETS : 0;
    r += read; k += sk;
    chapters.push({ idx: i, read, skimmed: sk, wpm: c && c.secs > 30 ? (c.words / c.secs) * 60 : 0, secs: c?.secs ?? 0, cov: c?.cov ?? Array(BUCKETS).fill(0), dw: c?.dw ?? Array(BUCKETS).fill(0) });
  }
  const n = Math.max(1, chapterCount);
  return {
    read: r / n, skimmed: k / n, unread: Math.max(0, 1 - r / n - k / n), furthest: totalWords ? Math.min(1, b.furthest / totalWords) : 0, chapters,
    scenesSeen: Object.keys(b.seen).length, explore: b.explore, secs: b.secs, wpm: b.secs > 60 ? (b.words / b.secs) * 60 : 0,
    reread: Object.values(b.ch).reduce((a, c) => a + c.back, 0),
  };
}

/** A dated, made-up history for trying the screen (development only). */
export function sampleLog(today: string, seed = 7): Log {
  let s = seed; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const log = newLog();
  for (let i = 150; i >= 0; i--) {
    const key = addDays(today, -i);
    const dow = (new Date(fromKey(key)).getDay() + 6) % 7;
    const p = (dow >= 5 ? 0.78 : 0.55) * (i < 30 ? 1.2 : 0.8);
    if (rnd() > p) continue;
    const d = newDay();
    const evening = rnd() < 0.7;
    const mins = Math.round((evening ? 25 : 12) + rnd() * 40);
    const secs = mins * 60;
    d.secs = secs; d.words = Math.round((secs / 60) * (210 + rnd() * 70)); d.imm = secs * (0.55 + rnd() * 0.35);
    d.world = secs * (0.7 + rnd() * 0.25); d.sound = secs * (0.2 + rnd() * 0.6); d.steady = secs * (0.85 + rnd() * 0.12); d.focus = secs * (0.8 + rnd() * 0.18);
    d.flow = secs * Math.max(0, rnd() - 0.2); d.explore = rnd() < 0.3 ? rnd() * 300 : 0;
    const h0 = evening ? 20 + Math.floor(rnd() * 3) : 7 + Math.floor(rnd() * 3);
    for (let m = 0; m < mins; m++) d.hours[(h0 + Math.floor((m + rnd() * 20) / 60)) % 24] += 60;
    d.books = { sample: secs };
    log.days[key] = d;
  }
  const mm: [number, number, number][] = [];
  for (let m = 0; m < 42; m++) { const a = m % 17 === 16 ? 20 : 60; mm.push([a, a * 3.6, a * (0.45 + 0.4 * Math.abs(Math.sin(m / 5)))]); }
  log.sessions.push({ t0: Date.now() - 45 * 60_000, t1: Date.now(), secs: mm.reduce((a, x) => a + x[0], 0), words: mm.reduce((a, x) => a + x[1], 0), imm: mm.reduce((a, x) => a + x[2], 0), longest: 1380, book: "sample", m: mm });
  log.xp = 410;
  for (const id of ["first", "hour", "ten", "streak3", "flow", "night", "sound"]) log.badges[id] = addDays(today, -Math.floor(rnd() * 90));
  return log;
}
export function sampleBook(chapters: number, seed = 3): BookStats {
  let s = seed; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const b = newBook();
  const reach = Math.floor(chapters * 0.72);
  for (let i = 0; i <= reach; i++) {
    const c = newChapter();
    const stop = i === reach ? Math.floor(rnd() * 70) : BUCKETS;
    for (let j = 0; j < stop; j++) {
      c.cov[j] = rnd() < 0.12 ? 1 : 2;
      c.dw[j] = c.cov[j] === 2 ? Math.round(2 + rnd() * 8 + (rnd() < 0.06 ? 25 : 0)) : 0;
    }
    c.secs = c.dw.reduce((a, v) => a + v, 0); c.words = Math.round((c.secs / 60) * (180 + rnd() * 100)); c.back = Math.round(rnd() * 90);
    b.ch[i] = c; b.secs += c.secs; b.words += c.words;
  }
  for (let i = 0; i < 38; i++) b.seen[`s:${i}`] = 1;
  b.explore = 410; b.furthest = Math.round(b.words * 1.1);
  return b;
}
