<script setup lang="ts">
// Your reading, drawn: a calendar and trends over every book, and for the open book its pace, depth and immersion. Counted by lib/stats.ts.
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { BADGES, BUCKETS, FLOW_SECS, GOALS, dayKey, summarize, summarizeBook, type Tracker } from "./lib/stats";

const props = defineProps<{ tracker: Tracker; bookId: string; bookTitle: string; chapters: string[]; totalWords: number }>();
const emit = defineEmits<{ (e: "close"): void }>();

const TABS = ["Overview", "Pace", "Depth", "Immersion", "Badges"] as const;
const tab = ref<(typeof TABS)[number]>("Overview");
const rev = ref(0);
let timer = 0;
onMounted(() => { timer = window.setInterval(() => rev.value++, 5000); window.addEventListener("keydown", onKey); });
onBeforeUnmount(() => { clearInterval(timer); window.removeEventListener("keydown", onKey); props.tracker.save(); });
function onKey(e: KeyboardEvent) { if (e.key === "Escape") emit("close"); }

const today = computed(() => (rev.value, dayKey(Date.now())));
const sum = computed(() => (rev.value, summarize(props.tracker.log, today.value)));
const book = computed(() => (rev.value, summarizeBook(props.tracker.book, props.chapters.length, props.totalWords)));
const empty = computed(() => sum.value.secs < 30);
function setGoal(e: Event) { props.tracker.setGoal(Number((e.target as HTMLSelectElement).value)); rev.value++; }

// ---- small helpers
const fmtMins = (m: number) => (m < 1 ? `${Math.round(m * 60)} s` : m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`);
const fmtSecs = (s: number) => fmtMins(s / 60);
const pct = (v: number) => `${Math.round(v * 100)}%`;
const hourName = (h: number) => (h === 0 ? "12 am" : h < 12 ? `${h} am` : h === 12 ? "12 pm" : `${h - 12} pm`);
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dateLabel = (k: string) => { const [y, m, d] = k.split("-").map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };
const heat = (mins: number) => {
  if (mins < 0) return "transparent";
  if (mins < 1) return "var(--cell0)";
  const g = sum.value.today.goal;
  return `rgba(201,165,74,${mins < g * 0.5 ? 0.28 : mins < g ? 0.5 : mins < g * 2 ? 0.78 : 1})`;
};
const ring = (v: number, r: number) => { const c = 2 * Math.PI * r; return { dasharray: `${Math.max(0, Math.min(1, v)) * c} ${c}` }; };

// ---- overview
const monthTicks = computed(() => {
  const out: { x: number; label: string }[] = [];
  let last = -1;
  sum.value.calendar.forEach((col, i) => { const m = Number(col[0].key.split("-")[1]) - 1; if (m !== last) { out.push({ x: i, label: MONTHS[m] }); last = m; } });
  return out.filter((t, i, a) => i === 0 ? a[1] ? a[1].x - t.x >= 3 : true : true);
});
const weekMax = computed(() => Math.max(60, ...sum.value.weeks.map((w) => w.mins)));
const weekDelta = computed(() => { const { thisWeek: a, lastWeek: b } = sum.value; return b < 1 ? (a > 0 ? 1 : 0) : (a - b) / b; });
const bestLine = computed(() => {
  const s = sum.value;
  if (s.secs < 600) return "";
  return `You read most on ${DAYS[s.bestWeekday]}s, and most around ${hourName(s.bestHour)}.`;
});
const hourMax = computed(() => Math.max(1, ...sum.value.hours));
const dayMax = computed(() => Math.max(1, ...sum.value.weekdays));
const last7 = computed(() => { const out: { key: string; met: boolean; mins: number }[] = []; const s = props.tracker.log; for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); const k = dayKey(d.getTime()); out.push({ key: k, mins: (s.days[k]?.secs ?? 0) / 60, met: (s.days[k]?.secs ?? 0) >= s.goal * 60 }); } return out; });

// ---- pace
const paceDays = computed(() => sum.value.daily.map((d) => d.wpm));
const paceMax = computed(() => Math.max(100, ...paceDays.value, ...book.value.chapters.map((c) => c.wpm)) * 1.1);
const paceAvg = computed(() => sum.value.wpm);
const paceSeries = computed(() => { // a seven-day average, so a quiet day does not drop the line to zero
  const d = sum.value.daily; return d.map((_, i) => { const w = d.slice(Math.max(0, i - 6), i + 1).filter((x) => x.wpm > 0); return w.length ? w.reduce((a, x) => a + x.wpm, 0) / w.length : 0; });
});
const paceLine = computed(() => { // a line through the days with reading; a gap where there was none
  let d = "", pen = false;
  paceSeries.value.forEach((v, i) => { if (!v) { pen = false; return; } d += `${pen ? "L" : "M"}${(34 + (i / 29) * 678).toFixed(1)},${(150 - (v / paceMax.value) * 130).toFixed(1)} `; pen = true; });
  return d;
});
const paceNote = computed(() => {
  const w = sum.value.wpm;
  if (!w) return "";
  return `A page of 250 words every ${fmtMins(250 / w)}. A novel of 80,000 words takes you about ${fmtMins(80000 / w)}.`;
});
const sessionBars = computed(() => (props.tracker.log.sessions.filter((s) => s.secs >= 120).slice(-24)).map((s) => ({ wpm: (s.words / s.secs) * 60, mins: s.secs / 60, t: s.t0 })));
const chapterPace = computed(() => book.value.chapters.filter((c) => c.secs > 20));
const linger = computed(() => book.value.chapters.filter((c) => c.secs > 20).map((c) => { // where, in each chapter, you stayed longer than the words warrant
  const tot = c.dw.reduce((a, v) => a + v, 0) || 1, mean = tot / BUCKETS;
  return { idx: c.idx, cells: c.dw.map((v, i) => ({ v, slow: v > mean * 2.2, none: c.cov[i] === 0 })) };
}));
const timeToFinish = computed(() => {
  const b = book.value, w = sum.value.wpm;
  if (!w || !props.totalWords) return "";
  const left = props.totalWords * (1 - b.furthest);
  return left < 1 ? "" : fmtMins(left / w);
});

// ---- immersion
const immNow = computed(() => sum.value.imm);
const factors = computed(() => [
  { k: "The world on screen", v: sum.value.factors.world, hint: "the picture was up while you read" },
  { k: "Sound on", v: sum.value.factors.sound, hint: "the soundtrack was playing" },
  { k: "Steady reading", v: sum.value.factors.steady, hint: "a reading pace, with no skipping about" },
  { k: "Nothing in the way", v: sum.value.factors.focus, hint: "no panel open over the page" },
]);
const strip = computed(() => { const s = sum.value.lastSession; return s ? s.m.map((m) => ({ mins: m[0] / 60, imm: m[0] > 0 ? m[2] / m[0] : 0, wpm: m[0] > 0 ? (m[1] / m[0]) * 60 : 0 })) : []; });
const immLabel = (v: number) => (v >= 0.85 ? "Deeply immersed" : v >= 0.65 ? "Absorbed" : v >= 0.45 ? "Engaged" : v > 0 ? "Light reading" : "");
const immColor = (v: number) => `rgba(201,165,74,${(0.2 + 0.8 * v).toFixed(2)})`;
const immDays = computed(() => sum.value.daily.map((d) => d.imm));

// ---- depth
const donut = computed(() => { const b = book.value, c = 2 * Math.PI * 52; return [{ v: b.read, color: "#c9a54a", off: 0 }, { v: b.skimmed, color: "#6f6a8c", off: b.read }, { v: b.unread, color: "#23262d", off: b.read + b.skimmed }].map((s) => ({ ...s, dash: `${s.v * c} ${c}`, offset: -s.off * c })); });
const titleOf = (i: number) => props.chapters[i] || `Chapter ${i + 1}`;
const bookMins = computed(() => (sum.value.books.find((b) => b.id === props.bookId)?.mins ?? 0));
</script>

<template>
  <div class="stats" @click.self="emit('close')">
    <div class="sheet">
      <header>
        <div>
          <h1>Your reading</h1>
          <p v-if="!empty" class="sub">{{ fmtSecs(sum.secs) }} over {{ sum.days }} {{ sum.days === 1 ? "day" : "days" }} · {{ sum.words.toLocaleString() }} words<template v-if="sum.books.length > 1"> · {{ sum.books.length }} books</template></p>
          <p v-else class="sub">Read for a minute or two and this fills in.</p>
        </div>
        <nav>
          <button v-for="t in TABS" :key="t" :class="{ on: tab === t }" @click="tab = t">{{ t }}</button>
        </nav>
        <button class="x" title="Close (Esc)" @click="emit('close')">✕</button>
      </header>

      <!-- ============ Overview -->
      <section v-if="tab === 'Overview'" class="body">
        <div class="hero">
          <div class="card ringcard">
            <svg viewBox="0 0 120 120" class="bigring" role="img" :aria-label="`${fmtSecs(sum.today.secs)} read today of ${sum.today.goal} minutes`">
              <circle cx="60" cy="60" r="50" class="track" />
              <circle cx="60" cy="60" r="50" class="arc" :class="{ met: sum.today.met }" :stroke-dasharray="ring(sum.today.secs / 60 / sum.today.goal, 50).dasharray" transform="rotate(-90 60 60)" />
              <text x="60" y="58" text-anchor="middle" class="rv">{{ Math.floor(sum.today.secs / 60) }}</text>
              <text x="60" y="76" text-anchor="middle" class="rl">of {{ sum.today.goal }} min</text>
            </svg>
            <div>
              <div class="k">Today</div>
              <div class="v">{{ sum.today.met ? "Goal reached" : fmtMins(Math.max(0, sum.today.goal - sum.today.secs / 60)) + " to go" }}</div>
              <label class="goal">Daily goal <select :value="sum.today.goal" @change="setGoal"><option v-for="g in GOALS" :key="g" :value="g">{{ g }} minutes</option></select></label>
            </div>
          </div>
          <div class="card">
            <div class="k">Streak</div>
            <div class="big">{{ sum.streak.current }}<span> {{ sum.streak.current === 1 ? "day" : "days" }}</span></div>
            <div class="dots"><i v-for="d in last7" :key="d.key" :class="{ met: d.met }" :title="`${dateLabel(d.key)}: ${fmtMins(d.mins)}`" /></div>
            <div class="note">{{ sum.streak.atRisk ? "Read a little today to keep it." : sum.streak.current ? "Kept." : "Meet the goal to start one." }} Longest: {{ sum.streak.longest }}.</div>
          </div>
          <div class="card">
            <div class="k">Level {{ sum.level.level }}</div>
            <div class="big">{{ Math.round(sum.xp) }}<span> xp</span></div>
            <div class="bar"><i :style="{ width: pct(sum.level.into / sum.level.need) }" /></div>
            <div class="note">{{ Math.ceil(sum.level.need - sum.level.into) }} to level {{ sum.level.level + 1 }}. Time earns it; being immersed earns it faster.</div>
          </div>
        </div>

        <div class="card wide">
          <div class="chead"><h2>Calendar</h2><span class="muted">the last 26 weeks · gold dot: goal met</span></div>
          <svg :viewBox="`0 0 ${26 * 17 + 28} ${7 * 17 + 18}`" class="cal" role="img" aria-label="Reading calendar">
            <text v-for="t in monthTicks" :key="t.label + t.x" :x="28 + t.x * 17" y="9" class="mt">{{ t.label }}</text>
            <text v-for="(d, i) in ['M', 'W', 'F']" :key="d" x="2" :y="18 + i * 34 + 11" class="mt">{{ d }}</text>
            <g v-for="(col, w) in sum.calendar" :key="w">
              <g v-for="(c, i) in col" :key="c.key">
                <rect :x="28 + w * 17" :y="16 + i * 17" width="14" height="14" rx="3" :fill="heat(c.mins)" :class="{ now: c.key === today }"><title>{{ dateLabel(c.key) }}: {{ c.mins < 0 ? "" : c.mins < 1 ? "no reading" : fmtMins(c.mins) }}</title></rect>
                <circle v-if="c.goal" :cx="28 + w * 17 + 7" :cy="16 + i * 17 + 7" r="1.8" fill="#14161b" />
              </g>
            </g>
          </svg>
          <div class="legend"><span>less</span><i v-for="m in [0, 0.4, 0.8, 1.5, 3]" :key="m" :style="{ background: heat(m * sum.today.goal || 0) }" /><span>more</span></div>
        </div>

        <div class="two">
          <div class="card">
            <div class="chead"><h2>Minutes a week</h2>
              <span class="chip" :class="weekDelta >= 0 ? 'up' : 'down'">{{ weekDelta >= 0 ? "▲" : "▼" }} {{ Math.abs(Math.round(weekDelta * 100)) }}% on the same days last week</span></div>
            <svg viewBox="0 0 360 150" class="chart" role="img" aria-label="Minutes read each week">
              <g v-for="(w, i) in sum.weeks" :key="w.start">
                <rect :x="10 + i * 29" :y="130 - (w.mins / weekMax) * 110" width="22" :height="Math.max(1, (w.mins / weekMax) * 110)" rx="3" :class="i === 11 ? 'barnow' : 'bar1'"><title>Week of {{ dateLabel(w.start) }}: {{ fmtMins(w.mins) }}</title></rect>
                <text v-if="i % 3 === 2 || i === 11" :x="21 + i * 29" y="145" text-anchor="middle" class="mt">{{ MONTHS[Number(w.start.split("-")[1]) - 1] }} {{ Number(w.start.split("-")[2]) }}</text>
              </g>
              <text x="4" y="16" class="mt">{{ Math.round(weekMax) }} min</text>
            </svg>
          </div>
          <div class="card">
            <div class="chead"><h2>The last 30 days</h2><span class="muted">{{ fmtMins(sum.daily.reduce((a, d) => a + d.mins, 0)) }}</span></div>
            <svg viewBox="0 0 360 150" class="chart" role="img" aria-label="Minutes read each day">
              <line x1="4" x2="356" :y1="130 - (sum.today.goal / Math.max(sum.today.goal * 1.2, ...sum.daily.map((d) => d.mins))) * 110" :y2="130 - (sum.today.goal / Math.max(sum.today.goal * 1.2, ...sum.daily.map((d) => d.mins))) * 110" class="goalline" />
              <g v-for="(d, i) in sum.daily" :key="d.key">
                <rect :x="6 + i * 11.6" :y="130 - (d.mins / Math.max(sum.today.goal * 1.2, ...sum.daily.map((x) => x.mins))) * 110" width="8.5" :height="Math.max(1, (d.mins / Math.max(sum.today.goal * 1.2, ...sum.daily.map((x) => x.mins))) * 110)" rx="2" :class="d.mins >= sum.today.goal ? 'bar1 met' : 'bar1'"><title>{{ dateLabel(d.key) }}: {{ fmtMins(d.mins) }}</title></rect>
              </g>
              <text x="4" y="146" class="mt">{{ dateLabel(sum.daily[0].key) }}</text>
              <text x="356" y="146" text-anchor="end" class="mt">today</text>
            </svg>
          </div>
        </div>

        <div class="two">
          <div class="card">
            <div class="chead"><h2>Time of day</h2><span class="muted">when you read</span></div>
            <svg viewBox="0 0 360 120" class="chart" role="img" aria-label="Minutes read by hour of day">
              <rect v-for="(m, h) in sum.hours" :key="h" :x="6 + h * 14.6" :y="92 - (m / hourMax) * 80" width="11" :height="Math.max(1, (m / hourMax) * 80)" rx="2" :class="h === sum.bestHour && m > 0 ? 'barnow' : 'bar1'"><title>{{ hourName(h) }}: {{ fmtMins(m) }}</title></rect>
              <text v-for="h in [0, 6, 12, 18]" :key="h" :x="h ? 11 + h * 14.6 : 6" y="108" :text-anchor="h ? 'middle' : 'start'" class="mt">{{ hourName(h) }}</text>
            </svg>
          </div>
          <div class="card">
            <div class="chead"><h2>Day of the week</h2><span class="muted">{{ bestLine }}</span></div>
            <svg viewBox="0 0 360 120" class="chart" role="img" aria-label="Minutes read by day of the week">
              <g v-for="(m, d) in sum.weekdays" :key="d">
                <rect :x="14 + d * 49" :y="92 - (m / dayMax) * 80" width="34" :height="Math.max(1, (m / dayMax) * 80)" rx="3" :class="d === sum.bestWeekday && m > 0 ? 'barnow' : 'bar1'"><title>{{ DAYS[d] }}: {{ fmtMins(m) }}</title></rect>
                <text :x="31 + d * 49" y="108" text-anchor="middle" class="mt">{{ DAYS[d].slice(0, 3) }}</text>
              </g>
            </svg>
          </div>
        </div>

        <div class="tiles">
          <div class="tile"><div class="k">Sittings</div><div class="tv">{{ sum.sessions }}</div></div>
          <div class="tile"><div class="k">Average sitting</div><div class="tv">{{ fmtSecs(sum.avgSession) }}</div></div>
          <div class="tile"><div class="k">Longest sitting</div><div class="tv">{{ fmtSecs(sum.longestSession) }}</div></div>
          <div class="tile"><div class="k">Best day</div><div class="tv">{{ sum.busiest ? fmtMins(sum.busiest.mins) : "–" }}</div><div class="note">{{ sum.busiest ? dateLabel(sum.busiest.key) : "" }}</div></div>
          <div class="tile"><div class="k">Words read</div><div class="tv">{{ sum.words.toLocaleString() }}</div></div>
          <div class="tile"><div class="k">Days read</div><div class="tv">{{ sum.days }}</div></div>
        </div>
      </section>

      <!-- ============ Pace -->
      <section v-else-if="tab === 'Pace'" class="body">
        <div class="hero two">
          <div class="card">
            <div class="k">Reading pace</div>
            <div class="big">{{ Math.round(paceAvg) }}<span> words a minute</span></div>
            <div class="note">{{ paceNote || "Not enough reading yet." }}</div>
          </div>
          <div class="card">
            <div class="k">{{ bookTitle || "This book" }}</div>
            <div class="big">{{ book.wpm ? Math.round(book.wpm) : "–" }}<span> wpm here</span></div>
            <div class="note"><template v-if="timeToFinish">About {{ timeToFinish }} left at your pace. </template>{{ book.reread ? `You went back over about ${book.reread.toLocaleString()} words.` : "" }}</div>
          </div>
        </div>
        <div class="card wide">
          <div class="chead"><h2>Pace over thirty days</h2><span class="muted">seven-day average, words a minute</span></div>
          <svg viewBox="0 0 720 170" class="chart" role="img" aria-label="Reading pace by day">
            <line v-for="g in [0.25, 0.5, 0.75]" :key="g" x1="30" x2="716" :y1="150 - g * 130" :y2="150 - g * 130" class="grid" />
            <text v-for="g in [0, 0.5, 1]" :key="g" x="26" :y="154 - g * 130" text-anchor="end" class="mt">{{ Math.round(g * paceMax) }}</text>
            <g v-for="(d, i) in sum.daily" :key="d.key"><circle v-if="d.wpm" :cx="34 + (i / 29) * 678" :cy="150 - (d.wpm / paceMax) * 130" r="2.6" class="dot"><title>{{ dateLabel(d.key) }}: {{ Math.round(d.wpm) }} wpm</title></circle></g>
            <path :d="paceLine" class="pline" fill="none" />
          </svg>
        </div>
        <div class="two">
          <div class="card">
            <div class="chead"><h2>Pace by sitting</h2><span class="muted">your last {{ sessionBars.length }}</span></div>
            <svg viewBox="0 0 360 140" class="chart" role="img" aria-label="Pace by sitting">
              <g v-for="(s, i) in sessionBars" :key="s.t"><rect :x="8 + i * (344 / Math.max(sessionBars.length, 1))" :y="120 - (s.wpm / paceMax) * 100" :width="Math.max(4, 344 / Math.max(sessionBars.length, 1) - 3)" :height="Math.max(1, (s.wpm / paceMax) * 100)" rx="2" class="bar1"><title>{{ Math.round(s.wpm) }} wpm over {{ fmtMins(s.mins) }}</title></rect></g>
              <line x1="4" x2="356" :y1="120 - (paceAvg / paceMax) * 100" :y2="120 - (paceAvg / paceMax) * 100" class="goalline" />
              <text x="4" y="136" class="mt">oldest</text><text x="356" y="136" text-anchor="end" class="mt">latest</text>
            </svg>
          </div>
          <div class="card">
            <div class="chead"><h2>Pace by chapter</h2><span class="muted">{{ bookTitle }}</span></div>
            <div v-if="!chapterPace.length" class="empty">Read a chapter and its pace shows here.</div>
            <div v-else class="rows">
              <div v-for="c in chapterPace" :key="c.idx" class="row"><span class="rn" :title="titleOf(c.idx)">{{ titleOf(c.idx) }}</span><span class="rb"><i :style="{ width: Math.min(100, (c.wpm / paceMax) * 100) + '%' }" :class="{ slow: c.wpm < paceAvg * 0.8, fast: c.wpm > paceAvg * 1.25 }" /></span><span class="rv2">{{ Math.round(c.wpm) }}</span></div>
            </div>
          </div>
        </div>
        <div class="card wide">
          <div class="chead"><h2>Where you lingered</h2><span class="muted">brighter where you stayed longer than the words need</span></div>
          <div v-if="!linger.length" class="empty">Read a chapter and the places you slowed show here.</div>
          <div v-else class="ribbons">
            <div v-for="r in linger" :key="r.idx" class="rib"><span class="rn" :title="titleOf(r.idx)">{{ titleOf(r.idx) }}</span>
              <span class="strip"><i v-for="(c, i) in r.cells" :key="i" :class="{ slow: c.slow, none: c.none }" /></span></div>
          </div>
        </div>
      </section>

      <!-- ============ Depth -->
      <section v-else-if="tab === 'Depth'" class="body">
        <div class="hero">
          <div class="card ringcard">
            <svg viewBox="0 0 120 120" class="bigring" role="img" :aria-label="`${pct(book.read)} read, ${pct(book.skimmed)} skimmed`">
              <circle v-for="(s, i) in donut" :key="i" cx="60" cy="60" r="52" fill="none" stroke-width="10" :stroke="s.color" :stroke-dasharray="s.dash" :stroke-dashoffset="s.offset" transform="rotate(-90 60 60)" />
              <text x="60" y="58" text-anchor="middle" class="rv">{{ Math.round(book.read * 100) }}%</text>
              <text x="60" y="76" text-anchor="middle" class="rl">read</text>
            </svg>
            <div class="keyl"><div><i style="background: #c9a54a" />Read {{ pct(book.read) }}</div><div><i style="background: #6f6a8c" />Skimmed {{ pct(book.skimmed) }}</div><div><i style="background: #2b2f38" />Not yet {{ pct(book.unread) }}</div></div>
          </div>
          <div class="card"><div class="k">Furthest you have been</div><div class="big">{{ pct(book.furthest) }}</div><div class="note">{{ bookTitle }}</div></div>
          <div class="card"><div class="k">The world seen</div><div class="big">{{ book.scenesSeen }}<span> scenes</span></div><div class="note">{{ fmtSecs(book.explore) }} walking about in it yourself.</div></div>
        </div>
        <div class="card wide">
          <div class="chead"><h2>Book map</h2><span class="muted">each chapter in a hundred steps: gold read at a reading pace, violet skimmed past</span></div>
          <div class="ribbons">
            <div v-for="c in book.chapters" :key="c.idx" class="rib"><span class="rn" :title="titleOf(c.idx)">{{ titleOf(c.idx) }}</span>
              <span class="strip map"><i v-for="(v, i) in c.cov" :key="i" :class="v === 2 ? 'read' : v === 1 ? 'skim' : ''" /></span>
              <span class="rv2">{{ Math.round(c.read * 100) }}%</span></div>
          </div>
        </div>
        <div class="tiles">
          <div class="tile"><div class="k">Time in this book</div><div class="tv">{{ fmtMins(bookMins || book.secs / 60) }}</div></div>
          <div class="tile"><div class="k">Chapters begun</div><div class="tv">{{ book.chapters.filter((c) => c.read + c.skimmed > 0).length }} of {{ chapters.length }}</div></div>
          <div class="tile"><div class="k">Went back over</div><div class="tv">{{ book.reread.toLocaleString() }}<span> words</span></div></div>
        </div>
      </section>

      <!-- ============ Immersion -->
      <section v-else-if="tab === 'Immersion'" class="body">
        <div class="hero">
          <div class="card ringcard">
            <svg viewBox="0 0 120 120" class="bigring" role="img" :aria-label="`Immersion ${pct(immNow)}`">
              <circle cx="60" cy="60" r="50" class="track" />
              <circle cx="60" cy="60" r="50" class="arc" :stroke-dasharray="ring(immNow, 50).dasharray" transform="rotate(-90 60 60)" />
              <text x="60" y="58" text-anchor="middle" class="rv">{{ Math.round(immNow * 100) }}</text>
              <text x="60" y="76" text-anchor="middle" class="rl">immersion</text>
            </svg>
            <div><div class="k">Overall</div><div class="v">{{ immLabel(immNow) || "No reading yet" }}</div><div class="note">The average over all your reading.</div></div>
          </div>
          <div class="card"><div class="k">In the flow</div><div class="big">{{ pct(sum.flow) }}</div><div class="note">of your time was in stretches of {{ FLOW_SECS / 60 }} minutes or more without a break or a jump.</div></div>
          <div class="card"><div class="k">Walking in the world</div><div class="big">{{ fmtSecs(sum.explore) }}</div><div class="note">spent steering the camera yourself.</div></div>
        </div>
        <div class="two">
          <div class="card">
            <div class="chead"><h2>What makes it</h2><span class="muted">share of your reading time</span></div>
            <div class="rows">
              <div v-for="f in factors" :key="f.k" class="row f" :title="f.hint"><span class="rn">{{ f.k }}</span><span class="rb"><i :style="{ width: pct(f.v) }" /></span><span class="rv2">{{ pct(f.v) }}</span></div>
            </div>
          </div>
          <div class="card">
            <div class="chead"><h2>Immersion by day</h2><span class="muted">the last thirty days</span></div>
            <svg viewBox="0 0 360 140" class="chart" role="img" aria-label="Immersion by day">
              <g v-for="(v, i) in immDays" :key="i"><rect :x="6 + i * 11.6" :y="120 - v * 100" width="8.5" :height="Math.max(1, v * 100)" rx="2" :fill="v ? immColor(v) : 'var(--cell0)'"><title>{{ dateLabel(sum.daily[i].key) }}: {{ pct(v) }}</title></rect></g>
              <text x="4" y="136" class="mt">{{ dateLabel(sum.daily[0].key) }}</text><text x="356" y="136" text-anchor="end" class="mt">today</text>
            </svg>
          </div>
        </div>
        <div class="card wide">
          <div class="chead"><h2>Your last sitting</h2><span class="muted" v-if="sum.lastSession">{{ fmtSecs(sum.lastSession.secs) }} · longest unbroken stretch {{ fmtSecs(sum.lastSession.longest) }} · a minute a bar, height is how much you read, colour how immersed</span></div>
          <div v-if="!strip.length" class="empty">Nothing yet.</div>
          <svg v-else :viewBox="`0 0 ${Math.max(360, strip.length * 14 + 12)} 100`" class="chart wide" role="img" aria-label="Immersion by minute in the last sitting">
            <g v-for="(m, i) in strip" :key="i"><rect :x="6 + i * 14" :y="86 - m.mins * 78" width="11" :height="Math.max(1, m.mins * 78)" rx="2" :fill="immColor(m.imm)"><title>Minute {{ i + 1 }}: {{ pct(m.imm) }} immersed, {{ Math.round(m.wpm) }} wpm</title></rect></g>
          </svg>
        </div>
      </section>

      <!-- ============ Badges -->
      <section v-else class="body">
        <div class="badges">
          <div v-for="b in BADGES" :key="b.id" class="badge" :class="{ got: tracker.log.badges[b.id] }">
            <div class="glyph">{{ b.glyph }}</div>
            <div class="bn">{{ b.name }}</div>
            <div class="bd">{{ b.desc }}</div>
            <div class="bw">{{ tracker.log.badges[b.id] ? dateLabel(tracker.log.badges[b.id]) : "not yet" }}</div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.stats { --cell0: #1a1d24; position: fixed; inset: 0; z-index: 50; background: #0b0c10; overflow-y: auto; padding: 28px 18px 60px; font-family: ui-sans-serif, system-ui, sans-serif; color: #e9e6dd; }
.sheet { max-width: 1000px; margin: 0 auto; }
header { display: flex; align-items: flex-end; gap: 18px; flex-wrap: wrap; margin-bottom: 18px; }
header > div { flex: 1 1 220px; }
h1 { margin: 0; font: 600 26px/1.1 "Iowan Old Style", Georgia, serif; }
.sub { margin: 4px 0 0; font: 12px ui-monospace, Menlo, monospace; color: #8b8f99; }
nav { display: flex; gap: 4px; flex-wrap: wrap; }
nav button, .x { font: 11px ui-monospace, Menlo, monospace; color: #8b8f99; background: transparent; border: 1px solid #23262d; border-radius: 99px; padding: 4px 12px; cursor: pointer; }
nav button:hover, .x:hover { color: #e9e6dd; border-color: #3a3f4a; }
nav button.on { color: #14161b; background: #c9a54a; border-color: #c9a54a; }
.body { display: grid; gap: 14px; }
.hero { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 14px; }
.two { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; }
.hero.two { grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); }
.card { background: #14161b; border: 1px solid #23262d; border-radius: 14px; padding: 16px 18px; min-width: 0; }
.card.wide { grid-column: 1 / -1; }
.ringcard { display: flex; gap: 16px; align-items: center; }
.bigring { width: 112px; height: 112px; flex: none; }
.track { fill: none; stroke: #23262d; stroke-width: 10; }
.arc { fill: none; stroke: #c9a54a; stroke-width: 10; stroke-linecap: round; transition: stroke-dasharray 0.6s ease; }
.arc.met { stroke: #8fc27a; }
.rv { font: 600 26px "Iowan Old Style", Georgia, serif; fill: #e9e6dd; }
.rl { font: 10px ui-monospace, Menlo, monospace; fill: #8b8f99; }
.k { font: 11px ui-monospace, Menlo, monospace; color: #8b8f99; text-transform: uppercase; letter-spacing: 0.06em; }
.v { font: 600 17px "Iowan Old Style", Georgia, serif; margin: 3px 0 8px; }
.big { font: 600 38px/1.1 "Iowan Old Style", Georgia, serif; margin: 6px 0 4px; }
.big span { font: 13px ui-monospace, Menlo, monospace; color: #8b8f99; }
.note { font: 12px/1.45 ui-sans-serif, system-ui, sans-serif; color: #9a9ea9; }
.muted { font: 11px ui-monospace, Menlo, monospace; color: #6e727c; }
.goal { display: block; font: 11px ui-monospace, Menlo, monospace; color: #8b8f99; }
.goal select { background: #0f1115; color: #e9e6dd; border: 1px solid #2c3038; border-radius: 6px; padding: 2px 4px; font: inherit; }
.dots { display: flex; gap: 6px; margin: 6px 0 8px; }
.dots i { width: 14px; height: 14px; border-radius: 50%; background: var(--cell0); border: 1px solid #2c3038; }
.dots i.met { background: #c9a54a; border-color: #c9a54a; }
.bar { height: 7px; background: #23262d; border-radius: 6px; overflow: hidden; margin: 8px 0; }
.bar i { display: block; height: 100%; background: linear-gradient(90deg, #8a6f2c, #c9a54a); border-radius: 6px; transition: width 0.6s ease; }
.chead { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
h2 { margin: 0; font: 600 15px "Iowan Old Style", Georgia, serif; }
.chip { font: 11px ui-monospace, Menlo, monospace; padding: 2px 8px; border-radius: 99px; }
.chip.up { color: #8fc27a; background: rgba(143, 194, 122, 0.12); }
.chip.down { color: #d79a8a; background: rgba(215, 154, 138, 0.12); }
.chart, .cal { width: 100%; height: auto; display: block; }
.cal { max-height: 190px; }
.mt { font: 9px ui-monospace, Menlo, monospace; fill: #6e727c; }
.cal rect.now { stroke: #e9e6dd; stroke-width: 1.2; }
.legend { display: flex; gap: 5px; align-items: center; justify-content: flex-end; font: 10px ui-monospace, Menlo, monospace; color: #6e727c; margin-top: 4px; }
.legend i { width: 12px; height: 12px; border-radius: 3px; display: inline-block; }
.bar1 { fill: rgba(201, 165, 74, 0.45); }
.bar1.met { fill: #c9a54a; }
.barnow { fill: #c9a54a; }
.goalline { stroke: #5a4a22; stroke-dasharray: 3 4; stroke-width: 1; }
.grid { stroke: #1d2027; stroke-width: 1; }
.dot { fill: rgba(201, 165, 74, 0.5); }
.pline { stroke: #c9a54a; stroke-width: 2.2; stroke-linejoin: round; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.tile { background: #14161b; border: 1px solid #23262d; border-radius: 12px; padding: 12px 14px; }
.tv { font: 600 22px "Iowan Old Style", Georgia, serif; margin-top: 4px; }
.tv span { font: 11px ui-monospace, Menlo, monospace; color: #8b8f99; }
.rows { display: grid; gap: 7px; max-height: 360px; overflow-y: auto; }
.row { display: grid; grid-template-columns: minmax(80px, 36%) 1fr 38px; gap: 8px; align-items: center; font: 11px ui-monospace, Menlo, monospace; color: #9a9ea9; }
.row.f { grid-template-columns: 150px 1fr 40px; }
.rn { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rb { height: 8px; background: #1d2027; border-radius: 6px; overflow: hidden; }
.rb i { display: block; height: 100%; background: #c9a54a; border-radius: 6px; }
.rb i.slow { background: #8a6f2c; }
.rb i.fast { background: #e6c872; }
.rv2 { text-align: right; color: #e9e6dd; }
.ribbons { display: grid; gap: 5px; max-height: 420px; overflow-y: auto; }
.rib { display: grid; grid-template-columns: minmax(80px, 22%) 1fr 38px; gap: 8px; align-items: center; font: 11px ui-monospace, Menlo, monospace; color: #9a9ea9; }
.strip { display: grid; grid-template-columns: repeat(100, 1fr); gap: 0; height: 12px; border-radius: 4px; overflow: hidden; background: #1a1d24; }
.strip i { background: rgba(201, 165, 74, 0.28); }
.strip i.slow { background: #e6c872; }
.strip i.none { background: #1a1d24; }
.strip.map i { background: #1a1d24; }
.strip.map i.read { background: #c9a54a; }
.strip.map i.skim { background: #6f6a8c; }
.keyl { display: grid; gap: 6px; white-space: nowrap; font: 11px ui-monospace, Menlo, monospace; color: #b8bcc6; }
.keyl i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 8px; }
.empty { font: 12px ui-monospace, Menlo, monospace; color: #6e727c; padding: 14px 0; }
.badges { display: grid; grid-template-columns: repeat(auto-fill, minmax(165px, 1fr)); gap: 12px; }
.badge { background: #14161b; border: 1px solid #23262d; border-radius: 14px; padding: 16px 12px; text-align: center; opacity: 0.45; filter: grayscale(1); }
.badge.got { opacity: 1; filter: none; border-color: #5a4a22; background: linear-gradient(180deg, #1a1810, #14161b); }
.glyph { font-size: 30px; color: #c9a54a; line-height: 1.2; }
.bn { font: 600 14px "Iowan Old Style", Georgia, serif; margin: 6px 0 2px; }
.bd { font: 11px/1.4 ui-sans-serif, system-ui, sans-serif; color: #9a9ea9; min-height: 30px; }
.bw { font: 10px ui-monospace, Menlo, monospace; color: #6e727c; margin-top: 8px; }
@media (max-width: 700px) { .row.f { grid-template-columns: 110px 1fr 40px; } .ringcard { flex-direction: column; align-items: flex-start; } }
</style>
