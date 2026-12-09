// Tone: how a passage should feel on screen, written by the read-ahead with each scene and played by reading position.
// The colours of the sky and the room, what drifts in the air, how restless the picture is, how dark it closes in.
// Pure: no DOM, no Tauri. The model's tone is validated here; a scene without one gets a tone from its own words.

export const AIRS = ["none", "mist", "rain", "snow", "dust", "embers", "fireflies", "leaves", "ash", "petals"] as const;
export type Air = (typeof AIRS)[number];

/** What the read-ahead writes for a scene (all optional). */
export type Tone = {
  /** the sky behind the dark shapes: top, middle, horizon, and the glow of its light */
  sky?: [string, string, string, string];
  /** indoors: the walls, and the lamplight on them */
  room?: [string, string];
  air?: Air;
  /** how much of it, 0..1 */
  amount?: number;
  /** how restless the picture is, 0 still .. 1 frantic: the camera's sway, how fast the air moves */
  energy?: number;
  /** how far the dark closes in from the edges, 0..1 */
  dark?: number;
};

/** A tone at a point of a place's 0..1 progress, as the runtime plays it: every field filled in. */
export type ToneKey = {
  p: number;
  /** null: the sky follows the hour (the runtime's own table), then the grade below */
  sky: [string, string, string, string] | null;
  /** laid over whatever sky or wall is used: saturation and brightness multipliers, and a tint mixed in by k */
  grade: { sat: number; lum: number; tint: string; k: number };
  wall: string;
  lamp: string;
  air: Air;
  amount: number;
  energy: number;
  dark: number;
  /** the mood in words: the faces take their expression from it */
  mood: string;
  /** the passage's weather: the sky, stars, rain and sea turn with it */
  wx: string;
};

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);
type RGB = [number, number, number];
export const rgb = (h: string): RGB => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
export const hex = (c: RGB) => "#" + c.map((v) => Math.round(clamp(v) * 255).toString(16).padStart(2, "0")).join("");
export const lum = (c: RGB) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
/** a colour brought inside a brightness range, keeping its hue */
function within(h: string, lo: number, hi: number): string {
  const c = rgb(h), l = lum(c);
  if (l >= lo && l <= hi) return h.toLowerCase();
  if (l < 0.004) return hex([lo, lo, lo]);
  if (l > hi) return hex(c.map((v) => (v * hi) / l) as RGB);
  // brightened toward white only as far as needed (scaling alone cannot pass a channel's ceiling)
  const k = lo / l, s = c.map((v) => v * k) as RGB, over = Math.max(...s);
  if (over <= 1) return hex(s);
  const t = (over - 1) / (over - lo || 1);
  return hex(s.map((v) => v + (lo - v) * t) as RGB);
}

/** The model's tone, kept only where it is well formed, and held to what a picture of dark shapes against light needs:
 *  a horizon bright enough to show a figure against, a top darker than it, walls that are neither black nor glaring. */
export function parseTone(raw: any): Tone | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Tone = {};
  if (Array.isArray(raw.sky) && raw.sky.length === 4 && raw.sky.every(isHex)) {
    const low = within(raw.sky[2], 0.24, 0.82), l = lum(rgb(low));
    out.sky = [within(raw.sky[0], 0.01, Math.min(0.3, l * 0.6)), within(raw.sky[1], 0.04, Math.max(0.08, l * 0.85)), low, within(raw.sky[3], Math.max(0.6, l), 1)];
  }
  if (Array.isArray(raw.room) && raw.room.length === 2 && raw.room.every(isHex)) out.room = [within(raw.room[0], 0.12, 0.34), within(raw.room[1], 0.42, 0.85)];
  if (AIRS.includes(raw.air)) out.air = raw.air;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? clamp(v) : undefined);
  out.amount = num(raw.amount);
  out.energy = num(raw.energy);
  out.dark = num(raw.dark);
  for (const k of Object.keys(out) as (keyof Tone)[]) if (out[k] === undefined) delete out[k];
  return Object.keys(out).length ? out : undefined;
}

/** Can a place already on screen turn to this weather as it is read, or must it be made again?
 *  Indoors and by lantern the sky is drawn live, so any weather can turn; a filmic sky is a photograph, so it only keeps to its own kind. */
export function weatherTurns(from: string, to: string, interior: boolean, style?: string): boolean {
  const kind = (w: string) => (/overcast|rain|storm|fog/.test(w) ? "grey" : /snow/.test(w) ? "snow" : "clear");
  return interior || style === "lantern" || kind(from) === kind(to);
}

type Words = { mood?: string; weather?: string; kind?: string; interior?: boolean; text?: string };
/** The feelings a tone is read from when the model gave none (an older analysis): each is a push on colour, air and pace. They double as the worked examples in the prompt. */
const FEEL: [RegExp, Partial<ToneKey["grade"]> & { energy?: number; dark?: number }][] = [
  [/dread|ominous|menac|forebod|sinister|eerie|uncanny|terror|horror|fear|fright|haunt|threat|danger|creep/, { sat: 0.55, lum: 0.72, tint: "#2c5a4e", k: 0.3, energy: 0.3, dark: 0.85 }],
  [/grief|sorrow|mourn|sad|melanchol|lonel|forlorn|desolat|bleak|despair|wist|weary|loss|bereft/, { sat: 0.5, lum: 0.8, tint: "#4a5f8a", k: 0.32, energy: 0.12, dark: 0.7 }],
  [/anger|angry|rage|fury|furious|violen|wrath|fight|quarrel|battle|war\b|savage|fierce/, { sat: 1.25, lum: 0.85, tint: "#b0241c", k: 0.34, energy: 0.85, dark: 0.75 }],
  [/tense|tension|suspens|anxious|uneasy|nervous|urgent|frantic|panic|chase|desperat|alarm/, { sat: 0.8, lum: 0.82, tint: "#7a4a2a", k: 0.18, energy: 0.75, dark: 0.7 }],
  [/joy|merry|festiv|cheer|glad|happy|jolly|celebrat|triumph|playful|delight|gay\b|lively|rowdy|raucous/, { sat: 1.2, lum: 1.12, tint: "#ffb648", k: 0.22, energy: 0.65, dark: 0.3 }],
  [/wonder|awe|marvel|magic|enchant|dream|mystic|ethereal|sublime|rever|sacred|holy|strange/, { sat: 1.1, lum: 1.0, tint: "#7a5ad8", k: 0.26, energy: 0.25, dark: 0.5 }],
  [/tender|love|romantic|warm|cos[yi]|intimate|gentle|fond|hopeful|hope|nostalg|homely|comfort/, { sat: 1.05, lum: 1.05, tint: "#ff9a6a", k: 0.24, energy: 0.2, dark: 0.45 }],
  [/calm|peace|serene|quiet|still|tranquil|placid|restful|idle|contemplat|pensive|thoughtful|studious|solemn/, { sat: 0.9, lum: 1.0, tint: "#8aa0c8", k: 0.1, energy: 0.1, dark: 0.5 }],
  [/myster|secret|conspir|stealth|furtive|shadow|gloom|dark|brood/, { sat: 0.7, lum: 0.78, tint: "#33306a", k: 0.28, energy: 0.2, dark: 0.85 }],
];
const NEUTRAL: ToneKey["grade"] = { sat: 1, lum: 1, tint: "#808080", k: 0 };

/** A tone from the scene's own words: its mood, its weather, what is in it. */
export function toneFromWords(w: Words): Omit<ToneKey, "p" | "mood" | "wx"> {
  const m = (w.mood ?? "").toLowerCase(), t = `${m} ${(w.text ?? "").toLowerCase()}`;
  const hits = FEEL.filter(([re]) => re.test(m)).map(([, f]) => f);
  const n = hits.length || 1;
  const avg = (k: "sat" | "lum" | "k" | "energy" | "dark", d: number) => (hits.length ? hits.reduce((s, f) => s + (f[k] ?? d), 0) / n : d);
  const grade = hits.length ? { sat: avg("sat", 1), lum: avg("lum", 1), tint: hits[0].tint ?? NEUTRAL.tint, k: avg("k", 0) } : { ...NEUTRAL };
  const wx = w.weather ?? "";
  let air: Air = "none", amount = 0.5;
  if (wx === "snow") air = "snow";
  else if (wx === "rain") air = "rain";
  else if (wx === "storm") { air = "rain"; amount = 1; }
  else if (wx === "fog") { air = "mist"; amount = 0.8; }
  else if (/\b(fireflies|glow-?worms)\b/.test(t)) air = "fireflies";
  else if (/\b(embers?|sparks?|bonfire|camp ?fire|burning|blaze|forge|furnace)\b/.test(t)) air = "embers";
  else if (/\b(ash|ashes|cinders|volcan\w*|soot)\b/.test(t)) air = "ash";
  else if (/\b(blossoms?|petals?|orchard in bloom|cherry)\b/.test(t)) air = "petals";
  else if (/\b(autumn|fallen leaves|falling leaves|leaves? (?:drift|fall|whirl)\w*)\b/.test(t)) air = "leaves";
  else if (/\b(mist|misty|haze|hazy|vapou?r|steam|marsh|moor|swamp)\b/.test(t)) { air = "mist"; amount = 0.5; }
  else if (/\b(dust|dusty|desert|sand|attic|cobwebs?|ruin|ruins|crypt|tomb|library|archive)\b/.test(t)) { air = "dust"; amount = 0.4; }
  if (w.interior && air !== "dust" && air !== "embers") air = /\b(dim|old|quiet|study|library|attic|cellar|church|chapel|hall)\b/.test(t) ? "dust" : "none"; // (the weather stays outside)
  const moving = w.kind === "motion" || w.kind === "timelapse";
  return { sky: null, grade, wall: "#6a3626", lamp: "#f0a04c", air, amount: air === "none" ? 0 : amount, energy: clamp(avg("energy", 0.25) + (moving ? 0.2 : 0) + (wx === "storm" ? 0.3 : 0)), dark: avg("dark", 0.55) };
}

/** One scene's tone as the runtime plays it: what the model wrote, over what its words say. A sky that changes hour while it is read keeps to the hour (the authored sky is for one hour), and takes only the mood's grade. */
export function toneKey(p: number, tone: Tone | undefined, w: Words & { timeChanges?: boolean }): ToneKey {
  const base = toneFromWords(w);
  const authoredSky = tone?.sky && !w.timeChanges ? tone.sky : null;
  return {
    p,
    sky: authoredSky,
    grade: authoredSky ? { ...NEUTRAL } : base.grade,
    wall: tone?.room?.[0] ?? base.wall,
    lamp: tone?.room?.[1] ?? base.lamp,
    // (the weather the text states is never overruled into a clear sky: rain stays rain)
    air: w.interior && tone?.air && !["dust", "embers", "none"].includes(tone.air) ? base.air : tone?.air && !(tone.air === "none" && ["rain", "snow"].includes(base.air)) ? tone.air : base.air,
    amount: tone?.air && tone.air !== "none" ? (tone.amount ?? 0.5) : base.amount,
    energy: tone?.energy ?? base.energy,
    dark: tone?.dark ?? base.dark,
    mood: (w.mood ?? "").slice(0, 40),
    wx: w.weather ?? "clear",
  };
}

/** The line of the prompt's schema, and its rule (kept beside the validator so they change together). */
export const TONE_SCHEMA = `"tone":{"sky":["#top","#middle","#horizon","#glow"],"room":["#walls","#lamplight"],"air":"${AIRS.join("|")}","amount":0-1,"energy":0-1,"dark":0-1}`;
export const TONE_RULE = `- tone: EVERY visual scene has one. It is how the passage should feel on screen. The picture is a magic-lantern slide: people and things are dark shapes against glowing colour, so the colour carries the feeling. sky: four colours for this hour, weather and mood, from the top of the sky down to the horizon, then the glow round its light (the sun or moon, or a fire or a burning town when that is what lights the scene: its colour goes in the horizon and the glow): the horizon is the brightest band, the top the darkest (dread at dusk: ["#0c1512","#27403a","#8fa58c","#e4f0d0"]; a glad morning: ["#2a5a9c","#79a9d8","#ffd9a0","#fff4d0"]; grief in rain: ["#11151f","#2c3648","#8792a8","#d8e0f0"]; rage at sunset: ["#1c0808","#6a1410","#f0602c","#ffd08a"]; wonder at night: ["#070620","#241a66","#6a5ad0","#d8ccff"]). room: ONLY for interior scenes, which need no sky: the colour of the walls in this light, mid-dark, and of the lamplight on them (a snug parlour ["#6a3626","#f0a04c"]; a cold cell ["#28323c","#a8c0d0"]; a sickroom ["#4a4634","#e0d890"]). air: what drifts through it, only what the text supports (snow, rain, mist, dust in an old room or a dry road, embers by a fire, fireflies, falling leaves, ash or smoke as ash, petals), with amount. energy: how restless the picture is, from what moves and how agitated the passage is: 0 a still, held picture (calm, or frozen dread) .. 1 frantic (a chase, a fight, a storm). dark: how far the darkness closes in from the edges, whatever the sky's colours: 0 open and airy .. 0.5 ordinary .. 1 a small pool of light in blackness. Give a new scene, with its own tone, when the feeling of the passage turns, even in the same place.`;
