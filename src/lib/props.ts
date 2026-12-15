// Props the picture library has no model for: the language model draws each as a small assembly of simple shapes, once, and the result is kept.
import { api } from "./api";
import { askMany, inTurn } from "./author";

export type Part = { s: "box" | "cyl" | "sphere" | "cone"; p: [number, number, number]; d: number[]; c: string; m?: number; r?: [number, number, number] };

const EXAMPLES = `Examples (follow their style and economy):
Prop: tankard -> {"parts":[{"s":"cyl","p":[0,0.07,0],"d":[0.045,0.14],"c":"#8a8d91","m":1},{"s":"cyl","p":[0,0.145,0],"d":[0.04,0.01],"c":"#5a3a1a"},{"s":"box","p":[0.06,0.08,0],"d":[0.015,0.09,0.02],"c":"#8a8d91","m":1}]}
Prop: ship's wheel -> {"parts":[{"s":"cyl","p":[0,1.0,0],"d":[0.38,0.05],"c":"#6a4a2a","r":[1.5708,0,0]},{"s":"cyl","p":[0,1.0,0],"d":[0.05,0.2],"c":"#c9953a","m":1,"r":[1.5708,0,0]},{"s":"cyl","p":[0,0.5,0],"d":[0.05,1.0],"c":"#4a3320"},{"s":"box","p":[0,0.03,0],"d":[0.5,0.06,0.3],"c":"#4a3320"}]}
Set piece: lighthouse -> {"parts":[{"s":"cone","p":[0,6,0],"d":[3.2,12],"c":"#e8e4da"},{"s":"cyl","p":[0,12.4,0],"d":[2.0,0.8],"c":"#2a2a2e"},{"s":"cyl","p":[0,13.4,0],"d":[1.2,1.4],"c":"#fff0c0"},{"s":"cone","p":[0,14.6,0],"d":[1.6,1.2],"c":"#8a2a22"}]}`;
export const propSystem = (big: boolean) => `You build a simple 3D ${big ? "set piece (a structure or landmark, up to 30 m)" : "prop"} from basic shapes, in metres, standing on the ground. Reply with one JSON object only: {"parts":[...]} with 2 to 14 parts.
Each part: {"s":"box|cyl|sphere|cone","p":[x,y,z],"d":[...],"c":"#rrggbb","m":0 or 1,"r":[rx,ry,rz]}.
p is the part's centre: x sideways, y up from the floor (0 = floor), z toward the viewer. d is the size: box [width,height,depth] (full lengths), cyl [radius,height], sphere [radius], cone [radius,height]. c is the colour. m is 1 for metal. r is an optional rotation in radians (a cylinder lying on its side is r [0,0,1.5708]).
Make it recognisable and true to size (a tankard is 0.14 m tall, a telescope 0.7 m long, a counter 1.1 m high and 2.5 m wide). Use a few well-placed parts, not many tiny ones. Use period-appropriate materials and colours.\n${EXAMPLES}`;

const num = (v: unknown, lo: number, hi: number, d = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
export function parseParts(text: string, big = false): Part[] | null {
  try {
    const a = text.indexOf("{");
    const b = text.lastIndexOf("}");
    const j = JSON.parse(text.slice(a, b + 1));
    const out: Part[] = [];
    for (const q of (Array.isArray(j.parts) ? j.parts : []).slice(0, 14)) {
      const s = q?.s;
      if (s !== "box" && s !== "cyl" && s !== "sphere" && s !== "cone") continue;
      const d = (Array.isArray(q.d) ? q.d : []).slice(0, 3).map((x: unknown) => num(x, 0.005, big ? 40 : 4, 0.1));
      const need = s === "box" ? 3 : s === "sphere" ? 1 : 2;
      while (d.length < need) d.push(0.1);
      const p = (Array.isArray(q.p) ? q.p : [0, 0, 0]).slice(0, 3).map((x: unknown, i: number) => num(x, i === 1 ? 0 : big ? -20 : -3, i === 1 ? (big ? 40 : 4) : big ? 20 : 3));
      while (p.length < 3) p.push(0);
      const r = Array.isArray(q.r) ? q.r.slice(0, 3).map((x: unknown) => num(x, -7, 7)) : undefined;
      out.push({ s, p: p as [number, number, number], d, c: /^#[0-9a-f]{6}$/i.test(String(q.c)) ? String(q.c) : "#6b5a47", m: q.m ? 1 : 0, r: r && r.length === 3 ? (r as [number, number, number]) : undefined });
    }
    return out.length >= 2 ? out : null;
  } catch { return null; }
}

/** Parts for each phrase (cached across books: a tankard is a tankard). Uncached ones are written in at most two model calls (props, set pieces), not one each. Phrases that fail are left out. */
export async function makeProps(phrases: string[], kinds: Record<string, "prop" | "set"> = {}, cacheOnly = false): Promise<Record<string, Part[]>> {
  return cacheOnly ? makePropsNow(phrases, kinds, cacheOnly) : inTurn("prop", () => makePropsNow(phrases, kinds, cacheOnly));
}
async function makePropsNow(phrases: string[], kinds: Record<string, "prop" | "set"> = {}, cacheOnly = false): Promise<Record<string, Part[]>> {
  const out: Record<string, Part[]> = {};
  const todo: { ph: string; big: boolean; what: string; key: string }[] = [];
  for (const ph of phrases.slice(0, 6)) {
    const big = ph.startsWith("set: ") || kinds[ph.toLowerCase()] === "set";
    const what = ph.replace(/^set:\s*/, "");
    const key = `${big ? "set-" : ""}${what.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60)}`;
    try {
      const hit = await api.cacheGet("prop", key);
      const p = hit ? parseParts(hit, big) : null;
      if (p) out[ph.toLowerCase()] = p; else todo.push({ ph, big, what, key });
    } catch { todo.push({ ph, big, what, key }); }
  }
  if (!todo.length || cacheOnly) return out;
  for (const big of [false, true]) {
    const group = todo.filter((t) => t.big === big);
    if (!group.length) continue;
    try {
      const got = await askMany(propSystem(big), group.map((t) => ({ name: t.what, ask: `${big ? "Set piece" : "Prop"}${big ? ". Build what belongs in this place and period (its own architecture and materials), never a modern building unless the text says so. For a town or village, a cluster of 3-8 buildings; for anything else, build that one thing itself and no buildings." : ""}` })));
      for (const t of group) {
        const item = got[t.what.toLowerCase()];
        const p = item ? parseParts(JSON.stringify(item), big) : null;
        if (p) { out[t.ph.toLowerCase()] = p; await api.cachePut("prop", t.key, JSON.stringify(item)); }
      }
    } catch { /* no model routed, or it failed: the prop stays out */ }
  }
  return out;
}
