// The writer's scene breakdown: a document's chapters as a row of scene cards (place, time, mood, who is there, how long), made by the
// same analysis the reader uses and kept in the same cache, so a chapter broken down here is already read ahead when it is opened to read
// (and one already read costs nothing here). A chapter whose words have changed since is shown as not yet broken down.
import { api } from "./api";
import { docToBook } from "./markdown";
import { PROMPT_VERSION, SYSTEM, buildUser, endState, extractJson, validateChunk, type Bible, type Scene } from "./scene";
import { hashStr, splitSentences, type Sentence } from "./text";
import { applyWriter, fixedBible, makePlan, promptFor } from "./writer";

const CHUNK = 40; // (as the reader's analysis: the cache keys only match if the passages are cut the same way)

export type Card = {
  n: number;
  /** first words of the scene's first sentence, to find it in the document */
  find: string;
  place: string;
  interior: boolean;
  time: string;
  weather: string;
  mood: string;
  who: string[];
  /** what happens, in a few words */
  gist: string;
  words: number;
  /** how much of it is speech, 0..1 */
  talk: number;
  /** colours for the card's band (the scene's sky or room) */
  band: string[];
  visual: boolean;
  /** how restless and how dark the passage feels, 0..1 (the reader's tone): the chapter's mood line is drawn from these */
  energy: number;
  dark: number;
  /** things a writer may want to look at here (worked out from the cards, no model call): a short label and a sentence saying why */
  flags: { label: string; tip: string; /** set on "last of …": the flag is dropped if this person is in a later chapter */ who?: string }[];
};
export type ChapterCards = { idx: number; title: string; key: string; nsent: number; words: number; state: "none" | "done" | "running" | "error"; done: number; total: number; err: string; cards: Card[]; /** the cards are from before the chapter was last edited */ stale?: boolean };

const wordsIn = (s: string) => (s.match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g) ?? []).length;
const nice = (id: string) => id.replace(/_/g, " ");

/** Notes for the writer, from the cards alone. They are prompts to look, not faults: each says what was counted. */
export function flagCards(cards: Card[]): void {
  for (const c of cards) c.flags = [];
  if (cards.length < 2) return;
  const sorted = cards.map((c) => c.words).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  let quiet = 0, told = false;
  cards.forEach((c, i) => {
    // a scene far longer than the chapter's others
    if (cards.length >= 3 && c.words >= 400 && c.words > median * 2.5) c.flags.push({ label: "long scene", tip: `${c.words.toLocaleString()} words; the chapter's scenes are usually about ${median.toLocaleString()}.` });
    // a long run with nobody speaking (said once, where it passes 600 words)
    if (c.talk < 0.05) { quiet += c.words; if (quiet >= 600 && !told) { told = true; c.flags.push({ label: `no speech for ${Math.round(quiet / 50) * 50} words`, tip: `Nobody has spoken for about ${quiet.toLocaleString()} words by the end of this scene.` }); } }
    else { quiet = 0; told = false; }
    // nearly all speech, at length
    if (c.talk >= 0.85 && c.words >= 300) c.flags.push({ label: "all speech", tip: `${Math.round(c.talk * 100)}% of this scene's ${c.words.toLocaleString()} words are speech: little says where people are or what they do.` });
    // the mood has not moved for four scenes
    if (i >= 3) {
      const run = cards.slice(i - 3, i + 1), before = cards.slice(Math.max(0, i - 4), i);
      const flat = (r: Card[]) => r.length === 4 && Math.max(...r.map((x) => x.energy)) - Math.min(...r.map((x) => x.energy)) < 0.1 && Math.max(...r.map((x) => x.dark)) - Math.min(...r.map((x) => x.dark)) < 0.1;
      if (flat(run) && !(i >= 4 && flat(before))) c.flags.push({ label: "mood level for 4 scenes", tip: "The last four scenes are about as restless and as dark as each other." });
    }
  });
  // someone who was in two or more scenes and is then gone for the last three or more
  const seen = new Map<string, number[]>();
  cards.forEach((c, i) => c.who.forEach((w) => seen.set(w, [...(seen.get(w) ?? []), i])));
  for (const [w, at] of seen) {
    const last = at[at.length - 1], after = cards.length - 1 - last;
    if (at.length >= 2 && after >= 3) cards[last].flags.push({ label: `last of ${w}`, tip: `${w} is in ${at.length} scenes up to here and in none of the ${after} after it in this chapter, nor in any later chapter broken down so far.`, who: w });
  }
}

function cardsOf(scenes: Scene[], sents: Sentence[]): Card[] {
  const cards = cardsRaw(scenes, sents);
  flagCards(cards);
  return cards;
}
function cardsRaw(scenes: Scene[], sents: Sentence[]): Card[] {
  return scenes.map((s, n) => {
    const mine = sents.filter((x) => x.id >= s.from && x.id <= s.to);
    const words = mine.reduce((a, x) => a + wordsIn(x.text), 0);
    const spoken = new Set((s.lines ?? []).filter((l) => l.kind === "dialogue").map((l) => l.at));
    const first = mine[0]?.text.trim() ?? "";
    const band = s.tone?.sky?.slice(0, 3) ?? (s.tone?.room ? [s.tone.room[0], s.tone.room[1]] : s.interior ? ["#2a2418", "#c9a05c"] : ["#275390", "#79a9d8", "#f0cc97"]);
    return {
      n: n + 1,
      find: mine.slice(0, 3).map((x) => x.text.trim()).join(" ").slice(0, 80), // (more than the first sentence: it may be one word, “Well!”)
      place: nice(s.location),
      interior: s.interior,
      time: s.time.start === s.time.end ? s.time.start : `${s.time.start} → ${s.time.end}`,
      weather: s.weather,
      mood: s.mood,
      who: [...new Set(s.subjects.map((x) => nice(x.ref)))].slice(0, 5),
      gist: (s.beats?.[0]?.action || first).replace(/\s+/g, " ").slice(0, 90),
      words,
      talk: mine.length ? spoken.size / mine.length : 0,
      band,
      visual: s.visual,
      energy: Math.max(0, Math.min(1, s.tone?.energy ?? 0.3)),
      dark: Math.max(0, Math.min(1, s.tone?.dark ?? (s.interior ? 0.5 : 0.2))),
      flags: [],
    };
  });
}

type Part = { idx: number; title: string; key: string; sents: Sentence[]; paras: Sentence[][]; directives: any[] | undefined };
function partsOf(src: string, id: string): { title: string; author: string; parts: Part[] } {
  const b = docToBook(src, id);
  return {
    title: b.title, author: b.author ?? "",
    parts: b.chapters.map((ch, idx) => {
      const sents = splitSentences(ch.paragraphs);
      const paras: Sentence[][] = ch.paragraphs.map(() => []);
      sents.forEach((s) => paras[s.para].push(s));
      return { idx, title: ch.title, key: hashStr(ch.text + (ch.directives?.length ? JSON.stringify(ch.directives) : "")), sents, paras, directives: ch.directives };
    }),
  };
}

/** What is already known about each chapter (no model call): the cards of those analysed before, an empty row for the rest. */
const LAST = (id: string) => `lanthorn:strip:${id}`;
const lastKeys = (id: string): Record<string, string> => { try { return JSON.parse(localStorage.getItem(LAST(id)) || "{}"); } catch { return {}; } };
const rememberKey = (id: string, title: string, key: string) => { try { localStorage.setItem(LAST(id), JSON.stringify({ ...lastKeys(id), [title]: key })); } catch { /* optional */ } };

export async function breakdownCached(src: string, id: string): Promise<ChapterCards[]> {
  const last = lastKeys(id);
  const { parts } = partsOf(src, id);
  const out: ChapterCards[] = [];
  for (const p of parts) {
    const row: ChapterCards = { idx: p.idx, title: p.title, key: p.key, nsent: p.sents.length, words: p.sents.reduce((a, x) => a + wordsIn(x.text), 0), state: "none", done: 0, total: Math.ceil(p.sents.length / CHUNK), err: "", cards: [] };
    try {
      const raw = await api.cacheGet("book", `${p.key}-${PROMPT_VERSION}`);
      if (raw) { row.cards = cardsOf(JSON.parse(raw).scenes as Scene[], p.sents); row.state = "done"; row.done = row.total; rememberKey(id, p.title, p.key); }
      else if (last[p.title]) {
        // edited since it was broken down: the cards from before stay (dimmed) until the writer asks again, so a changed word does not empty the row
        const old = await api.cacheGet("book", `${last[p.title]}-${PROMPT_VERSION}`);
        if (old) { row.cards = cardsOf(JSON.parse(old).scenes as Scene[], p.sents); row.stale = true; }
      }
    } catch { /* not in the app, or a corrupt entry: shown as not broken down */ }
    out.push(row);
  }
  return out;
}

/** Break one chapter down with the model (passage by passage, each kept as it comes back). `row` is updated in place as it goes. */
export async function breakdownChapter(src: string, id: string, row: ChapterCards, live: () => boolean): Promise<void> {
  const { title, author, parts } = partsOf(src, id);
  const p = parts.find((x) => x.key === row.key);
  if (!p || !p.sents.length) { row.state = "error"; row.err = "This chapter has changed: look again."; return; }
  row.state = "running"; row.err = ""; row.done = 0; row.stale = false; row.cards = [];
  const plan = makePlan(p.directives, (at) => { for (let k = at; k < p.paras.length; k++) { const s0 = p.paras[k][0]; if (s0) return s0.id; } return (p.sents[p.sents.length - 1]?.id ?? 0) + 1; });
  let b: Bible = fixedBible(plan);
  let prevEnd: string | null = null;
  const local: Scene[] = [];
  try {
    for (let i = 0; i < row.total; i++) {
      const slice = p.sents.slice(i * CHUNK, (i + 1) * CHUNK);
      let chunk;
      for (let attempt = 0; ; attempt++) {
        try {
          const user = buildUser(b, prevEnd, slice, promptFor(plan, slice[0].id, slice[slice.length - 1].id), [title, author].filter(Boolean).join(", by ").slice(0, 120));
          const ckey = `${p.key}-${PROMPT_VERSION}-${hashStr(user)}`;
          let text: string | null = null;
          if (attempt === 0) { try { const raw = await api.cacheGet("analysis", ckey); text = raw ? (JSON.parse(raw).text as string) : null; } catch { /* none */ } }
          if (!text) text = (await api.llmComplete("scene", SYSTEM, user, "low")).text; // (the writer is waiting on it)
          chunk = validateChunk(extractJson(text), slice[0].id, slice[slice.length - 1].id, b);
          api.cachePut("analysis", ckey, JSON.stringify({ text })).catch(() => {});
          break;
        } catch (e) {
          if (attempt >= 1 || !/JSON|scene|range/.test(String(e))) throw e;
        }
      }
      if (!live()) return;
      applyWriter(chunk.scenes, chunk.bible, plan);
      b = chunk.bible;
      chunk.scenes.forEach((sc, k) => (sc.id = `s${local.length + k + 1}`));
      local.push(...chunk.scenes);
      prevEnd = endState(chunk.scenes[chunk.scenes.length - 1]);
      row.cards = cardsOf(local, p.sents);
      row.done = i + 1;
    }
    api.cachePut("book", `${p.key}-${PROMPT_VERSION}`, JSON.stringify({ scenes: local, bible: b })).catch(() => {});
    row.state = "done";
    row.stale = false;
    rememberKey(id, p.title, p.key);
  } catch (e) {
    row.state = "error";
    row.err = e instanceof Error ? e.message : String(e);
  }
}

/** Where a card's scene starts in the document's source: the offset of its first words at or after `from` (markup inside them is allowed for). */
export function findCard(src: string, card: Card, from = 0): number {
  // by its words alone: the reader's text has had its quotes and dashes set as type, which the source has not
  const words = card.find.match(/[A-Za-z0-9]+/g) ?? [];
  for (const n of [7, 5, 3]) {
    if (!words.length) return -1;
    const re = new RegExp("\\b" + words.slice(0, n).join("[^A-Za-z0-9]+") + "\\b");
    const m = re.exec(src.slice(from));
    if (m) return from + m.index;
  }
  return -1;
}
