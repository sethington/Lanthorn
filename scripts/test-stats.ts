// Checks the reading statistics: pace, depth, immersion, the goal, the streak, the badges. Run: npm run test:stats
import { Tracker, summarize, summarizeBook, streakOf, levelOf, dayKey, addDays, newLog, newDay, sampleLog, type Store, type Tick } from "../src/lib/stats.ts";

let failed = 0;
const ok = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "  ok " : "  FAIL"} ${name}${detail ? `  (${detail})` : ""}`); if (!cond) failed++; };
const mem = (): Store => { const m = new Map<string, string>(); return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v) }; };

const T0 = new Date(2026, 10, 20, 21, 0, 0).getTime();
const base = (o: Partial<Tick>): Tick => ({ now: T0, book: "b", ch: 0, chWords: 1000, pos: 0, gpos: 0, total: 3000, active: true, idleMs: 0, world: true, sound: true, controlling: false, panels: false, scene: null, ...o });

// reading steadily at 240 words a minute (4 a second) for ten minutes
{
  const s = mem(); const t = new Tracker(s); t.open("b");
  for (let i = 0; i < 600; i++) t.tick(base({ now: T0 + i * 1000, pos: i * 4, gpos: i * 4, scene: `k:${Math.floor(i / 100)}` }));
  const sum = summarize(t.log, dayKey(T0));
  ok("ten minutes counted", Math.abs(sum.secs - 600) < 2, String(sum.secs));
  ok("pace is about 240 wpm", Math.abs(sum.wpm - 240) < 8, sum.wpm.toFixed(0));
  ok("immersion is full with the world, sound, steady reading and nothing open", sum.imm > 0.97, sum.imm.toFixed(2));
  ok("flow after five minutes", sum.flow > 0.4, sum.flow.toFixed(2));
  const b = summarizeBook(t.book, 3, 3000);
  ok("the first chapter is read through", b.chapters[0].read > 0.95, b.chapters[0].read.toFixed(2));
  ok("scenes seen are counted", b.scenesSeen === 6, String(b.scenesSeen));
  ok("a session of ten minutes", sum.sessions === 1 && sum.lastSession!.m.length === 10);
  t.save();
  const t2 = new Tracker(s);
  ok("it is kept and loaded again", Math.abs(summarize(t2.log, dayKey(T0)).secs - 600) < 2);
}
// skipping: a jump forward leaves the middle unread, and a fast scroll is skimmed
{
  const t = new Tracker(mem()); t.open("b");
  for (let i = 0; i < 20; i++) t.tick(base({ now: T0 + i * 1000, pos: i * 4, gpos: i * 4 }));
  for (let i = 20; i < 30; i++) t.tick(base({ now: T0 + i * 1000, pos: 500 + i * 4, gpos: 500 + i * 4 }));
  const c = summarizeBook(t.book, 3, 3000).chapters[0];
  ok("the part jumped over is skimmed, not read", c.cov[30] === 1 && c.cov[10] === 1, c.cov.slice(0, 60).join(""));
  ok("what was read is", c.cov[1] === 2 && c.cov[59] === 2);
  ok("the jump is not counted as words read", t.log.days[dayKey(T0)].words < 200);
  const day = t.log.days[dayKey(T0)];
  ok("a jump breaks the stretch", day.flow === 0);
}
// a fast scroll over words is skimmed
{
  const t = new Tracker(mem()); t.open("b");
  for (let i = 0; i < 10; i++) t.tick(base({ now: T0 + i * 1000, pos: i * 30, gpos: i * 30 }));
  const c = summarizeBook(t.book, 3, 3000).chapters[0];
  ok("fast scrolling is skimmed", c.skimmed > 0.1 && c.read < 0.05, `read ${c.read} skimmed ${c.skimmed}`);
}
// idle, hidden and away are not counted
{
  const t = new Tracker(mem()); t.open("b");
  for (let i = 0; i < 30; i++) t.tick(base({ now: T0 + i * 1000, pos: i * 4, gpos: i * 4 }));
  for (let i = 30; i < 90; i++) t.tick(base({ now: T0 + i * 1000, pos: 120, gpos: 120, idleMs: 40_000 }));
  for (let i = 90; i < 150; i++) t.tick(base({ now: T0 + i * 1000, pos: 120, gpos: 120, active: false }));
  ok("only the thirty seconds of reading", Math.abs(summarize(t.log, dayKey(T0)).secs - 30) < 2);
}
// immersion without the world or sound is lower, with panels open lower still
{
  const t = new Tracker(mem()); t.open("b");
  for (let i = 0; i < 100; i++) t.tick(base({ now: T0 + i * 1000, pos: i * 4, gpos: i * 4, world: false, sound: false, panels: true }));
  const s = summarize(t.log, dayKey(T0));
  ok("steady reading alone is a quarter immersed", Math.abs(s.imm - 0.25) < 0.03, s.imm.toFixed(2));
}
// the goal, the streak and the badges
{
  const s = mem(); const t = new Tracker(s); t.open("b");
  const events: string[] = [];
  for (let d = 0; d < 7; d++) {
    const t0 = T0 + d * 86_400_000;
    for (let i = 0; i < 16 * 60; i++) for (const e of t.tick(base({ now: t0 + i * 1000, pos: i % 900, gpos: i % 900 }))) events.push(e.kind + ":" + e.text);
    t.tick(base({ now: t0 + 20 * 3600_000, active: false })); // (the night passes)
  }
  const today = dayKey(T0 + 6 * 86_400_000);
  const st = streakOf(t.log, today);
  ok("seven days at fifteen minutes is a streak of seven", st.current === 7 && st.longest === 7, JSON.stringify(st));
  ok("the goal was announced", events.filter((e) => e.startsWith("goal")).length >= 7, String(events.filter((e) => e.startsWith("goal")).length));
  ok("badges: first, three days, a week", ["first", "streak3", "streak7"].every((id) => t.log.badges[id]), Object.keys(t.log.badges).join());
  ok("a month is not yet", !t.log.badges.streak30);
  ok("a night owl is not made by reading at nine", !t.log.badges.night);
  ok("the calendar has 26 weeks of 7", summarize(t.log, today).calendar.length === 26 && summarize(t.log, today).calendar[0].length === 7);
  ok("the best hour is nine", summarize(t.log, today).bestHour === 21 || summarize(t.log, today).bestHour === 22);
  ok("the streak is at risk the day after", streakOf(t.log, addDays(today, 1)).atRisk === true && streakOf(t.log, addDays(today, 1)).current === 7);
  ok("and gone two days after", streakOf(t.log, addDays(today, 2)).current === 0);
}
ok("levels rise", levelOf(0).level === 1 && levelOf(25).level === 2 && levelOf(5000).level > 5);
{ const l = sampleLog("2026-11-20"); const s = summarize(l, "2026-11-20"); ok("the sample log summarises", s.secs > 0 && s.weeks.length === 12 && s.streak.longest >= 1); }
{ const e = summarize(newLog(), "2026-11-20"); ok("an empty log summarises", e.secs === 0 && e.wpm === 0 && e.sessions === 0); }
if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log("\nall checks passed");
