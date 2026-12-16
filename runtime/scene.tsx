import { AbsoluteFill, Composition, registerRoot, staticFile, useCurrentFrame, useGameState, type FrameInput } from "raea";
import { Bloom, DepthOfField, Entity, Environment, Fog, Grade, Look, Model, Outline, Shadows, ShaderMesh, Sphere, ToneMapping, Torus, crossSection, manifold } from "raea/3d";
import { LinearRgba, Srgba } from "raea/color";
import { Affine2 } from "raea/math";
import { StandardMaterial } from "raea/pbr";
import { Capsule3d, Cone, Cuboid, Cylinder, Mesh3d, Plane3d } from "raea/mesh";
import { AmbientLight, DirectionalLight, PointLight } from "raea/light";
import { Quat, Transform } from "raea/transform";
import { Camera3d } from "raea/camera";
import { Character, blend, held, pose as annyPose, registerBody, skinJoints, somaName } from "raea/character";
import { clipPose, readClips } from "raea/clip";
import annyMan from "./media/characters/man/skeleton.json" with { type: "json" };
import annyWoman from "./media/characters/woman/skeleton.json" with { type: "json" };
import annyKid from "./media/characters/kid/skeleton.json" with { type: "json" };
import clipsMan from "./media/characters/man/clips.json" with { type: "json" };
import clipsWoman from "./media/characters/woman/clips.json" with { type: "json" };
import clipsKid from "./media/characters/kid/clips.json" with { type: "json" };
import data from "./scene.json" with { type: "json" };

// Generic runtime: renders any resolved Lanthorn scene (see src/lib/resolve.ts). Pure function of the frame.
const R: any = data;
// People are Anny bodies (raea/character): a man, a woman and a child, posed from the same acting values the old mannequin used.
registerBody(annyMan as any);
registerBody(annyWoman as any);
registerBody(annyKid as any);
const BODIES: Record<string, any> = { man: annyMan, woman: annyWoman, kid: annyKid };
// motion capture (CMU, retargeted by raea's tools/retarget.ts): the walk. Standing and sitting are held poses.
const CLIPS: Record<string, any> = { man: readClips(clipsMan as any), woman: readClips(clipsWoman as any), kid: readClips(clipsKid as any) };
const N: number = R.frames;
const [W, H]: [number, number] = R.size;

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const glow = (hex: string, k: number) => LinearRgba.from(Srgba.hex(hex)).mul(k);
const media = (p: string) => staticFile(p);
const tex = (id: string, f: string) => media(`polyhaven/${id}/${f}`);
const D2R = Math.PI / 180;

// ---- live mode: the scene as an interactive world (R.live). Drag or arrow keys orbit, W/S zoom, A/D slide left and right, space pauses.
// The same file still bakes frames when R.live is false: the hooks run either way but only live mode reads them.
const LOOK: number[] = R.camera.lookFrom;
const C0 = R.camera.from;
const D0 = Math.hypot(C0[0] - LOOK[0], C0[1] - LOOK[1], C0[2] - LOOK[2]);
const WORLD0 = {
  t: (R.t0 as number) ?? 0, // narrative position 0..1: time of day, beats, figure walks
  yaw: Math.atan2(C0[0] - LOOK[0], C0[2] - LOOK[2]),
  pitch: Math.asin(clamp((C0[1] - LOOK[1]) / D0, -1, 1)),
  dist: D0,
  // the shot camera as shown: it glides toward the wanted shot (a cut becomes a move, never a fade)
  sm: { cam: [...R.camera.from] as number[], look: [...R.camera.lookFrom] as number[], fov: R.camera.fov as number, init: false },
  pan: 0,
  oc: [LOOK[0], LOOK[1], LOOK[2]] as number[], // the orbit's centre: where the shot was looking when the viewer took the camera (A/D slide it sideways)
  px: 0, py: 0, drag: false, paused: false, spaceHeld: false,
  // set by the host each frame (Lanthorn's director): which shot, how far through it, how dark the screen is, and whether
  // the viewer has taken the controls (then the camera orbits instead of following the shot)
  shot: -1, shotP: -1, fade: 0, control: false,
};
type World = typeof WORLD0;
const LOOP_SECONDS = (R.loopSeconds as number) ?? 40;

function stepWorld(s: World, input: FrameInput, _frame: number): World {
  const has = (k: string) => input.keys.includes(k);
  let { yaw, pitch, dist, t, paused, px, py, drag, pan } = s;
  let oc = s.oc;
  const control = has("Control:1") || drag;
  if (has("ArrowLeft")) yaw -= 0.05;
  if (has("ArrowRight")) yaw += 0.05;
  if (has("a") || has("d")) { const k = (has("d") ? 0.02 : -0.02) * dist; oc = [oc[0] + Math.cos(yaw) * k, oc[1], oc[2] - Math.sin(yaw) * k]; } // A/D slide the view left and right
  if (has("ArrowUp")) pitch += 0.025;
  if (has("ArrowDown")) pitch -= 0.025;
  if (has("w")) dist *= 0.955;
  if (has("s")) dist *= 1.045;
  // taking the controls: carry on from the camera as shown (where it is and what it looks at), and orbit around that point
  if (control && !s.control) {
    const F: any = (globalThis as any).__camflt; // the camera last drawn (after the director's and the judge's adjustments)
    const sc = F?.c ?? s.sm.cam, sl = F?.l ?? s.sm.look;
    oc = [sl[0], sl[1], sl[2]];
    const v = [sc[0] - oc[0], sc[1] - oc[1], sc[2] - oc[2]];
    dist = Math.max(0.5, Math.hypot(v[0], v[1], v[2]));
    yaw = Math.atan2(v[0], v[2]);
    pitch = Math.asin(clamp(v[1] / dist, -1, 1));
  }
  // pointer may arrive normalised (0..1) or in pixels: accept both
  const ptr = (input as any).pointer as { x: number; y: number; down: boolean } | undefined;
  if (ptr) {
    const nx = ptr.x > 2 ? ptr.x / W : ptr.x;
    const ny = ptr.y > 2 ? ptr.y / H : ptr.y;
    if (ptr.down && drag) {
      yaw -= (nx - px) * 3;
      pitch += (ny - py) * 2;
    }
    drag = ptr.down;
    px = nx;
    py = ny;
  } else drag = false;
  const num = (prefix: string, d: number) => { const k = input.keys.find((x) => x.startsWith(prefix)); return k ? parseFloat(k.slice(prefix.length)) : d; };
  const shot = num("Shot:", -1);
  brightS += (num("Bright:", 0) - brightS) * 0.06;
  aimS += (num("Aim:", 0) - aimS) * 0.06;
  crowdN = Math.round(num("Crowd:", 0));
  { const fk = input.keys.find((x) => x.startsWith("Frame:")); if (fk) frameRef = fk.slice(6); frameS += ((fk ? 1 : 0) - frameS) * 0.06; }
  widenS += (num("Widen:", 0) - widenS) * 0.06; // the picture judge asks for a wider view when a shot is too tight
  const shotP = num("ShotP:", -1);
  const fade = clamp(num("Fade:", 0));
  const space = has(" ");
  if (space && !s.spaceHeld) paused = !paused;
  // the host (Lanthorn's reader) can set the narrative position through a key "Narrative:<0..1>"; otherwise time runs itself
  const nk = input.keys.find((k) => k.startsWith("Narrative:"));
  if (nk) t = clamp(parseFloat(nk.slice(10)) || 0);
  else if (!paused) t = (t + 1 / (R.fps * LOOP_SECONDS)) % 1;
  // the wanted shot camera, and the shown one easing toward it
  const shotList = (R.shots ?? []) as any[];
  const sIdx = shot >= 0 && shotList.length ? Math.min(shot, shotList.length - 1) : -1;
  const cc = sIdx >= 0 ? shotList[sIdx] : R.camera;
  const kk = smooth(0, 1, sIdx >= 0 ? Math.max(0, shotP) : t);
  const wantCam = [0, 1, 2].map((i) => mix(cc.from[i], cc.to[i], kk));
  const wantLook = [0, 1, 2].map((i) => mix(cc.lookFrom[i], cc.lookTo[i], kk));
  let sm = s.sm;
  if (!sm.init) sm = { cam: wantCam, look: wantLook, fov: cc.fov, init: true };
  else if (!control) {
    const e = 0.09;
    sm = {
      cam: sm.cam.map((v, i) => v + (wantCam[i] - v) * e),
      look: sm.look.map((v, i) => v + (wantLook[i] - v) * e),
      fov: sm.fov + (cc.fov - sm.fov) * e,
      init: true,
    };
  }
  return {
    sm,
    t,
    yaw,
    pitch: clamp(pitch, -0.15, 1.35),
    dist: clamp(dist, 0.5, Math.max(D0 * 3, 14)),
    pan: 0, oc,
    px, py, drag, paused, spaceHeld: space,
    shot, shotP, fade, control,
  };
}

function sunAt(p: number) {
  const s0 = Math.asin(clamp(R.sun.startElev / 62, -1, 1));
  const s1 = Math.asin(clamp(R.sun.endElev / 62, -1, 1));
  const total = R.sun.cycles > 0 ? (s1 - s0) + Math.PI * 2 * R.sun.cycles : s1 - s0;
  const e = R.sun.cycles > 0 ? Math.pow(p, 2.1) : smooth(0, 1, p);
  const ang = s0 + total * e;
  const elev = 62 * Math.sin(ang);
  const rising = Math.cos(ang) >= 0;
  return { elev, rising };
}

function skyFor(elev: number, rising: boolean) {
  if (elev < -4) return R.sky.night;
  if (Math.abs(elev) < 14) return rising ? R.sky.dawn : R.sky.dusk;
  return R.sky.day;
}

const beat = (kind: string) => (R.beats as { t: number; kind: string }[]).find((b) => b.kind === kind)?.t;

const SKIN = "#c8a283";
const wool = (tint: string) => ({
  base_color: tint, // the colour is the tint itself: the texture is dark grey and would crush it, so only its weave is used
  normal_map_texture: tex("poly_wool_herringbone", "nor.jpg"),
  metallic: 0,
  perceptual_roughness: 0.92,
  uv_transform: Affine2.fromScale([3, 3]),
});
const leather = (tint = "#ffffff") => ({
  base_color: tint,
  base_color_texture: tex("brown_leather", "diff.jpg"),
  normal_map_texture: tex("brown_leather", "nor.jpg"),
  metallic_roughness_texture: tex("brown_leather", "arm.jpg"),
  occlusion_texture: tex("brown_leather", "arm.jpg"),
  metallic: 1,
  perceptual_roughness: 1,
  uv_transform: Affine2.fromScale([1.2, 1.2]),
});
const ivory = () => ({
  base_color: "#f3ead3",
  base_color_texture: tex("marble_01", "diff.jpg"),
  normal_map_texture: tex("marble_01", "nor.jpg"),
  metallic_roughness_texture: tex("marble_01", "arm.jpg"),
  occlusion_texture: tex("marble_01", "arm.jpg"),
  metallic: 1,
  perceptual_roughness: 1,
});
const BRASS = { base_color: "#c9953a", metallic: 1, perceptual_roughness: 0.24 };
const NICKEL = { base_color: "#d4d8dc", metallic: 1, perceptual_roughness: 0.16 };

const rot = (x = 0, y = 0, z = 0) => Quat.fromEuler("XYZ", x, y, z);
const at = (x: number, y: number, z: number, q?: any) => (q ? Transform.fromXyz(x, y, z).withRotation(q) : Transform.fromXyz(x, y, z));

// A posable person. Faces +z. Positive X rotation swings a limb backward, so forward is negative.
const PAL: Record<string, any> = {
  man: { coat: "#5d4e3a", vest: "#8f7f5c", pants: "#44444b", shoe: "#2b211a", hair: "#4a3626", shirt: "#ece6d8" },
  woman: { coat: "#3d3445", vest: "#3d3445", pants: "#3d3445", shoe: "#2b211a", hair: "#3a2a22", shirt: "#e9e3d6" },
  eloi: { coat: "#7b4f8c", vest: "#6a4378", pants: "#c8a283", shoe: "#8a6a48", hair: "#d8b968", shirt: "#7b4f8c" },
  generic: { coat: "#6b5a47", vest: "#a99772", pants: "#4a4540", shoe: "#2b211a", hair: "#3a2e26", shirt: "#e3ddd0" },
};

/** The face's expression from the scene's mood word(s): brow tilt (inner ends up = worry), brow lift, smile (-1 frown .. 1 smile), open mouth. */
function exprOf(mood: string): { tilt: number; lift: number; smile: number; open: number } {
  const m = (mood ?? "").toLowerCase();
  if (/dread|fear|terror|panic|horror|alarm|tense|anxious|uneasy|menace|suspense/.test(m)) return { tilt: 0.28, lift: 0.006, smile: -0.4, open: 0.35 };
  if (/wonder|awe|amaz|surreal|strange|marvel|curious|uncanny|dream/.test(m)) return { tilt: 0.05, lift: 0.01, smile: 0.1, open: 0.5 };
  if (/joy|happy|delight|warm|cheer|triumph|relief|hope|fond|playful|bright/.test(m)) return { tilt: -0.04, lift: 0.004, smile: 0.9, open: 0.1 };
  if (/sad|grief|melan|lonely|despair|forlorn|sorrow|loss|bleak|mourn|desolat/.test(m)) return { tilt: 0.3, lift: -0.002, smile: -0.8, open: 0 };
  if (/anger|fury|rage|hostile|determin|fierce|grim|resolve|struggle|violent/.test(m)) return { tilt: -0.3, lift: -0.004, smile: -0.5, open: 0.1 };
  return { tilt: 0, lift: 0, smile: 0.1, open: 0 };
}
/** the faces now: from the mood of the passage being read (set each frame from the tone, so a face falls as the text darkens) */
let EXPR = exprOf((R.tones as any[] | undefined)?.[0]?.mood ?? "");

/** Extra people the judge asked for: stand about the real ones, a few paces out, in their own clothes. Same every frame. */
/** The extra people stand where they were put for this shot, not where the camera happens to be this frame: they must not slide through the room as it moves (or as the viewer drags it). */
const CROWD: { key: string; cam: V3 | null; look: V3 | null } = { key: "", cam: null, look: null };
function crowdAnchor(shotIdx: number, dirShot: any, takenOver: boolean, cam: V3, look: V3): [V3, V3] {
  const key = `${(R as any).id}|${shotIdx}`;
  if (!takenOver && (key !== CROWD.key || !CROWD.cam)) {
    CROWD.key = key;
    CROWD.cam = dirShot ? ([0, 1, 2].map((i) => (dirShot.from[i] + dirShot.to[i]) / 2) as V3) : [cam[0], cam[1], cam[2]];
    CROWD.look = dirShot ? ([0, 1, 2].map((i) => (dirShot.lookFrom[i] + dirShot.lookTo[i]) / 2) as V3) : [look[0], look[1], look[2]];
  }
  if (!CROWD.cam) { CROWD.cam = [cam[0], cam[1], cam[2]]; CROWD.look = [look[0], look[1], look[2]]; }
  return [CROWD.cam, CROWD.look as V3];
}
function crowdFigs(cam: V3, look: V3): any[] {
  const base = (R.figures as any[]).find((x) => !x.onMachine);
  if (!base || crowdN <= 0) return [];
  const coats = ["#6b4a3a", "#3f4f63", "#6a5d3c", "#57404f", "#47603f", "#7a6a52"];
  const out: any[] = [];
  // across the view, beyond the people already there: left and right of the line of sight, each a little further back
  let dx = look[0] - cam[0], dz = look[2] - cam[2];
  const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
  const sx = -dz, sz = dx; // sideways
  for (let i = 0; i < crowdN; i++) {
    const side = (i % 2 === 0 ? 1 : -1) * (0.85 + Math.floor(i / 2) * 0.7);
    const back = 1.6 + (i % 3) * 0.9 + Math.floor(i / 2) * 0.6;
    let x = base.x + sx * side + dx * back, z = base.z + sz * side + dz * back;
    for (const a of R.assets as any[]) { const ddx = x - a.pos[0], ddz = z - a.pos[2], dd = Math.hypot(ddx, ddz); if (dd < 1.3) { const u = dd > 1e-3 ? 1.3 / dd : 1; x = a.pos[0] + (dd > 1e-3 ? ddx * u : 1.3); z = a.pos[2] + (dd > 1e-3 ? ddz * u : 0); } } // not inside the furniture
    if (R.room) { x = Math.max(-R.room.w / 2 + 0.7, Math.min(R.room.w / 2 - 0.7, x)); z = Math.max(-R.room.d / 2 + 0.7, Math.min(R.room.d / 2 - 0.7, z)); }
    out.push({ ...base, ref: `extra${i}`, x, z, walk: null, yaw: Math.atan2(cam[0] - x, cam[2] - z), pose: "standing", kind: i % 3 === 1 ? "woman" : "man", look: { ...(base.look ?? {}), coat: coats[i % coats.length] }, scale: 0.95 + (i % 4) * 0.03 });
  }
  return out;
}
const GESTS = new Set(["gesture", "wave", "point", "drink", "sing", "cheer", "slam", "clap", "shrug", "nod", "bow", "cover_face", "draw", "shake_fist", "beckon", "think", "laugh", "plead"]);


// ---- animals: built from the book's description (species, colours, ears, tail, what they wear), walking on four legs or two, with the people's acts
function Blob({ p, r, c, q, rough = 0.92 }: { p: V3; r: V3; c: string; q?: any; rough?: number }) {
  return (
    <Entity transform={at(p[0], p[1], p[2], q).withScale(r)}>
      <Mesh3d>
        <Sphere radius={1} />
        <StandardMaterial base_color={c} perceptual_roughness={rough} metallic={0} reflectance={0.05} />
      </Mesh3d>
    </Entity>
  );
}
/** Any rig (src/lib/rigs.ts) walked, turned, flapped and wagged by what each part says it is: a rabbit, a dragon, an angel, a talking teapot. */
function RigFig({ fig, ax, az, yawA, walking, f, ges, look }: { fig: any; ax: number; az: number; yawA: number; walking: boolean; f: number; ges: { k: string; e: number } | null; look: number }) {
  const rig = fig.rig;
  const gait: string = rig.gait;
  const H: number = rig.height;
  const ph = f * (gait === "fly" ? 0.5 : 0.34);
  const sw = walking ? Math.sin(ph) : 0;
  const hop = ges && /cheer|laugh|clap|wave/.test(ges.k) ? Math.abs(Math.sin(f * 0.28)) * 0.1 * H * ges.e : 0;
  const bob = (gait === "hop" ? (walking ? Math.abs(Math.sin(ph)) * 0.22 * H : 0) : walking ? Math.abs(Math.sin(ph)) * 0.035 * H : Math.sin(f * 0.07) * 0.008 * H) + (gait === "fly" ? 0.0 : 0) + hop;
  const nod = ges ? Math.sin(f * 0.22) * 0.14 * ges.e : 0;
  const peck = gait === "walk" && !walking ? Math.max(0, Math.sin(f * 0.09 + 1)) ** 6 * 0.0 : 0;
  const turn = look * 0.55 + Math.sin(f * 0.031) * 0.08;
  const wag = Math.sin(f * (walking ? 0.5 : 0.11)) * (walking ? 0.35 : 0.16);
  const flap = gait === "fly" ? Math.sin(f * 0.6) * 0.9 : ges && /cheer|wave|clap/.test(ges.k) ? Math.sin(f * 0.6) * 0.8 * ges.e : Math.sin(f * 0.05) * 0.04;
  const kids = new Map<string | null, any[]>();
  const depth = new Map<string, number>();
  for (const q of rig.parts as any[]) {
    (kids.get(q.parent) ?? kids.set(q.parent, []).get(q.parent)!).push(q);
    depth.set(q.id, (q.parent ? depth.get(q.parent) ?? 0 : 0) + (q.role === "seg" ? 1 : 0));
  }
  const anim = (q: any): [number, number, number] => {
    switch (q.role) {
      case "leg": case "arm": {
        const sg = q.phase ? -1 : 1;
        if (gait === "hop") return [walking ? Math.sin(ph) * 0.5 : 0, 0, 0];
        if (gait === "fly") return [0.7, 0, 0];
        return [sg * sw * (q.role === "arm" ? 0.5 : 0.75), 0, (q.role === "arm" && ges ? (q.side ?? 1) * Math.sin(f * 0.3) * 0.5 * ges.e : 0)];
      }
      case "wing": return [0, 0, (q.side ?? 1) * (0.25 + flap)];
      case "head": return [nod + peck, turn, 0];
      case "tail": return [0, wag, 0];
      case "ear": return [0, 0, (q.side ?? 1) * Math.sin(f * 0.13 + (q.side ?? 1)) * 0.05];
      case "jaw": return [ges ? Math.abs(Math.sin(f * 0.4)) * 0.3 * ges.e : 0, 0, 0];
      case "seg": return [0, Math.sin(ph * 1.5 - (depth.get(q.id) ?? 0) * 0.9) * (walking ? 0.35 : 0.12), 0];
      default: return [0, 0, 0];
    }
  };
  const node = (q: any): any => {
    const a = anim(q), r0 = q.r ?? [0, 0, 0], o = q.o ?? [0, 0, 0];
    const t = at(q.p[0], q.p[1], q.p[2], rot(r0[0] + a[0], r0[1] + a[1], r0[2] + a[2]));
    const mat = <StandardMaterial base_color={q.c} perceptual_roughness={q.m ? 0.35 : 0.92} metallic={q.m ? 1 : 0} reflectance={0.05} />;
    const shape =
      q.s === "ell" ? (
        <Entity transform={at(o[0], o[1], o[2]).withScale([q.d[0], q.d[1], q.d[2]])}><Mesh3d><Sphere radius={1} />{mat}</Mesh3d></Entity>
      ) : (
        <Mesh3d transform={at(o[0], o[1], o[2])}>
          {q.s === "box" ? <Cuboid half_size={[q.d[0] / 2, q.d[1] / 2, q.d[2] / 2]} /> : q.s === "cyl" ? <Cylinder radius={q.d[0]} half_height={q.d[1] / 2} /> : <Cone radius={q.d[0]} height={q.d[1]} />}
          {mat}
        </Mesh3d>
      );
    return <Entity key={q.id} transform={t}>{shape}{(kids.get(q.id) ?? []).map(node)}</Entity>;
  };
  return <Entity transform={at(ax, bob, az, rot(0, yawA))}>{(kids.get(null) ?? []).map(node)}</Entity>;
}

/** A real low-poly animal or creature (a glTF from creatures/), turned to face where it goes and playing its idle or walking clip. */
function ModelBeast({ fig, ax, az, yawA, walking, f, ges }: { fig: any; ax: number; az: number; yawA: number; walking: boolean; f: number; ges: { k: string; e: number } | null }) {
  const m = fig.creature.modelInfo;
  const jumping = !!(ges && /cheer|laugh|clap|wave/.test(ges.k) && m.jump);
  const clip: string | undefined = jumping ? m.jump : walking ? m.walk : m.idle;
  const hop = jumping ? 0 : Math.sin(f * 0.07) * 0.004;
  return (
    <Entity transform={at(ax, hop, az, rot(0, yawA, 0))}>
      <Model src={media(m.file)} rotation={[0, m.yaw, 0]} scale={m.scale} animation={clip} time={(f / 30) * (walking ? 1.2 : 1)} loop />
    </Entity>
  );
}
/** A long-winged sea bird hanging on the air beside its place: a few slow beats, then a glide. */
function Seabird({ fig, ax, az, yawA, f }: { fig: any; ax: number; az: number; yawA: number; f: number }) {
  const span: number = fig.creature.wings, s = span / 2;
  const t = f / R.fps;
  const beat = 0.2 + 0.8 * smooth(0.1, 0.7, Math.sin(t * 0.75)); // flapping fades in and out
  const w = t * 5.2;
  const a1 = 0.2 + 0.34 * beat * Math.sin(w), a2 = -0.14 + 0.38 * beat * Math.sin(w - 1.1);
  const y = 1.5 + Math.sin(t * 0.9) * 0.12 - 0.05 * beat * Math.sin(w);
  const white = fig.creature.body ?? "#e9e6df", tip = "#4a4a50";
  // turned nearly to the camera and nose up, so the whole span shows against the sky whichever way it was going
  const toCam = Math.atan2(C0[0] - ax, C0[2] - az), side = Math.sin(yawA - toCam) < 0 ? -1 : 1;
  return (
    <Entity transform={at(ax + Math.sin(t * 0.37) * 0.16, y, az + Math.cos(t * 0.29) * 0.12, Quat.fromEuler("YXZ", -0.5, toCam + side * 0.2, Math.sin(t * 0.6) * 0.14))}>
      <Blob p={[0, 0, 0]} r={[0.085 * s, 0.085 * s, 0.27 * s]} c={white} />
      <Blob p={[0, 0.05 * s, 0.26 * s]} r={[0.062 * s, 0.06 * s, 0.08 * s]} c={white} />
      <Blob p={[0, 0.035 * s, 0.37 * s]} r={[0.022 * s, 0.024 * s, 0.085 * s]} c="#c9a45a" />
      <Blob p={[0, 0.022 * s, 0.435 * s]} r={[0.016 * s, 0.026 * s, 0.018 * s]} c="#c9a45a" />
      <Blob p={[0, 0, -0.29 * s]} r={[0.085 * s, 0.018 * s, 0.14 * s]} c={white} />
      {[-1, 1].map((sd) => (
        <Entity key={sd} transform={at(sd * 0.06 * s, 0.025 * s, 0.03 * s, rot(0, 0, sd * a1))}>
          <Blob p={[sd * 0.24 * s, 0, 0]} r={[0.31 * s, 0.036 * s, 0.13 * s]} c={white} />
          <Entity transform={at(sd * 0.47 * s, 0, 0, rot(0, sd * 0.22, sd * a2))}>
            <Blob p={[sd * 0.2 * s, 0, -0.015 * s]} r={[0.3 * s, 0.028 * s, 0.1 * s]} c={white} />
            <Blob p={[sd * 0.46 * s, 0, -0.05 * s]} r={[0.13 * s, 0.016 * s, 0.04 * s]} c={tip} />
          </Entity>
        </Entity>
      ))}
    </Entity>
  );
}

type Q4 = [number, number, number, number];
const qMul = (a: Q4, b: Q4): Q4 => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
/** how much of the idle clip each joint takes (the legs and hips take none: a sitter's stay seated, feet stay planted) */
const ALIVE = (n: string) => {
  const j = somaName(n); // (the clips name a body's joints as the character tool does: pelvis, spine_01, thigh_l...)
  return /^(Spine[12]|Chest|Neck[12]|Head)$/.test(j) ? 1 : /Shoulder$/.test(j) ? 0.5 : /Arm$/.test(j) ? 0.12 : /Hand/.test(j) ? 0.15 : 0;
};
/** a held pose given the clip's own changes since its first frame; the clip is run there and back, so it never jumps */
function alive(P: any, clip: any, t: number, w: number): any {
  const joints: string[] = (clipsMan as any).joints;
  const len = (clip.frames - 1) / clip.fps;
  const x = t % (2 * len);
  const now = clipPose(clip, x < len ? x : 2 * len - x) as any, first = clipPose(clip, 0) as any;
  return {
    ...P,
    turns: (P.turns as Q4[]).map((q, i) => {
      const g = ALIVE(joints[i] ?? "") * w;
      if (!g) return q;
      const a = first.turns[i] as Q4;
      let d = qMul([-a[0], -a[1], -a[2], a[3]], now.turns[i] as Q4);
      if (d[3] < 0) d = [-d[0], -d[1], -d[2], -d[3]];
      const s: Q4 = [d[0] * g, d[1] * g, d[2] * g, 1 + (d[3] - 1) * g];
      const l = Math.hypot(...s) || 1;
      return qMul(q, [s[0] / l, s[1] / l, s[2] / l, s[3] / l]);
    }),
  };
}

function Figure({ fig, f, p, leverA = 0 }: { fig: any; f: number; p: number; leverA?: number }) {
  const eloi = fig.kind === "eloi";
  const woman = fig.kind === "woman";
  const man = !eloi && !woman;
  const C = PAL[fig.kind] ?? PAL.generic;
  const skin = { base_color: SKIN, perceptual_roughness: 0.62 };
  const hairM = { base_color: C.hair, perceptual_roughness: 0.82 };
  const hipY = 0.98;
  const ph = f * 0.3;
  const sw = Math.sin(ph);
  const breathe = Math.sin(f * 0.07) * 0.012;
  // what the character is doing right now: the base pose, then their acting cues (sit, stand, walk_to, reach...) blended over time
  const acts: any[] = fig.acts ?? [];
  let pose: string = fig.pose;
  let from: string = fig.pose;
  let k = 1;
  // someone who comes in later walks to their mark as they arrive, and then stands there
  const wp = fig.walk && fig.enter && R.interior ? smooth(fig.enter, fig.enter + 0.15, p) : p;
  let ax = fig.walk ? mix(fig.walk[0], fig.walk[2], wp) : fig.x;
  let az = fig.walk ? mix(fig.walk[1], fig.walk[3], wp) : fig.z;
  let yawA: number = fig.yaw;
  if (fig.walk && fig.enter && R.interior) {
    yawA = Math.atan2(fig.walk[2] - fig.walk[0], fig.walk[3] - fig.walk[1]);
    if (wp >= 1) { pose = from = "standing"; yawA = -Math.PI / 2; }
  }
  let reachR = 0;
  let lever = 0;
  let ges: { k: string; e: number } | null = null; // the action playing now (sing, drink, slam, point, ...), and how strongly
  let look = 0;
  for (const a of acts) {
    if (p < a.p0) break;
    const q = clamp((p - a.p0) / Math.max(1e-4, a.p1 - a.p0));
    const env = smooth(0, 0.18, q) * (1 - smooth(0.82, 1, q));
    if (a.do === "sit" || a.do === "stand" || a.do === "crouch") {
      from = pose;
      pose = a.do === "sit" ? "seated" : a.do === "crouch" ? "crouch" : "standing";
      k = smooth(a.p0, a.p0 + 0.035, p);
    } else if (a.do === "walk_to" && a.tx !== undefined && a.tz !== undefined) {
      const sx = ax;
      const sz = az;
      yawA = Math.atan2(a.tx - sx, a.tz - sz);
      if (q < 1) {
        ax = mix(sx, a.tx, smooth(0, 1, q));
        az = mix(sz, a.tz, smooth(0, 1, q));
        from = pose === "walking" ? from : pose;
        pose = "walking";
        k = smooth(a.p0, a.p0 + 0.03, p);
      } else {
        ax = a.tx;
        az = a.tz;
        from = "walking";
        pose = "standing";
        k = smooth(a.p1, a.p1 + 0.03, p);
      }
    } else if (a.do === "turn" && a.tx !== undefined && a.tz !== undefined) {
      yawA = mix(yawA, Math.atan2(a.tx - ax, a.tz - az), smooth(a.p0, a.p0 + 0.04, p));
    } else if (a.do === "look_at") look = env * (a.tx !== undefined && a.tx < ax ? -1 : 1);
    else if (a.do === "reach") reachR = env;
    else if (a.do === "use_lever") lever = env;
    else if (GESTS.has(a.do) && env > 0.001) ges = { k: a.do === "gesture" ? "talk" : a.do, e: env };
  }
  const walking = pose === "walking" || (from === "walking" && k < 0.5);
  if (fig.kind === "creature" && fig.creature?.wings) return <Seabird fig={fig} ax={ax} az={az} yawA={yawA} f={f} />;
  if (fig.kind === "creature" && fig.creature?.modelInfo) return <ModelBeast fig={fig} ax={ax} az={az} yawA={yawA} walking={walking} f={f} ges={ges} />;
  if (fig.kind === "creature") return <RigFig fig={fig} ax={ax} az={az} yawA={yawA} walking={walking} f={f} ges={ges} look={look} />;
  const seated = pose === "seated" || (from === "seated" && k < 0.5);
  const crouch = pose === "crouch";
  // sitting with no machine under him: on a bench or chair if one stands right there, otherwise on the ground (legs out front)
  const nearSeat = !fig.onMachine && (R.assets as any[]).some((a) => /bench|chair|stool|seat|sofa|couch/.test(a.label ?? "") && Math.hypot(a.pos[0] - ax, a.pos[2] - az) < 1.2);
  const gnd = !fig.onMachine && !nearSeat;
  // reaching for the lever: the right arm follows its angle, the left rests on the other lever
  const reach = seated ? 0.3 * leverA : 0;
  // something to rest the hands on, within reach in front of a sitter
  const atTable = (R.assets as any[]).some((a) => /desk|table|counter|workbench/.test(a.label ?? "") && Math.hypot(a.pos[0] - ax - 0.55 * Math.sin(yawA), a.pos[2] - az - 0.55 * Math.cos(yawA)) < 0.65);
  const poseA = (name: string) => {
    const w = name === "walking";
    const sd = name === "seated";
    const cr = name === "crouch";
    const g = sd && gnd;
    return {
      hipL: w ? -0.55 * sw : g ? -1.5 : sd ? -1.42 : cr ? -1.25 : 0.03,
      hipR: w ? 0.55 * sw : g ? -1.5 : sd ? -1.42 : cr ? -1.25 : -0.03,
      kneeL: w ? 0.12 + 0.65 * Math.max(0, Math.cos(ph)) : g ? 0.15 : sd ? 1.35 : cr ? 2.2 : 0.06,
      kneeR: w ? 0.12 + 0.65 * Math.max(0, -Math.cos(ph)) : g ? 0.25 : sd ? 1.35 : cr ? 2.2 : 0.08,
      shL: w ? 0.42 * sw : g ? 0.5 : sd ? (atTable ? -0.9 : -0.2) : cr ? -0.5 : -0.05 + Math.sin(f * 0.04) * 0.012,
      shR: w ? -0.42 * sw : g ? 0.4 : sd ? (atTable || fig.onMachine ? -0.9 : -0.27) - reach : cr ? -0.5 : -0.07 - Math.sin(f * 0.04) * 0.012,
      elL: w ? -0.3 : g ? -0.25 : sd ? (atTable ? -0.85 : -0.78) : -0.22,
      elR: w ? -0.3 : g ? -0.25 : sd ? (atTable || fig.onMachine ? -0.85 : -0.66) + reach * 0.8 : -0.25,
      lean: g ? 0.04 : sd ? (atTable ? -0.12 : -0.05) : cr ? -0.35 : w ? -0.06 : 0,
      twist: w ? 0.09 * sw : 0,
      root: sd ? (g ? 0.1 : nearSeat ? 0.5 : 0.78) - hipY : cr ? -0.42 : 0,
    };
  };
  const PA = poseA(from);
  const PB = poseA(pose);
  const A = { hipL: mix(PA.hipL, PB.hipL, k), hipR: mix(PA.hipR, PB.hipR, k), kneeL: mix(PA.kneeL, PB.kneeL, k), kneeR: mix(PA.kneeR, PB.kneeR, k), shL: mix(PA.shL, PB.shL, k), shR: mix(PA.shR, PB.shR, k), elL: mix(PA.elL, PB.elL, k), elR: mix(PA.elR, PB.elR, k), lean: mix(PA.lean, PB.lean, k), twist: mix(PA.twist, PB.twist, k) };
  // transient gestures on top
  // working a lever, with no lever there (a person at some task): the hands busy low down, not an arm held out
  const machineHand = !!fig.onMachine || R.hero.kind === "time_machine";
  A.shR += -1.35 * reachR - (machineHand ? 0.9 : 0.3) * lever;
  A.elR += -0.25 * reachR + (machineHand ? 0.3 : -0.35 + Math.sin(f * 0.19) * 0.16) * lever;
  if (!machineHand && lever > 0.001) { A.shL -= 0.22 * lever; A.elL += (-0.3 + Math.sin(f * 0.13 + 2) * 0.12) * lever; }
  A.lean += -0.1 * lever + 0.04 * reachR;
  let gHead = 0; // what an action does to the head (negative looks up)
  {
    // the mood in the body (a face is small on screen; a bowed head or a hunched back is not): grief bows the head and rounds the back,
    // fear hunches and draws the arms in, anger squares up, joy lifts the head
    const low = Math.max(0, -EXPR.smile), worry = Math.max(0, EXPR.tilt) / 0.3, hard = Math.max(0, -EXPR.tilt) / 0.3, fear = worry * clamp(EXPR.open / 0.35);
    gHead += 0.26 * low * worry * (1 - fear * 0.6) - 0.07 * Math.max(0, EXPR.smile) + 0.06 * hard;
    A.lean += -0.09 * low * worry - 0.05 * hard;
    if (pose === "standing" && !ges) { A.elL += -0.55 * fear; A.elR += -0.55 * fear; A.shL += -0.12 * fear; A.shR += -0.12 * fear; }
  }
  if (ges) {
    // every figure acts in its own way: which hand, how fast, where in the beat
    let hs = 7;
    for (let i = 0; i < String(fig.ref).length; i++) hs = (hs * 31 + String(fig.ref).charCodeAt(i)) >>> 0;
    const rightHand = (hs & 1) === 0, fr = 0.8 + (hs % 7) * 0.07, t = f * 0.05 * fr + (hs % 13), e = ges.e;
    const arm = (sh: number, el: number, w = e) => {
      if (rightHand) { A.shR = mix(A.shR, sh, w); A.elR = mix(A.elR, el, w); } else { A.shL = mix(A.shL, sh, w); A.elL = mix(A.elL, el, w); }
    };
    const other = (sh: number, el: number, w = e) => {
      if (rightHand) { A.shL = mix(A.shL, sh, w); A.elL = mix(A.elL, el, w); } else { A.shR = mix(A.shR, sh, w); A.elR = mix(A.elR, el, w); }
    };
    const both = (sh: number, el: number, w = e) => { arm(sh, el, w); other(sh, el, w); };
    switch (ges.k) {
      case "wave": arm(-2.4 + Math.sin(f * 0.4 * fr) * 0.35, -1.1 + Math.sin(f * 0.4 * fr) * 0.4); break;
      case "talk": arm(-1.0 + Math.sin(t * 1.7) * 0.18, -1.0 + Math.sin(t * 2.3) * 0.3, 0.85 * e); gHead += Math.sin(t * 2) * 0.04 * e; break;
      case "point": arm(-1.55, -0.12); A.lean += 0.04 * e; break;
      case "drink": arm(-1.15, -2.2 + Math.sin(t * 0.9) * 0.1); gHead -= 0.2 * e; break;
      case "sing": arm(-1.5 + Math.sin(t * 2.2) * 0.5, -0.8); other(-0.6 + Math.sin(t * 2.2 + 1) * 0.3, -0.5, 0.8 * e); A.lean += -0.06 * e + Math.sin(t * 1.1) * 0.03 * e; gHead -= 0.14 * e; break;
      case "cheer": both(-2.5 + Math.sin(t * 5) * 0.15, -0.5); A.lean += -0.05 * e; gHead -= 0.15 * e; break;
      case "slam": { const b = Math.pow(Math.max(0, Math.sin(t * 1.6)), 6); arm(-1.7 + 1.3 * b, -0.5); A.lean += 0.08 * b * e; break; }
      case "clap": both(-1.2, -1.6 + Math.sin(t * 7) * 0.35); break;
      case "shrug": both(-0.35, -1.0 + Math.sin(t) * 0.05); A.lean += -0.03 * e; break;
      case "nod": gHead += Math.sin(t * 2.5) * 0.16 * e; break;
      case "bow": A.lean += 0.55 * e; gHead += 0.2 * e; break;
      case "cover_face": arm(-1.8, -2.4); gHead += 0.2 * e; break;
      case "draw": arm(-1.8, -0.35); A.lean += 0.05 * e; break;
      case "shake_fist": arm(-2.1 + Math.sin(f * 0.5) * 0.15, -1.3 + Math.sin(f * 0.5) * 0.2); A.lean += 0.05 * e; break;
      case "beckon": arm(-1.35, -1.3 + Math.sin(t * 3.5) * 0.45); break;
      case "think": arm(-1.25, -2.45); gHead += 0.12 * e; break;
      case "laugh": A.lean += -0.08 * e + Math.sin(f * 0.6) * 0.05 * e; gHead -= 0.2 * e; both(-0.25, -0.9, 0.5 * e); break;
      case "plead": both(-1.1, -2.0); break;
    }
  }
  let gazeY = 0;
  if (!walking && !ges && lever < 0.05 && reachR < 0.05 && !fig.onMachine) {
    let hs = 11;
    for (let i = 0; i < String(fig.ref).length; i++) hs = (hs * 31 + String(fig.ref).charCodeAt(i)) >>> 0;
    const T = 6.5, t = f / R.fps + (hs % 50) / 10, n = Math.floor(t / T), u = (t - n * T) / T;
    const e = smooth(0.12, 0.34, u) * (1 - smooth(0.62, 0.86, u));
    switch ((hs + n * 7) % 5) {
      case 0: gazeY = 0.65 * e; A.twist += 0.1 * e; break; // looks off to one side
      case 1: gazeY = -0.55 * e; A.lean += -0.05 * e; break; // and the other
      case 2: A.shR = mix(A.shR, -0.95, e); A.elR = mix(A.elR, -2.15, e); gHead += 0.1 * e; break; // a hand to the chin
      case 3: A.lean += (seated ? -0.2 : 0.06) * e; gHead += 0.16 * e; break; // bends over a thought
      default: gHead -= 0.16 * e; A.lean += 0.07 * e; A.shL = mix(A.shL, A.shL - 0.2, e); break; // sits back, looks up
    }
  }
  const bob = walking ? Math.abs(Math.cos(ph)) * 0.03 : Math.sin(f * 0.05) * 0.004;
  const sway = walking ? Math.sin(ph) * 0.02 : Math.sin(f * 0.03) * 0.008;
  const rootY = mix(PA.root, PB.root, k) + bob;
  const px = ax + sway;
  const pz = az;
  const sc = fig.scale;
  // blinking: every few seconds, a quick close (each figure on its own beat)
  const bt = (f + (fig.x * 37 + 11) * 13) % (96 + ((fig.z * 29) | 0 & 15));
  const bl = bt < 5 ? Math.sin((Math.PI * bt) / 5) : 0;
  const headYaw = Math.sin(f * 0.02 + 1) * 0.14 + (seated ? 0 : -0.05) + look * 0.8 + gazeY;
  const headPitch = (seated ? 0.12 + 0.08 * Math.abs(leverA) : 0.03 + Math.sin(f * 0.031) * 0.02) + gHead;
  const tailSwing = 0.12 + (walking ? 0.25 * Math.abs(sw) : 0) + Math.sin(f * 0.05) * 0.02;

  // A deliberate, stylised figure: smooth clay-like ellipsoids that overlap at the joints (so there are no seams), matte colour, simple shapes
  // for clothes. Which period it is comes from the clothes' shapes and colours, not from detail.
  const clay = (c: string, r = 0.85) => ({ base_color: c, perceptual_roughness: r });
  const E = ({ x = 0, y = 0, z = 0, rx, ry, rz, m, q }: { x?: number; y?: number; z?: number; rx: number; ry: number; rz: number; m: any; q?: any }) => (
    <Mesh3d transform={at(x, y, z, q).withScale([rx, ry, rz])}>
      <Sphere radius={1} />
      <StandardMaterial {...m} />
    </Mesh3d>
  );
  const pantsM = eloi ? skin : clay(C.pants);
  const shoeM = clay(eloi ? "#9a7a52" : "#2f241d", 0.55);
  const Leg = ({ x, hip, knee, ank }: { x: number; hip: number; knee: number; ank: number }) => (
    <Entity transform={at(x, hipY, 0, rot(hip))}>
      <E y={-0.2} rx={0.092} ry={0.27} rz={0.095} m={pantsM} />
      <Entity transform={at(0, -0.45, 0, rot(knee))}>
        <E y={-0.01} rx={0.07} ry={0.075} rz={0.072} m={pantsM} />
        <E y={-0.22} rx={0.066} ry={0.255} rz={0.07} m={pantsM} />
        <Entity transform={at(0, -0.46, 0.0, rot(ank))}>
          <E y={-0.025} z={0.06} rx={0.058} ry={0.05} rz={0.13} m={shoeM} />
        </Entity>
      </Entity>
    </Entity>
  );

  const Arm = ({ x, sh, el }: { x: number; sh: number; el: number }) => (
    <Entity transform={at(x, 0.482, 0, rot(sh, 0, x < 0 ? 0.04 : -0.04))}>
      <E rx={0.056} ry={0.056} rz={0.056} m={clay(C.coat)} />
      <E y={-0.15} rx={0.054} ry={0.17} rz={0.056} m={clay(C.coat)} />
      <Entity transform={at(0, -0.3, 0, rot(el))}>
        <E rx={0.05} ry={0.05} rz={0.05} m={clay(C.coat)} />
        <E y={-0.14} rx={0.046} ry={0.165} rz={0.047} m={clay(C.coat)} />
        <E y={-0.315} z={0.005} rx={0.04} ry={0.058} rz={0.03} m={skin} />
      </Entity>
    </Entity>
  );

  // ---- a person: an Anny body held in the pose the acting values describe
  {
    const bodyName = woman ? "woman" : eloi ? "kid" : "man";
    const LK = fig.look as any; // per-character colours (resolver: personLook)
    const tint = fig.look?.coat ?? (woman ? "#7a5590" : "#b78fd0"); // the dress and the tunic, as painted on the bodies
    const skel = BODIES[bodyName];
    const dirA = (s: number, a: number, side: number): [number, number, number] => [side, -Math.cos(a), -Math.sin(a)]; // a limb hanging from a joint, swung by a (negative = forward)
    const out = 0.1; // arms hang a little away from the body
    const aims: Record<string, [number, number, number]> = {
      RightLeg: dirA(0, A.hipL, 0),
      RightShin: dirA(0, A.hipL + A.kneeL + (seated && fig.onMachine ? 0.5 : 0), 0),
      LeftLeg: dirA(0, A.hipR, 0),
      LeftShin: dirA(0, A.hipR + A.kneeR + (seated && fig.onMachine ? 0.5 : 0), 0),
      RightArm: dirA(0, A.shL, -out),
      RightForeArm: dirA(0, A.shL + A.elL, -out * 0.6),
      LeftArm: dirA(0, A.shR, out),
      LeftForeArm: dirA(0, A.shR + A.elR, out * 0.6),
      Chest: [0, Math.cos(A.lean + (fig.look?.old ? -0.16 : 0)), Math.sin(A.lean + (fig.look?.old ? -0.16 : 0))],
      Head: [Math.sin(headYaw) * 0.6, Math.cos(headPitch), Math.sin(headPitch) * 0.8],
    };
    // the clothes and hair are painted on the body (scripts/dress-people.py): vertex colours, so they move exactly with the skin
    let P = held(skel, aims);
    // walking: the motion-captured walk, in place (the figure itself is moved by the scene), blended in as the pose changes to and from it
    const wk = pose === "walking" ? k : from === "walking" ? 1 - k : 0;
    if (wk > 0.001) {
      const wc = CLIPS[bodyName].get("walk");
      if (wc) {
        const wp = clipPose(wc, (f / R.fps) * (eloi ? 1.25 : 1), { loop: true });
        const root = wp.root;
        P = blend(P, { ...wp, root: [0, root[1], 0] } as any, wk);
      }
    }
    const idle = CLIPS[bodyName].get("idle");
    if (idle && wk < 0.999) P = alive(P, idle, f / R.fps + ((fig.x * 7.3 + fig.z * 3.1 + 40) % 11), 1 - wk);
    // a dress or tunic has volume the painted body lacks: a skirt hung from the hips (in the skin's own frame)
    let skirt: any = null;
    {
      const hp = ((skinJoints(skel, annyPose(skel, P)) as any[]).find((j) => j.name === "pelvis")?.pos ?? [0, 1, 0]) as V3;
      const hj = ((skinJoints(skel, annyPose(skel, P)) as any[]).find((j) => j.name === "head")?.pos ?? [0, 1.55, 0.03]) as V3; // (the base of the skull)
      skirt = (
        <Entity transform={at(px, rootY, pz, rot(0, yawA)).withScale([sc, sc, sc])}>
          {(() => {
            const sk = fig.look?.skirt;
            if (fig.look?.custom && !sk) return null; // dressed in trousers: no skirt
            if (sk && sk.len < 0.65 && seated) return null; // (coat tails, sat on)
            if (!sk && !woman && !eloi && !fig.look?.robe) return null; // a man in a coat and trousers: the painted jacket is his coat (a cone hung from the hips read as a skirt)
            const bottom = sk ? Math.max(0.02, 1.0 - sk.len) : 0;
            const cy = sk ? (bottom + 1.12) / 2 : fig.look?.robe && !woman ? 0.56 : hp[1] - (woman ? 0.36 : eloi ? 0.2 : 0.2);
            const cr = sk ? sk.flare : woman ? 0.4 : eloi ? 0.26 : fig.look?.robe ? 0.27 : 0.185;
            const ch = sk ? 1.12 - bottom : woman ? 0.92 : eloi ? 0.5 : fig.look?.robe ? 1.12 : 0.42;
            return (
              <Mesh3d transform={at(hp[0], cy, hp[2] + 0.015)}>
                <Cone radius={cr} height={ch} />
                <StandardMaterial base_color={sk?.c ?? tint} perceptual_roughness={0.95} metallic={0} reflectance={0.08} />
              </Mesh3d>
            );
          })()}
          {(fig.look?.items ?? []).map((it: any, n: number) => {
            const JN: Record<string, string> = { head: "head", chest: "spine_03", hips: "pelvis", back: "spine_02", hand_r: "hand_r", hand_l: "hand_l", feet: "foot_r" };
            const jt = (skinJoints(skel, annyPose(skel, P)) as any[]).find((j) => j.name === JN[it.at]);
            if (!jt) return null;
            const r = it.r ?? [0, 0, 0];
            const mat = <StandardMaterial base_color={it.c} perceptual_roughness={it.m ? 0.35 : 0.9} metallic={it.m ? 1 : 0} reflectance={0.08} />;
            return (
              <Entity key={`it${n}`} transform={at(jt.pos[0], jt.pos[1], jt.pos[2], jt.rot)}>
                {it.s === "ell" ? (
                  <Entity transform={at(it.p[0], it.p[1], it.p[2], rot(r[0], r[1], r[2])).withScale([it.d[0], it.d[1], it.d[2]])}><Mesh3d><Sphere radius={1} />{mat}</Mesh3d></Entity>
                ) : (
                  <Mesh3d transform={at(it.p[0], it.p[1], it.p[2], rot(r[0], r[1], r[2]))}>
                    {it.s === "box" ? <Cuboid half_size={[it.d[0] / 2, it.d[1] / 2, it.d[2] / 2]} /> : it.s === "cyl" ? <Cylinder radius={it.d[0]} half_height={it.d[1] / 2} /> : <Cone radius={it.d[0]} height={it.d[1]} />}
                    {mat}
                  </Mesh3d>
                )}
              </Entity>
            );
          })}
          {LANTERN && !fig.look?.headcloth && !(fig.look?.items ?? []).some((it: any) => it.at === "head") && (() => {
            // in silhouette only the outline tells who this is: hair and beard are given shape, turning with the head
            const jt = (skinJoints(skel, annyPose(skel, P)) as any[]).find((j) => j.name === "head");
            if (!jt) return null;
            const beard = !!fig.look?.beard;
            const len = fig.look?.hairLen ?? (woman ? "bun" : fig.look?.old && beard ? "long" : "short");
            const hc = fig.look?.hair ?? C.hair;
            // a point on the head, in the body's frame: what hangs from it hangs straight down however the head is tipped
            const on = (x: number, y: number, z: number): V3 => {
              const q: any = jt.rot, [qx, qy, qz, qw] = Array.isArray(q) ? q : [q.x, q.y, q.z, q.w];
              const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
              return [jt.pos[0] + x + qw * tx + qy * tz - qz * ty, jt.pos[1] + y + qw * ty + qz * tx - qx * tz, jt.pos[2] + z + qw * tz + qx * ty - qy * tx];
            };
            const back = on(0, 0.085, -0.055), chin = on(0, 0.012, 0.085);
            return (
              <>
                <Entity transform={at(jt.pos[0], jt.pos[1], jt.pos[2], jt.rot)}>
                  {len !== "bald" && <Blob p={[0, 0.125, -0.012]} r={[0.098, 0.088, 0.112]} c={hc} />}
                  {len === "bun" && <Blob p={[0, 0.1, -0.125]} r={[0.058, 0.055, 0.055]} c={hc} />}
                  {beard && <Blob p={[0, 0.004, 0.09]} r={[0.064, 0.062, 0.062]} c={hc} />}
                </Entity>
                {len === "long" && <Blob p={[back[0], back[1] - 0.07, back[2]]} r={[0.098, 0.14, 0.085]} c={hc} />}
                {len === "long" && <Blob p={[back[0], back[1] - 0.17, back[2]]} r={[0.12, 0.085, 0.085]} c={hc} />}
                {beard && (fig.look?.longBeard ?? fig.look?.old) && <Blob p={[chin[0], chin[1] - 0.045, chin[2] + 0.005]} r={[0.056, 0.075, 0.052]} c={hc} />}
                {beard && (fig.look?.longBeard ?? fig.look?.old) && <Blob p={[chin[0], chin[1] - 0.11, chin[2] + 0.012]} r={[0.03, 0.07, 0.028]} c={hc} />}
              </>
            );
          })()}
          {fig.look?.headcloth && (
            <>
              <Blob p={[hj[0], hj[1] + 0.145, hj[2] - 0.01]} r={[0.112, 0.088, 0.12]} c={fig.look.headcloth} rough={0.95} />
              <Blob p={[hj[0], hj[1] + 0.02, hj[2] - 0.1]} r={[0.095, 0.17, 0.06]} c={fig.look.headcloth} rough={0.95} />
            </>
          )}
        </Entity>
      );
    }
    return (
      <>
        <Character body={bodyName} name={`${bodyName}-${String(fig.ref).replace(/[^a-z0-9]/gi, "")}-${Math.round((fig.x + 50) * 10)}`} pose={P} position={[px, rootY, pz]} yaw={yawA} scale={sc} outline={false} hair={false}>
          {LK ? (
            <>
              <StandardMaterial material="skin" base_color={LK.skin} perceptual_roughness={1} metallic={0} reflectance={0.02} />
              <StandardMaterial material="hair" base_color={LK.hair} perceptual_roughness={1} metallic={0} reflectance={0.02} />
              <StandardMaterial material="beard" base_color={LK.beard ? LK.hair : LK.skin} perceptual_roughness={1} metallic={0} reflectance={0.02} />
              <StandardMaterial material="eyew" base_color="#efeae0" perceptual_roughness={0.5} metallic={0} reflectance={0.3} />
              <StandardMaterial material="iris" base_color={LK.eyes ?? "#2a1f18"} perceptual_roughness={0.35} metallic={0} reflectance={0.5} />
              <StandardMaterial material="brow" base_color={LK.hair} perceptual_roughness={1} metallic={0} reflectance={0.02} />
              <StandardMaterial material="lips" base_color={LK.beard ? LK.hair : LK.lips ?? "#b0665c"} perceptual_roughness={0.6} metallic={0} reflectance={0.15} />
              <StandardMaterial material="belt" base_color="#2e2118" perceptual_roughness={0.7} metallic={0} reflectance={0.2} />
              <StandardMaterial material="coat" base_color={LK.coat} perceptual_roughness={1} metallic={0} reflectance={0.02} />
              <StandardMaterial material="vest" base_color={LK.vest} perceptual_roughness={1} metallic={0} reflectance={0.02} />
              <StandardMaterial material="trou" base_color={LK.trou} perceptual_roughness={1} metallic={0} reflectance={0.02} />
              <StandardMaterial material="boot" base_color={LK.boot} perceptual_roughness={1} metallic={0} reflectance={0.02} />
            </>
          ) : null}
        </Character>
        {skirt}
      </>
    );
  }
  return (
    <Entity transform={at(px, rootY, pz, rot(0, yawA)).withScale([sc, sc, sc])}>
      <Leg x={-0.095} hip={A.hipL} knee={A.kneeL} ank={walking ? -A.hipL * 0.4 : seated ? 0.1 : 0} />
      <Leg x={0.095} hip={A.hipR} knee={A.kneeR} ank={walking ? -A.hipR * 0.4 : seated ? 0.1 : 0} />
      {/* pelvis */}
      <E y={hipY + 0.03} rx={0.17} ry={0.12} rz={0.125} m={clay(eloi ? C.pants : C.coat)} />
      <Entity transform={at(0, hipY, 0, rot(A.lean, A.twist, 0))}>
        {/* waist, chest, shoulders: one smooth body */}
        <E y={0.15} rx={0.138} ry={0.15} rz={0.105} m={clay(C.coat)} />
        <E y={0.385} rx={0.175} ry={0.205 * (1 + breathe)} rz={0.122 + breathe} m={clay(C.coat)} />
        <E y={0.495} rx={0.215} ry={0.085} rz={0.105} m={clay(C.coat)} />
        {man ? (
          <>
            {/* the coat flares from the waist: a long skirt, open a little at the front over a pale waistcoat */}
            <E y={-0.1} rx={0.17} ry={0.22} rz={0.14} m={clay(C.coat)} />
            <E y={0.37} z={0.105} rx={0.07} ry={0.12} rz={0.028} m={clay(C.vest, 0.7)} />
            <Mesh3d transform={at(0, 0.545, 0.005)}>
              <Torus major_radius={0.062} minor_radius={0.017} />
              <StandardMaterial {...clay(C.shirt, 0.7)} />
            </Mesh3d>
          </>
        ) : null}
        {woman ? (
          <>
            <Mesh3d transform={at(0, -0.37, 0)}>
              <Cone radius={0.38} height={0.9} />
              <StandardMaterial {...clay(C.coat)} />
            </Mesh3d>
            <E y={0.52} z={0.07} rx={0.085} ry={0.04} rz={0.05} m={clay(C.shirt)} />
          </>
        ) : null}
        {eloi ? (
          <>
            <Mesh3d transform={at(0, -0.14, 0)}>
              <Cone radius={0.26} height={0.62} />
              <StandardMaterial {...clay(C.coat)} />
            </Mesh3d>
            <E y={0.1} rx={0.14} ry={0.025} rz={0.11} m={clay("#7a5a3a")} />
          </>
        ) : null}
        {/* neck and head */}
        <E y={0.6} rx={0.066} ry={0.075} rz={0.07} m={skin} />
        <Entity transform={at(0, 0.645, 0, rot(headPitch, headYaw, 0))}>
          {/* head: one egg, so there is no jaw seam */}
          <E y={0.105} rx={0.1} ry={0.122} rz={0.106} m={skin} />
          {/* nose: a bridge and a rounded tip, with dark nostrils */}
          <Mesh3d transform={at(0, 0.094, 0.094).withScale([0.8, 1.3, 1])}>
            <Sphere radius={0.0095} />
            <StandardMaterial {...skin} />
          </Mesh3d>
          <Mesh3d transform={at(0, 0.077, 0.1).withScale([1.15, 0.9, 1])}>
            <Sphere radius={0.0105} />
            <StandardMaterial {...skin} />
          </Mesh3d>
          {[-1, 1].map((sd) => (
            <Mesh3d key={"n" + sd} transform={at(sd * 0.0055, 0.072, 0.1075)}>
              <Sphere radius={0.0022} />
              <StandardMaterial base_color="#3a2420" perceptual_roughness={0.8} />
            </Mesh3d>
          ))}
          {[-1, 1].map((sd) => (
            <Entity key={sd} transform={at(0, 0, 0)}>
              {/* eye: white, iris, pupil, a catch-light, and a lid over the top */}
              <Mesh3d transform={at(sd * 0.037, 0.117, 0.087).withScale([1.15, 0.82 * (1 - 0.9 * bl), 0.6])}>
                <Sphere radius={0.0135} />
                <StandardMaterial base_color="#f2eee4" perceptual_roughness={0.25} />
              </Mesh3d>
              <Mesh3d transform={at(sd * 0.0365, 0.117, 0.0945).withScale([1, 1 - 0.9 * bl, 0.45])}>
                <Sphere radius={0.0075} />
                <StandardMaterial base_color={eloi ? "#5f86ad" : "#4a3626"} perceptual_roughness={0.2} />
              </Mesh3d>
              <Mesh3d transform={at(sd * 0.0365, 0.117, 0.0968).withScale([1, 1 - 0.9 * bl, 0.4])}>
                <Sphere radius={0.0038} />
                <StandardMaterial base_color="#0b0907" perceptual_roughness={0.15} />
              </Mesh3d>
              <Mesh3d transform={at(sd * 0.0345, 0.1195, 0.0985)}>
                <Sphere radius={0.0017} />
                <StandardMaterial base_color="#ffffff" perceptual_roughness={0.1} />
              </Mesh3d>
              <Mesh3d transform={at(sd * 0.037, 0.1245 - 0.006 * bl, 0.0865).withScale([1.25, 0.5 + 1.1 * bl, 0.62])}>
                <Sphere radius={0.0145} />
                <StandardMaterial {...skin} />
              </Mesh3d>
              {/* brow, tilted with the expression */}
              <Mesh3d transform={at(sd * 0.038, 0.1385 + EXPR.lift, 0.0865, rot(0, 0, sd * (-0.07 - EXPR.tilt)))}>
                <Cuboid half_size={[0.019, 0.003, 0.005]} />
                <StandardMaterial {...hairM} />
              </Mesh3d>
              {/* ear */}
              <Mesh3d transform={at(sd * 0.092, 0.1, 0.0).withScale([0.55, 1, 0.8])}>
                <Sphere radius={0.02} />
                <StandardMaterial {...skin} />
              </Mesh3d>
            </Entity>
          ))}
          {/* mouth: lips with a dark line between them */}
          <Mesh3d transform={at(0, 0.0565, 0.0975).withScale([1.2 * (1 + 0.25 * EXPR.smile), 0.3, 0.45])}>
            <Sphere radius={0.0135} />
            <StandardMaterial base_color="#a35f58" perceptual_roughness={0.45} />
          </Mesh3d>
          <Mesh3d transform={at(0, 0.0475 - 0.008 * EXPR.open, 0.0965).withScale([1.05 * (1 + 0.25 * EXPR.smile), 0.32, 0.45])}>
            <Sphere radius={0.0135} />
            <StandardMaterial base_color="#b0685f" perceptual_roughness={0.4} />
          </Mesh3d>
          <Mesh3d transform={at(0, 0.0522 - 0.004 * EXPR.open, 0.1).withScale([0.015 * (1 + 0.25 * EXPR.smile), 0.0011 + 0.0045 * EXPR.open, 0.0012])}>
            <Cuboid half_size={[1, 1, 1]} />
            <StandardMaterial base_color="#3d2321" perceptual_roughness={0.6} />
          </Mesh3d>
          {[-1, 1].map((sd) => (
            <Mesh3d key={"mc" + sd} transform={at(sd * 0.0165 * (1 + 0.25 * EXPR.smile), 0.0522 + 0.0065 * EXPR.smile, 0.0985)}>
              <Sphere radius={0.0022} />
              <StandardMaterial base_color="#a35f58" perceptual_roughness={0.45} />
            </Mesh3d>
          ))}
          {/* hair */}
          <Mesh3d transform={at(0, 0.17, -0.03).withScale([1, 0.7, 1])}>
            <Sphere radius={0.106} />
            <StandardMaterial {...hairM} />
          </Mesh3d>
          {man ? (
            <Mesh3d transform={at(0, 0.12, -0.06).withScale([0.95, 1, 0.8])}>
              <Sphere radius={0.1} />
              <StandardMaterial {...hairM} />
            </Mesh3d>
          ) : null}
          {woman ? (
            <>
              <Mesh3d transform={at(0, 0.2, -0.09)}>
                <Sphere radius={0.055} />
                <StandardMaterial {...hairM} />
              </Mesh3d>
              <Mesh3d transform={at(0, 0.1, -0.05).withScale([1.05, 1.1, 0.85])}>
                <Sphere radius={0.1} />
                <StandardMaterial {...hairM} />
              </Mesh3d>
            </>
          ) : null}
          {eloi ? (
            <Mesh3d transform={at(0, 0.11, -0.04).withScale([1.2, 1.15, 1.15])}>
              <Sphere radius={0.105} />
              <StandardMaterial {...hairM} />
            </Mesh3d>
          ) : null}
        </Entity>
        <Arm x={-0.185} sh={A.shL} el={A.elL} />
        <Arm x={0.185} sh={A.shR} el={A.elR} />
      </Entity>
    </Entity>
  );
}

function Machine({ p, f }: { p: number; f: number }) {
  const lever = beat("lever");
  const glowK = 0.8 + 7 * smooth(lever ?? 0, (lever ?? 0) + 0.25, p);
  const tumbleAt = beat("tumble");
  const tum = tumbleAt === undefined ? 0 : smooth(tumbleAt, tumbleAt + 0.12, p);
  const speed = R.sun.cycles > 0 ? smooth(0.1, 0.8, p) : 0;
  const rock = Math.sin(f * 0.9) * 0.03 * speed;
  const leverA = lever === undefined ? -0.5 : mix(-0.55, 0.5, smooth(lever, lever + 0.08, p));
  const dial = (R.sun.cycles > 0 ? p * p * 60 : p * 2) + f * 0.01;
  const rider = (R.figures as any[]).find((x) => x.onMachine);
  return (
    <Entity transform={at(tum * 1.6, 0.05 + tum * 0.1, tum * 0.8, rot(0, rock * 2, rock + tum * 1.25))}>
      {/* base: walnut deck on brass runners */}
      <Mesh3d transform={at(0, 0.34, 0)}>
        <Cuboid half_size={[1.0, 0.04, 0.62]} />
        <StandardMaterial base_color="#4a2f1d" perceptual_roughness={0.45} />
      </Mesh3d>
      {[-0.55, 0.55].map((z) => (
        <Mesh3d key={z} transform={at(0, 0.27, z).withRotation(rot(0, 0, Math.PI / 2))}>
          <Cylinder radius={0.035} half_height={1.08} />
          <StandardMaterial {...BRASS} />
        </Mesh3d>
      ))}
      {[-0.8, 0, 0.8].map((x) => (
        <Mesh3d key={x} transform={at(x, 0.2, 0)}>
          <Cuboid half_size={[0.03, 0.07, 0.6]} />
          <StandardMaterial {...BRASS} />
        </Mesh3d>
      ))}
      {/* ivory uprights with brass caps, nickel rails between */}
      {[[-0.85, -0.5], [-0.85, 0.5], [0.85, -0.5], [0.85, 0.5]].map(([x, z], i) => (
        <Entity key={i} transform={at(x, 0, z)}>
          <Mesh3d transform={at(0, 0.82, 0)}>
            <Cylinder radius={0.032} half_height={0.45} />
            <StandardMaterial {...ivory()} />
          </Mesh3d>
          <Mesh3d transform={at(0, 1.29, 0)}>
            <Sphere radius={0.05} />
            <StandardMaterial {...BRASS} />
          </Mesh3d>
          <Mesh3d transform={at(0, 0.37, 0)}>
            <Cylinder radius={0.05} half_height={0.03} />
            <StandardMaterial {...BRASS} />
          </Mesh3d>
        </Entity>
      ))}
      {[-0.5, 0.5].map((z) => (
        <Mesh3d key={z} transform={at(0, 1.2, z).withRotation(rot(0, 0, Math.PI / 2))}>
          <Cylinder radius={0.018} half_height={0.85} />
          <StandardMaterial {...NICKEL} />
        </Mesh3d>
      ))}
      {/* quartz rods: glass sleeve around a glowing core */}
      {[-0.28, 0.28].map((x) => (
        <Entity key={x} transform={at(x, 0.9, -0.44)}>
          <Mesh3d shadow={false}>
            <Cylinder radius={0.05} half_height={0.5} />
            <StandardMaterial base_color={Srgba.hex("#cfeeff").with_alpha(0.28)} alpha_mode="Blend" perceptual_roughness={0.04} />
          </Mesh3d>
          <Mesh3d shadow={false}>
            <Cylinder radius={0.022} half_height={0.48} />
            <StandardMaterial base_color="#e6fbff" unlit emissive={glow("#8ee8ff", glowK)} />
          </Mesh3d>
        </Entity>
      ))}
      {/* saddle on a post */}
      <Mesh3d transform={at(0, 0.5, 0.02)}>
        <Cylinder radius={0.05} half_height={0.16} />
        <StandardMaterial {...NICKEL} />
      </Mesh3d>
      <Mesh3d transform={at(0, 0.7, 0.04).withScale([0.34, 0.09, 0.42])}>
        <Sphere radius={1} />
        <StandardMaterial {...leather()} />
      </Mesh3d>
      {/* instrument post with two dials and two levers */}
      <Mesh3d transform={at(0, 0.62, 0.5)}>
        <Cuboid half_size={[0.34, 0.16, 0.05]} />
        <StandardMaterial base_color="#3a2418" perceptual_roughness={0.4} />
      </Mesh3d>
      {[-0.17, 0.17].map((x, i) => (
        <Entity key={x} transform={at(x, 0.66, 0.56)}>
          <Mesh3d transform={at(0, 0, 0).withRotation(rot(Math.PI / 2, 0, 0))}>
            <Cylinder radius={0.1} half_height={0.012} />
            <StandardMaterial base_color="#f1e8cf" perceptual_roughness={0.3} />
          </Mesh3d>
          <Mesh3d transform={at(0, 0, 0).withRotation(rot(Math.PI / 2, 0, 0))}>
            <Torus major_radius={0.1} minor_radius={0.012} />
            <StandardMaterial {...BRASS} />
          </Mesh3d>
          <Mesh3d transform={at(Math.cos(dial * (i ? 1 : 0.37)) * 0.06, Math.sin(dial * (i ? 1 : 0.37)) * 0.06, 0.02)} shadow={false}>
            <Cuboid half_size={[0.006, 0.006, 0.004]} />
            <StandardMaterial base_color="#ff5a3c" unlit emissive={glow("#ff5a3c", 4)} />
          </Mesh3d>
        </Entity>
      ))}
      {[-0.12, 0.12].map((x, i) => (
        <Entity key={x} transform={at(x, 0.45, 0.5, rot(i ? leverA : -leverA * 0.8, 0, 0))}>
          <Mesh3d transform={at(0, 0.17, 0)}>
            <Cylinder radius={0.012} half_height={0.17} />
            <StandardMaterial {...NICKEL} />
          </Mesh3d>
          <Mesh3d transform={at(0, 0.36, 0)}>
            <Sphere radius={0.032} />
            <StandardMaterial {...BRASS} />
          </Mesh3d>
        </Entity>
      ))}
      {rider ? (
        <Entity transform={at(0, 0, 0.0)}>
          <Figure fig={{ ...rider, x: 0, z: 0.02, walk: null, yaw: 0 }} f={f} p={p} leverA={leverA} />
        </Entity>
      ) : null}
    </Entity>
  );
}

function Sphinx() {
  return (
    <Entity transform={Transform.fromXyz(-4, 0, -9)}>
      <Mesh3d transform={Transform.fromXyz(0, 0.9, 0)}>
        <Cuboid half_size={[2.2, 0.9, 1.5]} />
        <StandardMaterial base_color="#4f7a66" metallic={0.7} perceptual_roughness={0.45} />
      </Mesh3d>
      <Mesh3d transform={Transform.fromXyz(0, 2.4, 0.2)}>
        <Cuboid half_size={[1.5, 0.9, 1.0]} />
        <StandardMaterial base_color="#e9e6df" perceptual_roughness={0.55} />
      </Mesh3d>
      <Mesh3d transform={Transform.fromXyz(0, 3.7, 0.9)}>
        <Sphere radius={0.7} />
        <StandardMaterial base_color="#ebe8e1" perceptual_roughness={0.5} />
      </Mesh3d>
      {[-1, 1].map((s) => (
        <Mesh3d key={s} transform={Transform.fromXyz(s * 1.5, 3.2, -0.6).withRotation(Quat.fromEuler("XYZ", 0, 0, s * 0.5))}>
          <Cuboid half_size={[0.12, 1.1, 0.9]} />
          <StandardMaterial base_color="#e4e1d9" perceptual_roughness={0.6} />
        </Mesh3d>
      ))}
    </Entity>
  );
}

// ---- tone: how the passage being read should feel (R.tones, src/lib/tone.ts). The colours, what drifts in the air and how
// restless the picture is are set by the place's progress, so they turn with the mood of the text as the reader scrolls.
type RGB3 = [number, number, number];
const TONES: any[] = (R.tones as any[] | undefined)?.length ? (R.tones as any[]) : [{ p: 0, sky: null, grade: { sat: 1, lum: 1, tint: "#808080", k: 0 }, wall: "#6a3626", lamp: "#f0a04c", air: "none", amount: 0, energy: 0.25, dark: 0.55 }];
const h2c = (h: string): RGB3 => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const c2h = (c: RGB3) => "#" + c.map((v) => Math.round(clamp(v) * 255).toString(16).padStart(2, "0")).join("");
const lumOf = (c: RGB3) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
const mixC = (a: RGB3, b: RGB3, t: number): RGB3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
/** a colour under a tone's grade: less or more colour, darker or lighter, and drawn toward the tint at its own brightness */
function graded(h: string, g: any, extra = 1): RGB3 {
  let c = h2c(h);
  const l = lumOf(c);
  c = [l + (c[0] - l) * g.sat, l + (c[1] - l) * g.sat, l + (c[2] - l) * g.sat];
  if (g.k > 0) { const t = h2c(g.tint), tl = lumOf(t) || 1; c = mixC(c, [(t[0] * l) / tl, (t[1] * l) / tl, (t[2] * l) / tl], g.k); }
  return [c[0] * g.lum * extra, c[1] * g.lum * extra, c[2] * g.lum * extra];
}
/** the two tones the reader is between, and how far across: a tone gives way to the next over a few sentences round where it begins */
function toneAt(p: number): { a: any; b: any; k: number } {
  let i = 0;
  while (i + 1 < TONES.length && TONES[i + 1].p <= p) i++;
  const W = (j: number) => Math.min(0.045, ((TONES[j + 1]?.p ?? 1) - TONES[j].p) * 0.4, j > 0 ? (TONES[j].p - TONES[j - 1].p) * 0.4 : 1);
  if (i + 1 < TONES.length && p > TONES[i + 1].p - W(i + 1)) return { a: TONES[i], b: TONES[i + 1], k: 0.5 * smooth(TONES[i + 1].p - W(i + 1), TONES[i + 1].p, p) };
  if (i > 0 && p < TONES[i].p + W(i)) return { a: TONES[i - 1], b: TONES[i], k: 0.5 + 0.5 * smooth(TONES[i].p, TONES[i].p + W(i), p) };
  return { a: TONES[i], b: TONES[i], k: 0 };
}
/** the tone now (set at the top of each frame, read by everything drawn in it) */
let TN = toneAt(0);
const toneNum = (key: "energy" | "dark" | "amount") => mix(TN.a[key], TN.b[key], TN.k);
/** how much of one kind of air there is now, 0..1 */
const airNow = (kind: string) => (TN.a.air === kind ? TN.a.amount * (1 - TN.k) : 0) + (TN.b.air === kind ? TN.b.amount * TN.k : 0);
const AIR_KINDS: string[] = [...new Set(TONES.map((t) => t.air as string))].filter((a) => a !== "none");
/** the weather of a tone, and how hard it rains under it (0 when it does not) */
const wxOf = (t: any): string => t.wx ?? R.weather;
const rainOf = (t: any): number => (R.room ? 0 : wxOf(t) === "storm" ? 1 : wxOf(t) === "rain" ? 0.65 : t.air === "rain" ? t.amount : 0);
const rainNow = () => mix(rainOf(TN.a), rainOf(TN.b), TN.k);
const HAS_RAIN = TONES.some((t) => rainOf(t) > 0);
const wxNow = (): string => wxOf(TN.k < 0.5 ? TN.a : TN.b);
const ENERGY0 = TONES.reduce((s, t) => s + t.energy, 0) / TONES.length;
/** the colours of a lantern room now: its walls (each surface a shade of them) and the lamplight on them */
function roomTone(shade = 1): { base: string; warm: string } {
  const one = (t: any) => ({ base: graded(t.wall, t.grade, shade * (1.15 - 0.3 * t.dark)), warm: graded(t.lamp, t.grade) });
  const A = one(TN.a), B = one(TN.b);
  return { base: c2h(mixC(A.base, B.base, TN.k)), warm: c2h(mixC(A.warm, B.warm, TN.k)) };
}

/** What drifts in the air: each kind a fixed flock of small shapes round what the camera looks at, moved by the frame alone. */
const AIR: Record<string, { n: number; r: number; flat?: boolean; col: string; em: number; fall: number; drift: number; top: number; blend?: number }> = {
  snow: { n: 120, r: 0.02, col: "#ffffff", em: 2.2, fall: 0.7, drift: 0.35, top: 5 },
  dust: { n: 70, r: 0.009, col: "#ffe2b0", em: 1.6, fall: 0.03, drift: 0.08, top: 2.6 },
  embers: { n: 60, r: 0.013, col: "#ff8a3a", em: 7, fall: -0.55, drift: 0.3, top: 3.4 },
  fireflies: { n: 26, r: 0.02, col: "#e8ff8a", em: 8, fall: 0, drift: 0.22, top: 2.2 },
  leaves: { n: 44, r: 0.05, flat: true, col: "#2a1408", em: 0, fall: 0.55, drift: 0.8, top: 5 },
  petals: { n: 50, r: 0.03, flat: true, col: "#ffd0dc", em: 1.2, fall: 0.3, drift: 0.5, top: 4.5 },
  ash: { n: 90, r: 0.013, col: "#8a8a90", em: 0.5, fall: 0.2, drift: 0.25, top: 5 },
  // (mist has no shapes of its own: it thickens the haze)
};
function Air({ kind, f, at: c, tint }: { kind: string; f: number; at: V3; tint: string }) {
  const A = AIR[kind];
  if (!A) return null;
  const t = (f / (R.fps ?? 30)) * (0.6 + 0.9 * ENERGY0);
  const amt = airNow(kind);
  const room = R.room as any;
  const R0 = room ? Math.min(room.w, room.d) / 2 - 0.3 : kind === "mist" ? 11 : 7;
  const top = room ? Math.min(A.top, room.h - 0.3) : A.top;
  const col = kind === "mist" ? tint : A.col;
  return (
    <>
      {Array.from({ length: A.n }, (_, i) => {
        const h1 = (i * 0.61803) % 1, h2 = (i * 0.75488) % 1, h3 = (i * 0.56984) % 1;
        const a = h1 * Math.PI * 2 + (kind === "mist" ? t * 0.02 : 0), rr = R0 * Math.sqrt(h2);
        const y = A.fall === 0 ? top * (0.25 + 0.75 * h3) + Math.sin(t * 0.5 + i) * 0.25 : ((((h3 * top - t * A.fall * (0.7 + 0.6 * h1)) % top) + top) % top);
        const x = (room ? 0 : c[0]) + Math.cos(a) * rr + Math.sin(t * 0.6 + i * 1.3) * A.drift + (A.flat || kind === "snow" ? t * A.drift * 0.4 % 3 - 1.5 : 0);
        const z = (room ? 0 : c[2]) + Math.sin(a) * rr + Math.cos(t * 0.47 + i * 2.1) * A.drift;
        const blink = kind === "fireflies" ? smooth(0.2, 0.9, Math.sin(t * 1.3 + i * 2.4)) : kind === "embers" ? 0.6 + 0.4 * Math.sin(t * 9 + i) : 1;
        const on = i < A.n * amt ? 1 : 0;
        const fade = A.fall !== 0 ? smooth(0, 0.25, y) * (1 - smooth(top - 0.5, top, y)) : 1; // (they come and go at the ends, never pop)
        const sc = A.r * on * (kind === "mist" ? 1 : Math.max(0.001, blink * fade)) * (0.7 + 0.6 * h2);
        return (
          <Mesh3d key={i} name={`air-${kind}-${i}`} shadow={false} transform={Transform.fromXyz(x, kind === "mist" ? 0.3 + h3 * top : y, z).withRotation(A.flat ? rot(t * (1 + h1) + i, t * 0.7 + i, 0) : rot()).withScale(A.flat ? [sc, sc * 0.08, sc * 0.7] : kind === "mist" ? [sc, sc * 0.22, sc] : [sc, sc, sc])}>
            <Sphere radius={1} />
            {A.blend ? <StandardMaterial base_color={Srgba.hex(col).with_alpha(A.blend * on * Math.min(1, amt * 1.4))} unlit alpha_mode="Blend" /> : <StandardMaterial base_color={col} unlit emissive={glow(col, A.em)} />}
          </Mesh3d>
        );
      })}
    </>
  );
}

function Rain({ f, amount }: { f: number; amount: number }) {
  const n = 90;
  return (
    <>
      {Array.from({ length: n }, (_, i) => {
        const a = (i * 2.399) % (Math.PI * 2);
        const r = 2 + ((i * 0.618) % 1) * 9;
        const y = 9 - ((f * 0.7 + i * 1.7) % 9.5);
        return (
          <Mesh3d key={i} shadow={false} transform={Transform.fromXyz(Math.cos(a) * r, y, Math.sin(a) * r - 1).withScale(i < n * amount ? [1, 1, 1] : [0.001, 0.001, 0.001])}>
            <Cylinder radius={LANTERN ? 0.005 : 0.012} half_height={LANTERN ? 0.24 : 0.35} />
            <StandardMaterial base_color={LANTERN ? "#7d8aa8" : "#d8e6ff"} unlit emissive={glow("#b8d4ff", LANTERN ? 0.35 : 1.6)} />
          </Mesh3d>
        );
      })}
    </>
  );
}

const LANTERN_PANE_WGSL = `
fn shade(in: VertexOutput) -> vec4<f32> {
  let p = in.world_position.xyz;
  let h = clamp((p.y - u_span().x) / u_span().y, 0.0, 1.0);
  var col = mix(u_low().rgb, u_mid().rgb, smoothstep(0.0, 0.55, h));
  col = mix(col, u_top().rgb, smoothstep(0.55, 1.0, h));
  let m = u_moon();
  let c = length(p.xy - m.xy);
  let bite = length(p.xy - m.xy - vec2<f32>(0.055, 0.03));
  let lit = m.z * (1.0 - smoothstep(0.108, 0.114, c)) * smoothstep(0.100, 0.106, bite);
  col = mix(col, vec3<f32>(1.0, 0.86, 0.58), lit);
  let g = vec2<f32>(p.x, p.y) * 14.0;
  let n = fract(sin(dot(floor(g), vec2<f32>(12.9898, 78.233))) * 43758.5453);
  col += vec3<f32>(m.z * step(0.94, n) * (1.0 - smoothstep(0.03, 0.09, length(fract(g) - 0.5))) * smoothstep(0.35, 0.7, h));
  return vec4<f32>(col, 1.0);
}`;
const LANTERN_WALL_WGSL = `
fn shade(in: VertexOutput) -> vec4<f32> {
  let p = in.world_position.xyz;
  let fl = 0.95 + 0.03 * sin(globals.time * 7.3) + 0.02 * sin(globals.time * 12.9);
  let a = exp(-distance(p, u_lamp().xyz) / 2.1) * fl;
  let b = exp(-distance(p, u_win().xyz) / 2.2);
  var col = u_base().rgb + u_warm().rgb * a + u_cool().rgb * b;
  return vec4<f32>(col, 1.0);
}`;
/** the lamps a lantern room is lit by: the lamps and candles among its things, else its first light */
const lanternLamps = (): V3[] => {
  const own = (R.assets as any[]).filter((a) => /lamp|candle|lantern/i.test(a.label ?? "")).map((a) => [a.pos[0], a.pos[1] + 0.24, a.pos[2]] as V3);
  return own.length ? own : (R.lights as any[]).slice(0, 1).map((l) => l.pos as V3);
};
/** a surface of a lantern room: its own colour, warmed by the lamp and washed by the window, with no lights needed */
function LanternWall({ name, size, position, shade }: { name: string; size: V3; position: V3; shade: number }) {
  const { base, warm } = roomTone(shade);
  const { w, d, h } = R.room;
  const q = (R.room.windows ?? [])[0];
  const lamp = lanternLamps()[0] ?? [0, h * 0.6, -d * 0.3];
  const elev = R.sun.startElev;
  return <ShaderMesh name={name} shape={`box(${size[0]}, ${size[1]}, ${size[2]})`} position={position} wgsl={LANTERN_WALL_WGSL} uniforms={{ base, warm, cool: elev < -4 ? "#46569c" : "#c87048", lamp: [lamp[0], lamp[1], lamp[2], 0], win: [(q?.x ?? 0) * w, q?.y ?? 1.75, -d / 2, 0] }} />;
}

function Room({ p = 0 }: { p?: number }) {
  const { w, d, h } = R.room;
  const wall = LANTERN ? { base_color: "#6a3626", unlit: true } : { base_color: R.room.wallC ?? "#bda98c", perceptual_roughness: 0.95 };
  const T = 0.1;
  if (LANTERN) {
    return (
      <>
        <LanternWall name="floor" size={[w, 0.02, d]} position={[0, -0.01, 0]} shade={0.55} />
        <LanternWall name="back" size={[w + 4 * T, h, 2 * T]} position={[0, h / 2, -d / 2 - T]} shade={1.0} />
        <LanternWall name="left" size={[2 * T, h, d]} position={[-w / 2 - T, h / 2, 0]} shade={0.7} />
        <LanternWall name="right" size={[2 * T, h, d]} position={[w / 2 + T, h / 2, 0]} shade={0.7} />
        <LanternWall name="front" size={[w + 4 * T, h, 2 * T]} position={[0, h / 2, d / 2 + T]} shade={0.7} />
        <LanternWall name="ceiling" size={[w + 4 * T, 2 * T, d + 4 * T]} position={[0, h + T, 0]} shade={0.42} />
        {lanternLamps().map((q, i) => (
          <Mesh3d key={`lf${i}`} transform={Transform.fromXyz(...q).withScale([1, 1.7, 1])}>
            <Sphere radius={0.07} />
            <StandardMaterial base_color="#ffe3a0" unlit emissive={glow("#ffd080", 6)} />
          </Mesh3d>
        ))}
        <RoomDressing p={p} />
      </>
    );
  }
  return (
    <>
      <Mesh3d transform={Transform.fromXyz(0, 0, 0)}>
        <Plane3d normal={[0, 1, 0]} half_size={[w / 2, d / 2]} />
        {LANTERN ? <StandardMaterial base_color="#35181c" unlit /> : <StandardMaterial
          base_color_texture={tex(R.room.floor, "diff.jpg")}
          normal_map_texture={tex(R.room.floor, "nor.jpg")}
          metallic_roughness_texture={tex(R.room.floor, "arm.jpg")}
          occlusion_texture={tex(R.room.floor, "arm.jpg")}
          metallic={1}
          perceptual_roughness={1}
          uv_transform={Affine2.fromScale([w / (R.room.tile ?? 1.6), d / (R.room.tile ?? 1.6)])}
        />}
      </Mesh3d>
      {/* walls and ceiling are thin solid boxes, not planes: a zero-thickness plane lets the sun's shadow map leak through in
          square speckles all over everything inside. They sit just outside the room's edge. */}
      <Mesh3d transform={Transform.fromXyz(0, h / 2, -d / 2 - T)}>
        <Cuboid half_size={[w / 2 + 2 * T, h / 2, T]} />
        <StandardMaterial {...wall} />
      </Mesh3d>
      <Mesh3d transform={Transform.fromXyz(-w / 2 - T, h / 2, 0)}>
        <Cuboid half_size={[T, h / 2, d / 2]} />
        <StandardMaterial {...wall} />
      </Mesh3d>
      <Mesh3d transform={Transform.fromXyz(w / 2 + T, h / 2, 0)}>
        <Cuboid half_size={[T, h / 2, d / 2]} />
        <StandardMaterial {...wall} />
      </Mesh3d>
      <Mesh3d transform={Transform.fromXyz(0, h / 2, d / 2 + T)}>
        <Cuboid half_size={[w / 2 + 2 * T, h / 2, T]} />
        <StandardMaterial {...wall} />
      </Mesh3d>
      <Mesh3d transform={Transform.fromXyz(0, h + T, 0)}>
        <Cuboid half_size={[w / 2 + 2 * T, T, d / 2 + 2 * T]} />
        <StandardMaterial {...(LANTERN ? { base_color: "#2a121a", unlit: true } : { base_color: R.room.ceilC ?? "#a89a82", perceptual_roughness: 1 })} />
      </Mesh3d>
      <RoomDressing p={p} />
    </>
  );
}

// ---- buildings: the catalogue has none, so they are modelled here as Manifold solids (a box with its windows cut out, a roof, a spire...),
// built once per kind and drawn as a few meshes. Kinds: house, tower, church, ruin, obelisk, pyramid, cyclopean, city.
const MF: any = manifold;
const XS: any = crossSection;
type BPart = { shape: any; color: string; rough?: number };
const BLD: Record<string, BPart[]> = {};
const seedN = (n: number) => { let s = (n * 9301 + 49297) % 233280; return () => ((s = (s * 9301 + 49297) % 233280) / 233280); };
function windowsOn(w: number, d: number, ys: number[], xs: number[], ww = 0.7, wh = 1.1): any[] {
  const cuts: any[] = [];
  for (const y of ys) for (const x of xs) { cuts.push(MF.box(ww, wh, 1).move(x, y, d / 2)); cuts.push(MF.box(ww, wh, 1).move(x, y, -d / 2)); }
  for (const y of ys) for (const z of xs.map((x) => x * (d / w))) { cuts.push(MF.box(1, wh, ww).move(w / 2, y, z)); cuts.push(MF.box(1, wh, ww).move(-w / 2, y, z)); }
  return cuts;
}
function gable(w: number, d: number, h: number, rise: number): any {
  const tri = XS.polygon([[-w / 2 - 0.3, 0], [w / 2 + 0.3, 0], [0, rise]]);
  return MF.extrude(tri, d + 0.6).move(0, 0, -(d + 0.6) / 2).move(0, h, 0);
}
function tallBox(w: number, d: number, h: number, floors: number, cols: number, slit = false): any {
  const body = MF.box(w, h, d).move(0, h / 2, 0);
  const ys = Array.from({ length: floors }, (_, i) => 2.2 + ((h - 4) * i) / Math.max(1, floors - 1));
  const xs = Array.from({ length: cols }, (_, i) => (cols === 1 ? 0 : -w / 2 + 0.9 + ((w - 1.8) * i) / (cols - 1)));
  return MF.difference(body, ...windowsOn(w, d, ys, xs, slit ? 0.3 : 0.7, slit ? 1.4 : 1.1));
}
function crenels(w: number, d: number, y: number): any {
  const bits: any[] = [];
  const n = 5;
  for (let i = 0; i < n; i++) {
    const u = -w / 2 + 0.3 + ((w - 0.6) * i) / (n - 1);
    bits.push(MF.box(0.5, 0.7, 0.5).move(u, y + 0.35, d / 2 - 0.25), MF.box(0.5, 0.7, 0.5).move(u, y + 0.35, -d / 2 + 0.25));
    const v = -d / 2 + 0.3 + ((d - 0.6) * i) / (n - 1);
    bits.push(MF.box(0.5, 0.7, 0.5).move(w / 2 - 0.25, y + 0.35, v), MF.box(0.5, 0.7, 0.5).move(-w / 2 + 0.25, y + 0.35, v));
  }
  return MF.union(...bits);
}
function makeBuilding(kind: string): BPart[] {
  const STONE = "#8f877a", PLASTER = "#cdbb9f", ROOF = "#7a3e30", DARK = "#4b4036";
  if (kind === "house") {
    const w = 6, d = 4.6, h = 3;
    let body = MF.box(w, h, d).move(0, h / 2, 0);
    const cuts: any[] = [MF.box(1.0, 2.0, 1).move(0, 1.0, d / 2)];
    for (const x of [-1.8, 1.8]) { cuts.push(MF.box(0.9, 1.1, 1).move(x, 1.7, d / 2), MF.box(0.9, 1.1, 1).move(x, 1.7, -d / 2)); }
    body = MF.difference(body, ...cuts);
    const chim = MF.box(0.6, 2.2, 0.6).move(1.6, h + 1.0, -0.6);
    return [{ shape: body, color: PLASTER }, { shape: gable(w, d, h, 2.0), color: ROOF }, { shape: chim, color: DARK }];
  }
  if (kind === "tower") {
    const w = 4.6, h = 15;
    return [{ shape: tallBox(w, w, h, 4, 1, true), color: STONE }, { shape: crenels(w, w, h), color: STONE }, { shape: MF.box(w + 0.5, 0.4, w + 0.5).move(0, h, 0), color: DARK }];
  }
  if (kind === "church") {
    const nw = 6, nd = 11, nh = 5;
    let nave = MF.box(nw, nh, nd).move(0, nh / 2, 0);
    const cuts: any[] = [];
    for (const z of [-3.5, 0, 3.5]) { cuts.push(MF.box(1, 2.2, 0.9).move(nw / 2, 2.8, z), MF.box(1, 2.2, 0.9).move(-nw / 2, 2.8, z)); }
    nave = MF.difference(nave, ...cuts);
    const sw = 3.2, sh = 14;
    const steeple = MF.difference(MF.box(sw, sh, sw).move(0, sh / 2, nd / 2 + sw / 2 - 0.5), MF.box(0.5, 1.8, 1).move(0, sh - 3, nd / 2 + sw - 0.5), MF.box(1, 1.8, 0.5).move(0, sh - 3, nd / 2 + sw / 2 - 0.5));
    const spire = MF.cone(sw * 0.62, 0, 5).rotate(-90, 0, 0).move(0, sh, nd / 2 + sw / 2 - 0.5);
    return [{ shape: nave, color: STONE }, { shape: gable(nw, nd, nh, 3), color: "#4f4a47" }, { shape: steeple, color: STONE }, { shape: spire, color: "#4f4a47" }];
  }
  if (kind === "ruin") {
    const w = 5, h = 12;
    const rnd = seedN(7);
    const wall = MF.difference(tallBox(w, w, h, 3, 1, true), MF.box(w * 1.2, 6, w * 0.7).rotate(0, 0, 18).move(0, h - 1, w * 0.35), MF.box(2.2, 5, w * 2).move(1.2, h - 3, 0));
    const rubble: any[] = [];
    for (let i = 0; i < 9; i++) rubble.push(MF.box(0.6 + rnd() * 1.2, 0.4 + rnd() * 0.8, 0.6 + rnd() * 1.2).rotate(rnd() * 40, rnd() * 90, rnd() * 40).move((rnd() - 0.5) * 9, 0.4, (rnd() - 0.2) * 7));
    return [{ shape: wall, color: "#7f776a" }, { shape: MF.union(...rubble), color: "#6e675c" }];
  }
  if (kind === "obelisk") {
    const hh = 18;
    const shaft = MF.hull([[-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1], [-0.55, hh, -0.55], [0.55, hh, -0.55], [0.55, hh, 0.55], [-0.55, hh, 0.55]]);
    const cap = MF.hull([[-0.55, hh, -0.55], [0.55, hh, -0.55], [0.55, hh, 0.55], [-0.55, hh, 0.55], [0, hh + 1.4, 0]]);
    return [{ shape: shaft, color: "#2e2c2a", rough: 0.35 }, { shape: cap, color: "#2e2c2a", rough: 0.35 }, { shape: MF.box(3, 0.5, 3).move(0, 0.25, 0), color: DARK }];
  }
  if (kind === "pyramid") {
    return [{ shape: MF.hull([[-14, 0, -14], [14, 0, -14], [14, 0, 14], [-14, 0, 14], [0, 18, 0]]), color: "#c9ad7c" }];
  }
  if (kind === "cyclopean") {
    // vast masonry that is not quite right: blocks of the wrong size at the wrong angles, slick and green-black
    const rnd = seedN(13);
    const blocks: any[] = [];
    for (let i = 0; i < 14; i++) {
      const bw = 3 + rnd() * 7, bh = 2 + rnd() * 9, bd = 3 + rnd() * 7;
      blocks.push(MF.box(bw, bh, bd).rotate((rnd() - 0.5) * 16, rnd() * 90, (rnd() - 0.5) * 16).move((rnd() - 0.5) * 24, bh / 2 + rnd() * 5, (rnd() - 0.5) * 18));
    }
    return [{ shape: MF.union(...blocks), color: "#4b5a4c", rough: 0.35 }];
  }
  if (kind === "city") {
    const rnd = seedN(29);
    const parts: BPart[] = [];
    const towers: any[] = [];
    for (let i = 0; i < 8; i++) {
      const w = 5 + rnd() * 4, h = 14 + rnd() * 26;
      towers.push(tallBox(w, w, h, Math.round(h / 3), 2).move((i - 3.5) * 9 + (rnd() - 0.5) * 3, 0, (rnd() - 0.5) * 8));
    }
    parts.push({ shape: MF.union(...towers), color: "#7e8793", rough: 0.5 });
    return parts;
  }
  return [{ shape: MF.box(4, 3, 4).move(0, 1.5, 0), color: PLASTER }];
}
/** A prop drawn from basic shapes (src/lib/props.ts): the parts are in metres, standing on the floor. */
function ProcProp({ a }: { a: any }) {
  return (
    <Entity transform={at(a.pos[0], a.pos[1], a.pos[2], rot(0, a.rotY, 0))}>
      {(a.parts as any[]).map((q, i) => {
        const t = q.r ? at(q.p[0], q.p[1], q.p[2], rot(q.r[0], q.r[1], q.r[2])) : at(q.p[0], q.p[1], q.p[2]);
        return (
          <Mesh3d key={i} transform={t}>
            {q.s === "box" ? <Cuboid half_size={[q.d[0] / 2, q.d[1] / 2, q.d[2] / 2]} /> : q.s === "cyl" ? <Cylinder radius={q.d[0]} half_height={q.d[1] / 2} /> : q.s === "sphere" ? <Sphere radius={q.d[0]} /> : <Cone radius={q.d[0]} height={q.d[1]} />}
            <StandardMaterial base_color={q.c} metallic={q.m ? 1 : 0} perceptual_roughness={q.m ? 0.35 : 0.85} />
          </Mesh3d>
        );
      })}
    </Entity>
  );
}
function Building({ a }: { a: any }) {
  const kind = String(a.id).slice(4);
  const parts = (BLD[kind] ??= makeBuilding(kind));
  return (
    <Entity transform={Transform.fromXyz(a.pos[0], a.pos[1], a.pos[2]).withRotation(Quat.fromEuler("XYZ", 0, a.rotY, 0)).withScale([a.scale, a.scale, a.scale])}>
      {parts.map((pt, i) => (
        <Mesh3d key={i} shape={pt.shape} name={`bld-${kind}-${i}`}>
          <StandardMaterial base_color={pt.color} perceptual_roughness={pt.rough ?? 0.92} />
        </Mesh3d>
      ))}
    </Entity>
  );
}

/** A small raft: boards laid across two beams, under the people (resolver: `afloat`). */
function Raft({ w, d, x, z }: { w: number; d: number; x: number; z: number }) {
  // a bundle of logs lashed side by side with two cross-pieces on top, floating a little above the water (the sea is lowered to show its freeboard)
  const n = Math.max(5, Math.round(w / 0.34)), lw = w / n;
  const wood = (c: string) => <StandardMaterial base_color={c} perceptual_roughness={0.95} metallic={0} reflectance={0.05} />;
  return (
    <Entity transform={Transform.fromXyz(x, 0, z)}>
      {Array.from({ length: n }, (_, i) => (
        <Mesh3d key={i} transform={Transform.fromXyz(-w / 2 + lw * (i + 0.5), -0.17 + (i % 2) * 0.02, (i % 3) * 0.05 - 0.05)}>
          <Cuboid half_size={[lw / 2 * 0.94, 0.17, d / 2]} />
          {wood(["#9a7a52", "#8a6c48", "#a58559", "#7d6140"][i % 4])}
        </Mesh3d>
      ))}
      {[-1, 1].map((s) => (
        <Mesh3d key={s} transform={Transform.fromXyz(0, 0.03, s * (d / 2 - 0.35))}>
          <Cuboid half_size={[w / 2 + 0.06, 0.05, 0.07]} />
          {wood("#4a3826")}
        </Mesh3d>
      ))}
      {[-1, 1].flatMap((s) => [-1, 1].map((t) => (
        <Mesh3d key={`${s}${t}`} transform={Transform.fromXyz(t * (w / 2 - 0.1), 0.06, s * (d / 2 - 0.35))}>
          <Cuboid half_size={[0.11, 0.06, 0.11]} />
          {wood("#d8cdb4")}
        </Mesh3d>
      )))}
    </Entity>
  );
}

// ---- the sea: a big plane drawn by a water shader (wave normals from four crossing swells, a fresnel mix of deep colour and sky, the sun's
// glint, haze to the horizon). The shader reads the frame's clock, so it moves in the reader's world and in a render alike.
const WATER_WGSL = `
fn wave(p: vec2<f32>, d: vec2<f32>, k: f32, s: f32, a: f32, t: f32) -> vec2<f32> {
  let dn = normalize(d);
  let ph = dot(p, dn) * k + t * s;
  return dn * (cos(ph) * a * k);
}
fn shade(in: VertexOutput) -> vec4<f32> {
  let p = in.world_position.xz;
  let t = globals.time;
  let calm = u_mood().x;
  var g = vec2<f32>(0.0);
  g += wave(p, vec2<f32>(1.0, 0.3), 0.55, 1.3, 0.12 * calm, t);
  g += wave(p, vec2<f32>(-0.4, 1.0), 0.9, 1.7, 0.07 * calm, t);
  g += wave(p, vec2<f32>(0.7, -0.8), 1.7, 2.3, 0.04 * calm, t);
  g += wave(p, vec2<f32>(-1.0, -0.2), 3.1, 3.1, 0.02 * calm, t);
  let n = normalize(vec3<f32>(-g.x, 1.0, -g.y));
  let v = normalize(view.world_position.xyz - in.world_position.xyz);
  let fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 4.0);
  let deep = u_deep().rgb;
  let skyc = u_sky().rgb;
  let sun = normalize(u_sun().xyz);
  let r = reflect(-v, n);
  let glint = pow(clamp(dot(r, sun), 0.0, 1.0), u_mood().y);
  var col = mix(deep, skyc, clamp(fres * 0.9 + 0.08, 0.0, 1.0));
  col += u_suncol().rgb * glint * u_mood().z;
  // foam where the water meets the land: lines that come in and fade
  let sh = u_shore().x - in.world_position.z; // metres out from the shore (>0 = in the water)
  let lines = 0.5 + 0.5 * sin(sh * 1.6 - t * 1.1 + 2.0 * sin(p.x * 0.3));
  let foam = (1.0 - smoothstep(0.0, 4.5, sh)) * smoothstep(-0.2, 0.3, sh) * (0.35 + 0.65 * lines);
  let skyl = dot(skyc, vec3<f32>(0.3, 0.59, 0.11));
  col = mix(col, vec3<f32>(0.86, 0.88, 0.86) * clamp(skyl * 2.2, 0.1, 1.0), clamp(foam, 0.0, 0.85)); // (foam is white in daylight, not a glowing bar at night)
  let dist = length(view.world_position.xyz - in.world_position.xyz);
  col = mix(col, u_fogc().rgb, clamp(dist / 700.0, 0.0, 1.0));
  return vec4<f32>(col, 1.0);
}`;
function Sea({ elev, sunPos, night, sunColor, weather, lower = 0 }: { elev: number; sunPos: V3; night: boolean; sunColor: string; weather: string; lower?: number }) {
  const W = R.water;
  const storm = W.mood === "storm" || /storm|rain|hail/.test(weather);
  // [deep, sky/reflection, haze] by the kind of water and the light
  let deep = night ? "#0b1626" : elev < 10 ? "#1c3040" : "#1f5568";
  let skyc = night ? "#2a3652" : elev < 10 ? "#8d7b86" : "#a6bccd"; // (a low sun gives a muted mauve, not orange: the sky above is rarely as warm as the sun)
  if (storm) { deep = night ? "#05080c" : "#232c34"; skyc = night ? "#11161e" : "#69737d"; }
  if (W.mood === "oily") { deep = night ? "#030605" : "#08110f"; skyc = night ? "#0f1a16" : "#3c5a4a"; }
  if (W.mood === "red") { deep = night ? "#1a0505" : "#4a0f0d"; skyc = night ? "#2a0d0d" : "#b04632"; }
  // the haze at the horizon should meet the sky there, which is dark under a heavy sky: sit between the water and its reflection
  const mixHex = (a: string, b: string, k: number) => { const x = Srgba.hex(a) as any, y = Srgba.hex(b) as any; return `#${[0, 1, 2].map((i) => Math.round(255 * ((x.toArray?.() ?? [x.red, x.green, x.blue])[i] * (1 - k) + (y.toArray?.() ?? [y.red, y.green, y.blue])[i] * k)).toString(16).padStart(2, "0")).join("")}`; };
  if (LANTERN) { const L = lanternSky(elev); deep = "#140c22"; skyc = L[2]; }
  const haze = (() => { try { return mixHex(skyc, deep, storm || elev < 10 ? 0.55 : 0.3); } catch { return skyc; } })();
  const sd = Math.hypot(sunPos[0], sunPos[1], sunPos[2]) || 1;
  const sunDir = [sunPos[0] / sd, Math.max(0.12, sunPos[1] / sd), sunPos[2] / sd, 0];
  const calm = W.mood === "storm" || storm ? 2.1 : W.mood === "oily" ? 0.35 : W.mood === "red" ? 0.5 : 1.0;
  const sharp = LANTERN ? 90 : W.mood === "oily" ? 60 : 160;
  const glint = LANTERN ? 0.9 : (night ? 0.5 : 3) * (W.mood === "oily" ? 1.6 : 1);
  return (
    <ShaderMesh
      name="sea"
      shape="box(900, 0.1, 900)"
      position={[0, -0.05 - lower, W.zEdge + 1 - 450]}
      wgsl={WATER_WGSL}
      uniforms={{ deep, sky: skyc, sun: sunDir, suncol: sunColor, fogc: haze, mood: [calm, sharp, glint, 0], shore: [W.zEdge, 0, 0, 0] }}
    />
  );
}

/** What makes a room a room: skirting and a dado, windows with the day (or the night) in them, a door, a rug, pictures. The window light comes from the time of day. */
function RoomDressing({ p }: { p: number }) {
  const { w, d, h } = R.room;
  const elev = mix(R.sun.startElev, R.sun.endElev, p);
  const night = elev < -4;
  const dusk = elev >= -4 && elev < 8;
  const paneC = LANTERN ? (night ? "#34408a" : dusk ? "#e89a62" : "#f2d6a0") : night ? "#16203a" : dusk ? "#f0b98a" : "#cfe2ff";
  const paneK = LANTERN ? 1.1 : night ? 0.35 : dusk ? 1.6 : 3.2;
  const lightC = night ? "#7f98d8" : dusk ? "#ffb070" : "#dbe8ff";
  const lightI = night ? 30_000 : dusk ? 140_000 : 220_000;
  const RM = R.room;
  const wood = { base_color: RM.trim ?? "#4a3426", perceptual_roughness: 0.6 };
  const frame = { base_color: LANTERN ? "#150a10" : RM.style === "cellar" ? "#2a2723" : "#e8e0cf", perceptual_roughness: 0.7 };
  const zb = -d / 2;
  const WIN = (RM.windows ?? [-0.24, 0.24].map((x) => ({ x, w: 0.72, h: 0.95, y: 1.75 })));
  const wins: number[] = WIN.map((q) => q.x * w);
  const torch = RM.style === "cellar" || RM.style === "church" || RM.style === "tavern" || !!RM.firelit;
  const FX = new Set<string>(RM.fixtures ?? []); // no daylight worth the name: lit from a flame
  return (
    <>
      {/* skirting and a dado rail all round */}
      {[
        [0, 0.08, zb + 0.02, w / 2, 0.08, 0.02],
        [0, 0.08, d / 2 - 0.02, w / 2, 0.08, 0.02],
        [-w / 2 + 0.02, 0.08, 0, 0.02, 0.08, d / 2],
        [w / 2 - 0.02, 0.08, 0, 0.02, 0.08, d / 2],
        [0, 1.0, zb + 0.015, w / 2, 0.025, 0.02],
        [-w / 2 + 0.015, 1.0, 0, 0.02, 0.025, d / 2],
        [w / 2 - 0.015, 1.0, 0, 0.02, 0.025, d / 2],
      ].map((b, i) => (
        <Mesh3d key={`s${i}`} transform={Transform.fromXyz(b[0], b[1], b[2])}>
          <Cuboid half_size={[b[3], b[4], b[5]]} />
          <StandardMaterial {...wood} />
        </Mesh3d>
      ))}
      {/* wainscot: a darker panel below the dado (not in every kind of place) */}
      {RM.wain !== null && (
        <Mesh3d transform={Transform.fromXyz(0, 0.55, zb + 0.008)}>
          <Cuboid half_size={[w / 2, 0.45, 0.008]} />
          <StandardMaterial base_color={RM.wain ?? "#5c4332"} perceptual_roughness={0.75} />
        </Mesh3d>
      )}
      {torch && (
        <PointLight transform={Transform.fromXyz(-w * 0.3, 1.8, zb + 0.6)} intensity={LANTERN ? 5_000 : 90_000} color="#ff9a4a" range={14} />
      )}
      {/* fixtures built into the room (the room's design names them): beams, a hearth, a counter, columns, shelves, barrels */}
      {FX.has("beams") && [-0.33, 0, 0.33].map((z, i) => (
        <Mesh3d key={`bm${i}`} transform={Transform.fromXyz(0, RM.h - 0.14, d * z)}>
          <Cuboid half_size={[w / 2, 0.14, 0.14]} />
          <StandardMaterial base_color="#2a1d12" perceptual_roughness={0.9} />
        </Mesh3d>
      ))}
      {FX.has("hearth") && (
        <>
          <Mesh3d transform={Transform.fromXyz(-w / 2 + 0.3, 1.0, -d * 0.1)}>
            <Cuboid half_size={[0.3, 1.0, 1.1]} />
            <StandardMaterial base_color="#6e675d" perceptual_roughness={1} />
          </Mesh3d>
          <Mesh3d transform={Transform.fromXyz(-w / 2 + 0.62, 0.55, -d * 0.1)}>
            <Cuboid half_size={[0.05, 0.5, 0.65]} />
            <StandardMaterial base_color="#120d0a" perceptual_roughness={1} />
          </Mesh3d>
          <Mesh3d transform={Transform.fromXyz(-w / 2 + 0.7, 0.3, -d * 0.1)}>
            <Cuboid half_size={[0.04, 0.22, 0.4]} />
            <StandardMaterial base_color="#ff8a2a" unlit emissive={glow("#ff7a1a", 6)} />
          </Mesh3d>
          <PointLight transform={Transform.fromXyz(-w / 2 + 1.3, 0.8, -d * 0.1)} intensity={LANTERN ? 8_000 : 140_000} color="#ff8a3a" range={12} />
        </>
      )}
      {FX.has("barrels") && [[w / 2 - 0.6, -d / 2 + 0.6], [w / 2 - 1.5, -d / 2 + 0.55]].map((q, i) => (
        <Mesh3d key={`br${i}`} transform={Transform.fromXyz(q[0], 0.45, q[1])}>
          <Cylinder radius={0.32} half_height={0.45} />
          <StandardMaterial base_color="#4a3320" perceptual_roughness={0.9} />
        </Mesh3d>
      ))}
      {FX.has("counter") && (
        <>
          <Mesh3d transform={Transform.fromXyz(w / 2 - 0.55, 0.55, -d * 0.25)}>
            <Cuboid half_size={[0.4, 0.55, Math.min(1.8, d * 0.25)]} />
            <StandardMaterial base_color={RM.wain ?? "#3b2b1d"} perceptual_roughness={0.8} />
          </Mesh3d>
          <Mesh3d transform={Transform.fromXyz(w / 2 - 0.55, 1.12, -d * 0.25)}>
            <Cuboid half_size={[0.46, 0.04, Math.min(1.85, d * 0.26)]} />
            <StandardMaterial base_color={RM.trim ?? "#2c2016"} perceptual_roughness={0.5} />
          </Mesh3d>
        </>
      )}
      {FX.has("columns") && [[-0.25, -0.2], [0.25, -0.2], [-0.25, 0.25], [0.25, 0.25]].map((q, i) => (
        <Mesh3d key={`cl${i}`} transform={Transform.fromXyz(q[0] * w, RM.h / 2, q[1] * d)}>
          <Cylinder radius={0.22} half_height={RM.h / 2} />
          <StandardMaterial base_color={RM.trim ?? "#8e8573"} perceptual_roughness={0.8} />
        </Mesh3d>
      ))}
      {FX.has("shelves") && [1.0, 1.6, 2.2].filter((y) => y < RM.h - 0.3).map((y, i) => (
        <Entity key={`sh${i}`} transform={Transform.fromXyz(-w / 2 + 0.22, y, d * 0.28)}>
          <Mesh3d>
            <Cuboid half_size={[0.2, 0.025, Math.min(1.2, d * 0.2)]} />
            <StandardMaterial base_color={RM.trim ?? "#4a3426"} perceptual_roughness={0.7} />
          </Mesh3d>
          {[-0.8, -0.3, 0.2, 0.7].map((z, k) => (
            <Mesh3d key={k} transform={Transform.fromXyz(0, 0.12, z * Math.min(1, d * 0.16))}>
              <Cuboid half_size={[0.1, 0.1 + ((i + k) % 3) * 0.04, 0.1]} />
              <StandardMaterial base_color={["#7a5a3a", "#3f5a4a", "#6a3a3a", "#8a7a4a"][(i + k) % 4]} perceptual_roughness={0.85} />
            </Mesh3d>
          ))}
        </Entity>
      ))}
      {/* two windows on the back wall: a frame, a pane of sky, and the light it lets in */}
      {wins.map((x, i) => (
        <Entity key={`w${i}`} transform={Transform.fromXyz(0, 0, 0)}>
          <Mesh3d transform={Transform.fromXyz(x, WIN[i].y, zb + 0.03)}>
            <Cuboid half_size={[WIN[i].w + 0.1, WIN[i].h + 0.1, 0.025]} />
            <StandardMaterial {...frame} />
          </Mesh3d>
          {LANTERN ? (
            <ShaderMesh name={`pane${i}`} shape={`box(${WIN[i].w * 2}, ${WIN[i].h * 2}, 0.02)`} position={[x, WIN[i].y, zb + 0.062]} wgsl={LANTERN_PANE_WGSL} uniforms={{ top: lanternSky(elev)[0], mid: lanternSky(elev)[1], low: lanternSky(elev)[2], moon: [x + WIN[i].w * 0.45, WIN[i].y + WIN[i].h * 0.55, night || dusk ? 1 : 0, 0], span: [WIN[i].y - WIN[i].h, WIN[i].h * 2, 0, 0] }} />
          ) : (
            <Mesh3d transform={Transform.fromXyz(x, WIN[i].y, zb + 0.062)}>
              <Cuboid half_size={[WIN[i].w - 0.0, WIN[i].h, 0.01]} />
              <StandardMaterial base_color={paneC} unlit emissive={glow(paneC, paneK)} />
            </Mesh3d>
          )}
          <Mesh3d transform={Transform.fromXyz(x, WIN[i].y, zb + 0.075)}>
            <Cuboid half_size={[0.02, WIN[i].h, 0.012]} />
            <StandardMaterial {...frame} />
          </Mesh3d>
          <Mesh3d transform={Transform.fromXyz(x, WIN[i].y, zb + 0.075)}>
            <Cuboid half_size={[WIN[i].w, 0.02, 0.012]} />
            <StandardMaterial {...frame} />
          </Mesh3d>
          <PointLight transform={Transform.fromXyz(x, WIN[i].y + 0.15, zb + 0.5)} intensity={LANTERN ? 900 : torch ? lightI * 0.25 : lightI} color={lightC} range={12} />
        </Entity>
      ))}
      {/* a door on the right wall */}
      {RM.door !== false && (
        <>
          <Mesh3d transform={Transform.fromXyz(w / 2 - 0.04, RM.h > 4 ? 1.5 : 1.05, d * 0.2)}>
            <Cuboid half_size={[0.03, RM.h > 4 ? 1.5 : 1.05, RM.h > 4 ? 0.8 : 0.5]} />
            <StandardMaterial {...wood} />
          </Mesh3d>
          <Mesh3d transform={Transform.fromXyz(w / 2 - 0.07, 1.0, d * 0.2 + (RM.h > 4 ? 0.65 : 0.38))}>
            <Sphere radius={0.04} />
            <StandardMaterial {...BRASS} />
          </Mesh3d>
        </>
      )}
      {/* a rug under the middle of the room (some places have none) */}
      {RM.rug !== null && (
        <Mesh3d transform={Transform.fromXyz(0, 0.006, 0.2)}>
          <Cuboid half_size={[Math.min(RM.style === "church" ? 1.1 : 2.2, w * 0.3), 0.006, RM.style === "church" ? d * 0.4 : Math.min(1.6, d * 0.28)]} />
          <StandardMaterial {...(LANTERN ? { base_color: roomTone(0.62).base, unlit: true } : { base_color: RM.rug ?? "#6b2f2a", perceptual_roughness: 1 })} />
        </Mesh3d>
      )}
      {/* pictures on the left wall */}
      {RM.pictures !== false && [-0.22, 0.2].map((z, i) => (
        <Mesh3d key={`p${i}`} transform={Transform.fromXyz(-w / 2 + 0.03, 1.75, d * z)}>
          <Cuboid half_size={[0.02, 0.3, 0.22 + i * 0.08]} />
          <StandardMaterial base_color={i ? "#2f3a2c" : "#3a2f26"} perceptual_roughness={0.5} />
        </Mesh3d>
      ))}
    </>
  );
}

// ---- stage: cues the story directs (R.stage), played by the reader's position (p = the world's progress through its text, 0..1)
type V3 = [number, number, number];
const cueQ = (c: any, p: number) => clamp((p - c.p0) / Math.max(1e-4, c.p1 - c.p0));
const bell = (q: number) => Math.sin(Math.PI * clamp(q));
let aimS = 0; // the judge swings the lens onto the people (0..1), eased
let crowdN = 0; // the judge asks for more people in the picture
let brightS = 0; // the judge lifts a frame it found too dark (0..1), eased
let frameS = 0; // the judge puts the camera on a character that was not in the picture (0..1), eased
let frameRef = "";
let widenS = 0; // how much extra room the camera is asked to give (0..1.5), eased
const vsub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vnorm = (a: V3): V3 => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
const vcross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const rr = (i: number, k: number) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
const backOut = (x: number) => { const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
/** A point in the sky, far off, in the direction az (radians from +Z toward +X; forward is -Z) and elevation el (radians). */
const skyPoint = (cam: V3, az: number, el: number, dist = 55): V3 => [cam[0] + Math.sin(az) * Math.cos(el) * dist, cam[1] + Math.sin(el) * dist, cam[2] - Math.cos(az) * Math.cos(el) * dist];
const moonAt = (c: any, q: number, cam: V3): V3 => skyPoint(cam, c.az + (q - 0.5) * 0.35, (c.el + 6 * bell(q)) * D2R);

/** The moon, a card showing one of 16 generated phase pictures (runtime/moon/, made by scripts/make-moon.py):
 *  unlit, so the sun doesn't wash it out, with a real terminator and maria. new at ph 0, full at ph 1. */
function Moon({ c, p, cam }: { c: any; p: number; cam: V3 }) {
  const q = cueQ(c, p);
  const vis = smooth(0, 0.1, q) * (1 - smooth(0.9, 1, q));
  if (vis < 0.01) return null;
  const pos = moonAt(c, q, cam);
  const ph = mix(c.ph[0], c.ph[1], smooth(0, 1, q));
  const size = 9.6 * (0.55 + 0.45 * vis);
  const away: V3 = [pos[0] * 2 - cam[0], pos[1] * 2 - cam[1], pos[2] * 2 - cam[2]]; // looking away from us turns the card's face toward us
  const cell = Math.round(clamp(ph) * 15);
  return (
    <Entity transform={Transform.fromXyz(...pos).lookingAt(away)}>
      {/* a cut-out card (alpha mask), not a blended one: a blended card's clear corners pick up the fog and show as a box */}
      <Mesh3d shadow={false}>
        <Plane3d normal={[0, 0, 1]} half_size={[size / 2, size / 2]} />
        <StandardMaterial base_color_texture={media(`lanthorn/moon/moon_${String(cell).padStart(2, "0")}.png`)} unlit alpha_mode={{ Mask: 0.5 }} double_sided />
      </Mesh3d>
    </Entity>
  );
}

/** A streak of fire across the sky, with a trail: the sun racing through its days. */
function SunStreak({ c, p, cam }: { c: any; p: number; cam: V3 }) {
  const q = cueQ(c, p);
  const vis = smooth(0, 0.06, q) * (1 - smooth(0.94, 1, q));
  if (vis < 0.01) return null;
  return (
    <>
      {Array.from({ length: 44 }, (_, k) => {
        const u = clamp(q - k * 0.009);
        const el = c.el + 62 * Math.sin(Math.PI * u);
        if (el < 1.5) return null; // below the horizon the sun is gone, not drawn over the sea
        const pt = skyPoint(cam, c.az + u * 2.6, el * D2R, 60);
        const sz = 2.2 * (1 - k * 0.019) * vis;
        return (
          <Mesh3d key={k} shadow={false} transform={at(...pt)}>
            <Sphere radius={Math.max(0.1, sz)} />
            <StandardMaterial base_color="#fff3d0" unlit emissive={glow(k === 0 ? "#fff0c0" : "#ffb04a", Math.max(2, 9 - k * 0.16))} />
          </Mesh3d>
        );
      })}
    </>
  );
}

const isRedSun = (c: any) => /red|halt|huge|giant|set|dying|low/.test(c.how ?? "");

/** A huge red sun hanging low: the dying sun of the far future. */
function RedSun({ c, p, cam, f }: { c: any; p: number; cam: V3; f: number }) {
  const q = cueQ(c, p);
  const vis = smooth(0, 0.12, q) * (1 - smooth(0.88, 1, q));
  if (vis < 0.01) return null;
  const pt = skyPoint(cam, c.az, c.el * D2R, 70);
  const r = 13 * (0.6 + 0.4 * vis);
  const pulse = 1 + 0.06 * Math.sin(f * 0.07);
  return (
    <>
      {[2.4, 1.95, 1.6, 1.3].map((k, i) => (
        <Mesh3d key={i} shadow={false} transform={at(...pt)}>
          <Sphere radius={r * k} />
          <StandardMaterial base_color={Srgba.hex("#ff6a3a").with_alpha(0.05 + 0.035 * i)} alpha_mode="Blend" unlit emissive={glow("#ff5a2a", 0.5 * pulse)} />
        </Mesh3d>
      ))}
      <Mesh3d shadow={false} transform={at(...pt)}>
        <Sphere radius={r} />
        <StandardMaterial base_color="#d9442a" unlit emissive={glow("#e8502a", 3.2 * pulse)} />
      </Mesh3d>
    </>
  );
}

/** An eclipse: a black disc with a bright corona in the sky. */
function Eclipse({ c, p, cam }: { c: any; p: number; cam: V3 }) {
  const q = cueQ(c, p);
  const vis = smooth(0, 0.2, q) * (1 - smooth(0.8, 1, q));
  if (vis < 0.01) return null;
  const pt = skyPoint(cam, c.az, c.el * D2R, 60);
  const away: V3 = [pt[0] * 2 - cam[0], pt[1] * 2 - cam[1], pt[2] * 2 - cam[2]];
  const r = 7.5 * vis;
  return (
    <Entity transform={Transform.fromXyz(...pt).lookingAt(away)}>
      <Mesh3d shadow={false} transform={at(0, 0, 0.1)}>
        <Sphere radius={r} />
        <StandardMaterial base_color="#050507" unlit emissive={glow("#050507", 1)} />
      </Mesh3d>
      <Mesh3d shadow={false}>
        <Torus minor_radius={r * 0.09} major_radius={r * 1.02} />
        <StandardMaterial base_color="#ffe2a8" unlit emissive={glow("#ffd890", 5 * vis)} />
      </Mesh3d>
    </Entity>
  );
}

/** Where a creature is, as it crosses: a straight walk or flight along its path. */
function creatureAt(c: any, q: number, f: number): { x: number; y: number; z: number; yaw: number; size: number } {
  const it = c.items[0];
  const dir = it.rotY > 0 ? 1 : -1;
  const x = it.pos[0] + dir * 18 * q;
  const fly = c.what === "butterfly" || c.what === "bird";
  const y = fly ? (c.what === "bird" ? 2.3 + Math.sin(q * 9 + f * 0.02) * 0.6 : 3 + Math.sin(q * 9 + f * 0.02) * 0.9) : 0; // (a bird crosses low enough to be in the frame of a camera set for people)
  const z = it.pos[2] + (fly ? Math.sin(q * 6) * 1.5 : Math.sin(q * 7) * 0.8);
  return { x, y, z, yaw: it.rotY, size: c.what === "crab" ? 2.4 : c.what === "butterfly" ? 2.4 : c.what === "beast" ? 1.6 : 2.6 };
}

/** A creature crossing the view (procedural: crab, butterfly, bird). */
function Creature({ c, p, f }: { c: any; p: number; f: number }) {
  const q = cueQ(c, p);
  const vis = smooth(0, 0.08, q) * (1 - smooth(0.92, 1, q));
  if (vis < 0.01 || p < c.p0 - 0.01 || p > c.p1 + 0.01) return null;
  const cr = creatureAt(c, q, f);
  const gait = Math.sin(f * 0.45);
  if (c.what === "bird" && c.items[0]?.model) {
    const mdl = c.items[0].model;
    return (
      <Entity transform={at(cr.x, cr.y, cr.z, rot(0, cr.yaw, 0))}>
        <Model src={media(mdl.file)} rotation={[0, mdl.yaw, 0]} scale={mdl.scale * vis} animation={mdl.clip} time={(f / 30) * 1.6} loop />
      </Entity>
    );
  }
  if (c.what === "butterfly" || c.what === "bird") {
    const flap = 0.55 + Math.sin(f * (c.what === "bird" ? 0.35 : 0.6)) * (c.what === "bird" ? 0.6 : 0.8); // wings held up in a V so they show from the side
    const col = c.what === "bird" ? "#2a2a33" : "#f4f1e8";
    const w = cr.size * vis;
    return (
      <Entity transform={at(cr.x, cr.y, cr.z, rot(0, cr.yaw))}>
        <Mesh3d shadow={false}>
          <Capsule3d radius={0.06 * w} half_length={0.3 * w} />
          <StandardMaterial base_color="#3a3228" />
        </Mesh3d>
        {[-1, 1].map((sd) => (
          <Entity key={sd} transform={at(0, 0, 0, rot(0, 0, sd * flap))}>
            <Mesh3d shadow={false} transform={at(sd * 0.55 * w, 0, 0.05 * w)}>
              <Cuboid half_size={[0.55 * w, 0.012, 0.38 * w]} />
              <StandardMaterial base_color={col} perceptual_roughness={0.6} unlit />
            </Mesh3d>
          </Entity>
        ))}
      </Entity>
    );
  }
  const mdl = c.items[0]?.model;
  if (c.what === "beast" && mdl) {
    const s = vis;
    return (
      <Entity transform={at(cr.x, 0, cr.z, rot(0, cr.yaw))}>
        <Model src={media(mdl.file)} rotation={[0, mdl.yaw, 0]} scale={mdl.scale * s} animation={mdl.clip} time={(f / 30) * 1.2} loop />
      </Entity>
    );
  }
  if (c.what === "beast") {
    // a four-legged animal: coloured and proportioned by its name (rabbit: white with long ears; dog; cat; horse; anything else a plain brown beast)
    const w = String(c.kind ?? "");
    const big = /horse|ox|cow|bull|deer|bear|wolf|lion|tiger|elephant/.test(w);
    const small = /rabbit|hare|cat|rat|mouse|squirrel|fox|dog|hound/.test(w);
    const col = /rabbit|hare|white|sheep|lamb|swan/.test(w) ? "#efeae0" : /black|cat|panther|wolf|crow/.test(w) ? "#2b2926" : /fox|red/.test(w) ? "#b4581f" : /grey|gray|rat|mouse/.test(w) ? "#77746d" : "#7b5a3a";
    const long = /rabbit|hare/.test(w);
    const s = cr.size * vis * (big ? 1.5 : small ? 0.8 : 1);
    const hop = long ? Math.abs(Math.sin(f * 0.22)) * 0.5 * s : 0;
    const leg = (x: number, z: number, ph: number) => (
      <Mesh3d key={`${x}${z}`} shadow={false} transform={at(x * s, 0.22 * s + (long ? 0 : Math.max(0, Math.sin(f * 0.4 + ph)) * 0.08 * s), z * s)}>
        <Capsule3d radius={0.06 * s} half_length={0.16 * s} />
        <StandardMaterial base_color={col} perceptual_roughness={0.9} />
      </Mesh3d>
    );
    return (
      <Entity transform={at(cr.x, hop, cr.z, rot(0, cr.yaw + Math.PI / 2))}>
        <Mesh3d shadow={false} transform={at(0, 0.5 * s, 0).withScale([1.5, 0.8, 0.85])}>
          <Sphere radius={0.3 * s} />
          <StandardMaterial base_color={col} perceptual_roughness={0.95} />
        </Mesh3d>
        <Mesh3d shadow={false} transform={at(0.5 * s, 0.68 * s, 0)}>
          <Sphere radius={0.17 * s} />
          <StandardMaterial base_color={col} perceptual_roughness={0.95} />
        </Mesh3d>
        {[-1, 1].map((sd) => (
          <Mesh3d key={sd} shadow={false} transform={at(0.46 * s, (long ? 0.98 : 0.84) * s, sd * 0.08 * s)}>
            <Capsule3d radius={0.035 * s} half_length={(long ? 0.2 : 0.07) * s} />
            <StandardMaterial base_color={col} perceptual_roughness={0.95} />
          </Mesh3d>
        ))}
        <Mesh3d shadow={false} transform={at(-0.48 * s, 0.55 * s, 0)}>
          <Sphere radius={0.07 * s} />
          <StandardMaterial base_color={long ? "#ffffff" : col} perceptual_roughness={0.95} />
        </Mesh3d>
        {[leg(0.3, 0.12, 0), leg(0.3, -0.12, 3), leg(-0.3, 0.12, 3), leg(-0.3, -0.12, 0)]}
      </Entity>
    );
  }
  // a crab: a domed red shell raised on bent legs, stalked eyes, and two raised pincers
  const s = cr.size * vis;
  return (
    <Entity transform={at(cr.x, 0.62 * s, cr.z, rot(0, cr.yaw + Math.PI / 2))}>
      <Mesh3d shadow={false} transform={at(0, 0, 0).withScale([1.5, 0.6, 1])}>
        <Sphere radius={0.45 * s} />
        <StandardMaterial base_color="#9a3420" perceptual_roughness={0.45} />
      </Mesh3d>
      {[-1, 1].map((sd) => (
        <Entity key={sd} transform={at(0, 0, 0)}>
          {/* eye stalk with an eye on top */}
          <Mesh3d shadow={false} transform={at(sd * 0.2 * s, 0.34 * s, 0.4 * s)}>
            <Capsule3d radius={0.025 * s} half_length={0.09 * s} />
            <StandardMaterial base_color="#c9bba0" />
          </Mesh3d>
          <Mesh3d shadow={false} transform={at(sd * 0.2 * s, 0.47 * s, 0.4 * s)}>
            <Sphere radius={0.06 * s} />
            <StandardMaterial base_color="#161210" perceptual_roughness={0.2} />
          </Mesh3d>
          {/* arm up to a pincer: two jaws */}
          <Mesh3d shadow={false} transform={at(sd * 0.82 * s, 0.1 * s, 0.38 * s, rot(0.5, 0, sd * -0.7))}>
            <Capsule3d radius={0.05 * s} half_length={0.3 * s} />
            <StandardMaterial base_color="#a53a22" />
          </Mesh3d>
          <Mesh3d shadow={false} transform={at(sd * 1.0 * s, 0.38 * s + Math.max(0, gait) * 0.06 * s, 0.7 * s).withScale([0.8, 0.5, 1.5])}>
            <Sphere radius={0.2 * s} />
            <StandardMaterial base_color="#b8422a" perceptual_roughness={0.4} />
          </Mesh3d>
          <Mesh3d shadow={false} transform={at(sd * 1.0 * s, 0.38 * s + Math.max(0, gait) * 0.06 * s, 0.98 * s).withScale([0.4, 0.28, 1.0])}>
            <Cone radius={0.12 * s} height={0.4 * s} />
            <StandardMaterial base_color="#b8422a" perceptual_roughness={0.4} />
          </Mesh3d>
          {/* four bent walking legs */}
          {[0, 1, 2, 3].map((i) => (
            <Entity key={i} transform={at(sd * 0.55 * s, -0.05 * s, (-0.4 + i * 0.27) * s + Math.sin(f * 0.45 + i * 1.7 + (sd > 0 ? 0 : 3)) * 0.06 * s)}>
              <Mesh3d shadow={false} transform={at(sd * 0.22 * s, -0.1 * s, 0, rot(0, 0, sd * -0.9))}>
                <Capsule3d radius={0.032 * s} half_length={0.26 * s} />
                <StandardMaterial base_color="#7a2a1a" />
              </Mesh3d>
              <Mesh3d shadow={false} transform={at(sd * 0.45 * s, -0.38 * s, 0, rot(0, 0, sd * 0.4))}>
                <Capsule3d radius={0.026 * s} half_length={0.2 * s} />
                <StandardMaterial base_color="#6a2216" />
              </Mesh3d>
            </Entity>
          ))}
        </Entity>
      ))}
    </Entity>
  );
}

/** Models that spring up (and fade away like vapour) across the view. */
function Grow({ c, p, f }: { c: any; p: number; f: number }) {
  const q = cueQ(c, p);
  if (p < c.p0 - 0.02 || p > c.p1 + 0.02) return null;
  const how: string = c.how || "sprout";
  return (
    <>
      {(c.items as any[]).map((it, i) => {
        const up = how.includes("melt") ? 1 : clamp(backOut(clamp((q - it.d) / 0.28)), 0, 1.15);
        const down = how.includes("rise") ? 0 : smooth(0.55 + it.d * 0.4, 0.9 + it.d * 0.1, q);
        const sc = it.scale * up * (1 - down);
        if (sc < 0.004) return null;
        if (it.tower) {
          // a dream tower: glassy blue-grey, lit windows, rising out of the ground
          const g = up * (1 - down);
          const h = it.tower.h * g;
          if (h < 0.05) return null;
          return (
            <Entity key={i} transform={at(it.pos[0], it.pos[1], it.pos[2], rot(0, it.rotY))}>
              <Mesh3d shadow={false} transform={at(0, h / 2, 0)}>
                <Cuboid half_size={[it.tower.w / 2, h / 2, it.tower.w / 2]} />
                <StandardMaterial base_color={Srgba.hex("#9fb4d6").with_alpha(0.62)} alpha_mode="Blend" perceptual_roughness={0.2} metallic={0.3} />
              </Mesh3d>
              {Array.from({ length: Math.min(9, Math.floor(h / 2.2)) }, (_, r) => (
                <Mesh3d key={r} shadow={false} transform={at(0, 1.6 + r * 2.2, it.tower.w / 2 + 0.02)}>
                  <Cuboid half_size={[it.tower.w * 0.38, 0.35, 0.02]} />
                  <StandardMaterial base_color="#ffe6a8" unlit emissive={glow("#ffd37a", 1.4 + 0.6 * Math.sin(f * 0.2 + r + i))} />
                </Mesh3d>
              ))}
              <Mesh3d shadow={false} transform={at(0, h + 0.5 * g, 0)}>
                <Cone radius={it.tower.w * 0.45} height={Math.max(0.1, 2.2 * g)} />
                <StandardMaterial base_color="#c9d6ee" perceptual_roughness={0.3} />
              </Mesh3d>
            </Entity>
          );
        }
        return <Model key={i} src={media(it.file)} position={[it.pos[0], it.pos[1] - down * 3, it.pos[2]]} rotation={[0, it.rotY + Math.sin(f * 0.05 + i) * 0.04 + down * 1.5, 0]} scale={sc} />;
      })}
    </>
  );
}

/** Speed lines rushing past the camera. */
function Streaks({ c, p, cam, look, f }: { c: any; p: number; cam: V3; look: V3; f: number }) {
  const q = cueQ(c, p);
  const vis = smooth(0, 0.08, q) * (1 - smooth(0.92, 1, q));
  if (vis < 0.01) return null;
  const k = 0.012 * (1 + c.amount * 2.5);
  return (
    <Entity transform={Transform.fromXyz(...cam).lookingAt(look)}>
      {Array.from({ length: 36 }, (_, i) => {
        const depth = 3 + ((rr(i, 5) + f * k * (0.6 + rr(i, 3) * 1.2)) % 1) * 55;
        const len = 5 + rr(i, 4) * 14;
        return (
          <Mesh3d key={i} shadow={false} transform={Transform.fromXyz((rr(i, 1) - 0.5) * 16, (rr(i, 2) - 0.5) * 9, -depth)}>
            <Cuboid half_size={[0.025, 0.025, len / 2]} />
            <StandardMaterial base_color="#dfeaff" unlit emissive={glow("#cfe0ff", 1.6 * vis)} />
          </Mesh3d>
        );
      })}
    </Entity>
  );
}

// ---- looks: the whole frame's style (R.style), picked per book from its text and overridable by the reader (src/lib/style.ts)
const STYLE: string = (R.style as string) ?? "cinematic";
const PAINTED = ["storybook", "cartoon", "dream", "pixel"].includes(STYLE);
/** the flat sky the painted looks fill behind everything: from the world's starting hour and weather */
/** how bright the passage is lit now, beside an ordinary one (the lights follow it frame by frame, in every look) */
const toneLight = () => mix(TN.a.grade.lum * (1.3 - 0.7 * TN.a.dark), TN.b.grade.lum * (1.3 - 0.7 * TN.b.dark), TN.k);
/** a colour of a painted look (its shadows, its mid tones) under the tone the place opens on: night and dread paint darker and cooler, joy warmer */
function lookTone(h: string): string {
  const T0 = TONES[0], k = clamp(1.3 - 0.75 * T0.dark, 0.45, 1.15) * (R.sun.startElev < -4 && !R.interior ? 0.55 : 1) /* (a lamp-lit room is not darkened for the night outside) */;
  const c = graded(h, T0.grade, k);
  return c2h(T0.sky ? mixC(c, h2c(T0.sky[R.sun.startElev < -4 ? 1 : 2]).map((v) => v * (R.sun.startElev < -4 ? 1.6 : 1)) as RGB3, 0.4) : c);
}
const NIGHT_COOL = R.sun.startElev < -4 && !R.interior ? -0.12 : 0;
function skyColours(): [string, string] {
  // the tone of the passage this place opens on: its own sky, or the hour's under its grade
  const T0 = TONES[0], two = skyColours0();
  return (T0.sky ? [T0.sky[1], T0.sky[2]] : two).map((h: string) => c2h(graded(h, T0.grade))) as [string, string];
}
function skyColours0(): [string, string] {
  if (R.weather === "overcast" || R.weather === "rain" || R.weather === "storm" || R.weather === "fog" || R.weather === "snow") return ["#8d95a3", "#d4d8de"];
  const e = R.sun.startElev;
  if (e < 0) return ["#0b1030", "#2b3366"];
  if (e < 12) return ["#6e5f95", "#f0a574"];
  if (e < 40) return ["#7fb0dc", "#f0e2c8"];
  return ["#6fa6d8", "#dfe6ee"];
}

// ---- lantern: the world as a magic-lantern slide. Everything is lit only from behind, so people and things are dark shapes with
// a rim of light; the sky, walls and water carry the colour. The same live 3D, so acting, cameras, creatures and waves move.
const LANTERN = STYLE === "lantern";
const LANTERN_SKY_WGSL = `
fn shade(in: VertexOutput) -> vec4<f32> {
  let d = normalize(in.world_position.xyz - view.world_position.xyz);
  let h = clamp(d.y * 2.6, 0.0, 1.0);
  var col = mix(u_low().rgb, u_mid().rgb, smoothstep(0.04, 0.5, h));
  col = mix(col, u_top().rgb, smoothstep(0.42, 1.0, h));
  let s = normalize(u_sun().xyz);
  let a = dot(d, s);
  col = mix(col, mix(u_low().rgb, u_glow().rgb, 0.55), clamp(pow(max(a, 0.0), 60.0) * 0.6, 0.0, 1.0));
  col = mix(col, u_glow().rgb, clamp(pow(max(a, 0.0), 600.0), 0.0, 1.0));
  col = mix(col, u_glow().rgb * 1.5, smoothstep(0.99955, 0.99965, a));
  // stars, thinning toward the light and the horizon, twinkling slowly
  let g = d * 190.0;
  let c = floor(g);
  let n = fract(sin(dot(c, vec3<f32>(12.9898, 78.233, 37.719))) * 43758.5453);
  let star = step(0.996, n) * (1.0 - smoothstep(0.12, 0.32, length(fract(g) - 0.5))) * smoothstep(0.25, 0.7, h);
  col += vec3<f32>(star * u_stars().x * (0.7 + 0.3 * sin(globals.time * 1.7 + n * 900.0)));
  return vec4<f32>(col, 1.0);
}`;
/** the lantern's sky: four far walls and a lid, coloured by the direction looked in */
function LanternSky({ elev, sun }: { elev: number; sun: V3 }) {
  const [top, mid, low, glowc] = lanternSky(elev);
  const starsOf = (t: any) => (/overcast|rain|storm|fog|snow/.test(wxOf(t)) ? 0 : elev < -4 ? 1 : elev < 14 ? 0.6 : 0);
  const stars = mix(starsOf(TN.a), starsOf(TN.b), TN.k);
  const walls: [string, V3][] = [["box(1000, 700, 1)", [0, 300, -480]], ["box(1000, 700, 1)", [0, 300, 480]], ["box(1, 700, 1000)", [-480, 300, 0]], ["box(1, 700, 1000)", [480, 300, 0]], ["box(1000, 1, 1000)", [0, 600, 0]]];
  return <>{walls.map(([shape, position], i) => <ShaderMesh key={i} name={`sky${i}`} shape={shape} position={position} wgsl={LANTERN_SKY_WGSL} uniforms={{ top, mid, low, glow: glowc, sun: [sun[0], sun[1], sun[2], 0], stars: [stars, 0, 0, 0] }} />)}</>;
}
/** where the lantern's light stands: low, behind whatever the camera looks at, a little to the right */
function lanternSun(cam: number[], look: number[]): V3 {
  const x = look[0] - cam[0], z = look[2] - cam[2], l = Math.hypot(x, z) || 1;
  const a = Math.atan2(x / l, z / l) - 0.11;
  return [Math.sin(a), 0.035, Math.cos(a)];
}
/** [top, middle, horizon, glow] of the lantern's sky for a sun height and the weather */
function lanternSky(elev: number): [string, string, string, string] {
  // the tone's own sky when it has one, else the hour's; either way under its grade, the upper sky sinking as the dark closes in
  const one = (t: any): RGB3[] => ((t.sky as string[] | null) ?? lanternSky0(elev, wxOf(t))).map((h, i) => graded(h, t.grade, i < 2 ? 1.2 - 0.4 * t.dark : 1));
  const A = one(TN.a), B = TN.b === TN.a ? A : one(TN.b);
  return A.map((c, i) => c2h(mixC(c, B[i], TN.k))) as [string, string, string, string];
}
function lanternSky0(elev: number, wx: string): [string, string, string, string] {
  if (/overcast|rain|storm|snow/.test(wx)) return elev < -4 ? ["#07090f", "#141a28", "#38425a", "#9fb0d0"] : ["#252b3a", "#4a5266", "#a2a6ae", "#ece6da"];
  if (elev < -4) return ["#05061a", "#101645", "#3a4585", "#bcd0ff"];
  if (wx === "fog") return elev < -4 ? ["#060a1e", "#16235a", "#4c5ea0", "#d4e0ff"] : ["#1e1440", "#6c3a70", "#e8946a", "#ffe0ac"];
  if (elev < 14) return ["#160d2e", "#4a2550", "#e0915f", "#ffe2a8"];
  return ["#2c4a7c", "#6f8fb4", "#f0cf9a", "#fff0c8"];
}

function Scene() {
  const f = useCurrentFrame();
  const live = R.live === true;
  const world = useGameState(WORLD0, stepWorld);
  const p = live ? world.t : clamp(f / (N - 1));
  const { elev, rising } = sunAt(p);
  TN = toneAt(p);
  {
    const A = exprOf(TN.a.mood ?? ""), B = exprOf(TN.b.mood ?? "");
    EXPR = { tilt: mix(A.tilt, B.tilt, TN.k), lift: mix(A.lift, B.lift, TN.k), smile: mix(A.smile, B.smile, TN.k), open: mix(A.open, B.open, TN.k) };
  }

  // directed shots: the host names the shot and how far through it we are; baked frames derive both from p
  const shots = (R.shots ?? []) as any[];
  let shotIdx = -1;
  let shotP = 0;
  if (shots.length) {
    if (live && world.shot >= 0) {
      shotIdx = Math.min(world.shot, shots.length - 1);
      shotP = world.shotP >= 0 ? world.shotP : 0;
    } else {
      shotIdx = shots.findIndex((x) => p >= x.p0 && p < x.p1);
      if (shotIdx < 0) shotIdx = p >= 1 ? shots.length - 1 : 0;
      shotP = clamp((p - shots[shotIdx].p0) / Math.max(1e-6, shots[shotIdx].p1 - shots[shotIdx].p0));
    }
  }
  const dirShot = shotIdx >= 0 && !(live && world.control) ? shots[shotIdx] : null;
  const sky = skyFor(elev, rising);
  const up = Math.max(0, Math.sin(clamp(elev, 0, 90) * D2R));
  const night = elev < -2;
  const e = night ? 38 : Math.max(elev, 4);
  const az = R.sun.azimuth;
  const sunPos: [number, number, number] = [Math.sin(az) * Math.cos(e * D2R) * 30, Math.sin(e * D2R) * 30, Math.cos(az) * Math.cos(e * D2R) * 30];
  const lowSun = 1 - smooth(4, 26, elev);
  const sunColor = night ? "#7f9cff" : lowSun > 0.4 ? "#ff9a5c" : R.sun.color;
  const illum = (night ? 1800 : 500 + 12500 * Math.pow(up, 0.65)) * R.sun.strength;

  const c = dirShot ?? R.camera;
  const ct = smooth(0, 1, dirShot ? shotP : p);
  // a slow handheld drift (a few seconds a swing), never a buzz: at 30 frames a second the old 1.7 rad/frame was an 8 Hz shudder
  const energy = toneNum("energy");
  const shake = (R.sun.cycles > 0 ? 0.004 + 0.014 * smooth(0.2, 0.8, p) : 0.002) + 0.03 * energy * energy;
  const jolt = 0.014 * Math.max(0, energy - 0.45) * 1.8; // a restless passage adds a quicker tremor to the slow sway
  // the orbit's centre slides sideways (along the camera's right) with A/D
  const OC = world.oc as number[];
  const orbit: [number, number, number] = [
    OC[0] + world.dist * Math.sin(world.yaw) * Math.cos(world.pitch),
    OC[1] + world.dist * Math.sin(world.pitch),
    OC[2] + world.dist * Math.cos(world.yaw) * Math.cos(world.pitch),
  ];
  if (live && R.room) {
    // never leave the room: clamp the orbit camera inside the walls and below the ceiling
    orbit[0] = clamp(orbit[0], -R.room.w / 2 + 0.4, R.room.w / 2 - 0.4);
    orbit[1] = clamp(orbit[1], 0.35, R.room.h - 0.35);
    orbit[2] = clamp(orbit[2], -R.room.d / 2 + 0.4, R.room.d / 2 - 0.4);
  }
  const cam: [number, number, number] = live && world.control
    ? orbit
    : live
    ? [world.sm.cam[0] + Math.sin(f * 0.045) * shake + Math.sin(f * 0.23) * jolt, world.sm.cam[1] + Math.cos(f * 0.037) * shake + Math.cos(f * 0.19) * jolt, world.sm.cam[2]]
    : [
        mix(c.from[0], c.to[0], ct) + Math.sin(f * 0.045) * shake + Math.sin(f * 0.23) * jolt,
        mix(c.from[1], c.to[1], ct) + Math.cos(f * 0.037) * shake + Math.cos(f * 0.19) * jolt,
        mix(c.from[2], c.to[2], ct),
      ];
  const look: [number, number, number] = live && world.control
    ? [
        R.room ? clamp(OC[0], -R.room.w / 2 + 0.4, R.room.w / 2 - 0.4) : OC[0],
        OC[1],
        R.room ? clamp(OC[2], -R.room.d / 2 + 0.4, R.room.d / 2 - 0.4) : OC[2],
      ]
    : live
    ? [world.sm.look[0], world.sm.look[1], world.sm.look[2]]
    : [mix(c.lookFrom[0], c.lookTo[0], ct), mix(c.lookFrom[1], c.lookTo[1], ct), mix(c.lookFrom[2], c.lookTo[2], ct)];
  const fovDeg = live ? world.sm.fov : c.fov;

  // ---- stage cues acting on the camera and the light (the free camera, when the viewer has taken it, is left alone)
  const cues: any[] = (R.stage ?? []) as any[];
  const on = (k: string) => cues.filter((c) => c.k === k && p >= c.p0 - 0.01 && p <= c.p1 + 0.01);
  const takenOver = live && world.control;
  let camS: V3 = [cam[0], cam[1], cam[2]];
  let lookS: V3 = [look[0], look[1], look[2]];
  let fovS = fovDeg;
  let upS: V3 = [0, 1, 0];
  let flashM = 1;
  let shakeS = 0;
  const moonCue = cues.find((c) => c.k === "moon");
  if (!takenOver) {
    // Frame what the story is doing: while a cue plays the camera pulls back (and widens) until the event is in the picture,
    // and for the sky it tilts up to find it. A tight close-up would miss it.
    const ramp = (c: any) => { const q = cueQ(c, p); return smooth(0, 0.18, q) * (1 - smooth(0.82, 1, q)); };
    let wide = 0;
    let skyW = 0;
    for (const c of on("grow")) wide = Math.max(wide, ramp(c));
    for (const c of on("streak")) wide = Math.max(wide, 0.7 * ramp(c));
    for (const c of on("flash")) wide = Math.max(wide, 0.7 * ramp(c));
    for (const c of on("quake")) wide = Math.max(wide, 0.8 * ramp(c));
    for (const c of on("sun")) skyW = Math.max(skyW, ramp(c));
    for (const c of on("dim")) if ((c.how ?? "").includes("eclipse")) skyW = Math.max(skyW, ramp(c));
    for (const c of on("creature")) wide = Math.max(wide, ramp(c));
    for (const c of on("moon")) skyW = Math.max(skyW, ramp(c));
    // a creature crossing wins over a sky event that is still running: it is the newest thing to look at
    for (const c of on("creature")) skyW *= 1 - 0.9 * ramp(c);
    if (wide > 0.001 || skyW > 0.001) {
      const w = Math.max(wide, 0.6 * skyW);
      const back = vsub(camS, lookS);
      const dNow = Math.hypot(back[0], back[1], back[2]) || 1;
      const want = 12; // metres from the subject: far enough for trees and towers to show around it
      const dNew = Math.max(dNow, want);
      // keep a gentle angle (a little above the horizon): a steep or overhead shot would pull back into a view of the ground
      const hz = Math.hypot(back[0], back[2]);
      const elev = Math.min(0.42, Math.max(-0.08, Math.atan2(back[1], Math.max(hz, 1e-3))));
      const ux = hz > 1e-3 ? back[0] / hz : 0;
      const uz = hz > 1e-3 ? back[2] / hz : 1;
      const tgt: V3 = [lookS[0] + ux * Math.cos(elev) * dNew, lookS[1] + Math.sin(elev) * dNew + 0.6, lookS[2] + uz * Math.cos(elev) * dNew];
      camS = [mix(camS[0], tgt[0], w), mix(camS[1], tgt[1], w) + 1.2 * w, mix(camS[2], tgt[2], w)];
      fovS = fovS + 9 * w;
    }
    for (const c of on("creature")) {
      // a reveal shot: the camera low and well back, looking straight at it as it crosses
      const cr = creatureAt(c, cueQ(c, p), f);
      const w = ramp(c);
      const camT: V3 = [cr.x * 0.35, 1.4 + cr.y * 0.4, cr.z + 9.5];
      camS = [mix(camS[0], camT[0], 0.9 * w), mix(camS[1], camT[1], 0.9 * w), mix(camS[2], camT[2], 0.9 * w)];
      lookS = [mix(lookS[0], cr.x, 0.95 * w), mix(lookS[1], cr.y + 0.7, 0.95 * w), mix(lookS[2], cr.z, 0.95 * w)];
    }
    if (skyW > 0.001) {
      const ecl = on("dim").find((c) => (c.how ?? "").includes("eclipse"));
      const tc = moonCue && on("moon").length ? moonCue : ecl ?? on("sun")[0];
      const target: V3 = tc.k === "moon" ? moonAt(tc, cueQ(tc, p), camS) : tc.k === "dim" ? skyPoint(camS, tc.az, tc.el * D2R, 60) : isRedSun(tc) ? skyPoint(camS, tc.az, tc.el * D2R, 70) : skyPoint(camS, tc.az + cueQ(tc, p) * 2.6, (tc.el + 62 * Math.sin(Math.PI * cueQ(tc, p))) * D2R, 60);
      const k = 0.85 * skyW;
      lookS = [mix(lookS[0], target[0], k), mix(lookS[1], target[1], k), mix(lookS[2], target[2], k)];
    }
    for (const c of on("cam")) {
      const q = cueQ(c, p);
      const b = bell(q);
      const a = c.amount ?? 0.6;
      const how: string = c.how || "";
      if (how.includes("look_up") || how.includes("sky") || how.includes("moon")) {
        const target: V3 = moonCue ? moonAt(moonCue, cueQ(moonCue, p), camS) : skyPoint(camS, Math.atan2(lookS[0] - camS[0], -(lookS[2] - camS[2])), 0.55);
        const w = smooth(0, 0.22, q) * (1 - smooth(0.8, 1, q));
        lookS = [mix(lookS[0], target[0], w), mix(lookS[1], target[1], w), mix(lookS[2], target[2], w)];
        camS = [camS[0], mix(camS[1], Math.max(0.5, camS[1] - 0.6), w), camS[2]]; // a little lower, to look up at it
      }
      if (how.includes("roll") || how.includes("spin")) {
        const ang = how.includes("spin") ? q * Math.PI * 2 * a : Math.sin(q * Math.PI * 2) * 0.6 * a;
        const fwd = vnorm(vsub(lookS, camS));
        const u: V3 = [0, 1, 0];
        const side = vcross(fwd, u);
        upS = [u[0] * Math.cos(ang) + side[0] * Math.sin(ang), u[1] * Math.cos(ang) + side[1] * Math.sin(ang), u[2] * Math.cos(ang) + side[2] * Math.sin(ang)];
      }
      if (how.includes("crane")) {
        camS = [camS[0], camS[1] + b * 9 * a, camS[2]];
        lookS = [lookS[0], lookS[1] + b * 2 * a, lookS[2]];
        // a crane over something close would end up staring at the ground (or at open water): never tilt down past about 20 degrees (8 with nobody there: the horizon stays in the picture)
        const hzC = Math.hypot(camS[0] - lookS[0], camS[2] - lookS[2]);
        lookS = [lookS[0], Math.max(lookS[1], camS[1] - Math.max(hzC, 0.5) * ((R.figures as any[]).length ? 0.36 : 0.14)), lookS[2]];
      }
      if (how.includes("punch") || how.includes("zoom")) {
        const fwd = vnorm(vsub(lookS, camS));
        camS = [camS[0] - fwd[0] * b * 7 * a, camS[1] - fwd[1] * b * 7 * a, camS[2] - fwd[2] * b * 7 * a];
        fovS = fovS * (1 - 0.42 * b * a);
      }
    }
    // the judge's request: this character was not in the picture, so the camera goes onto it, far enough back to take in its whole body
    if (frameS > 0.01 && frameRef) {
      const fg = (R.figures as any[]).find((x) => x.ref === frameRef) ?? (R.figures as any[]).find((x) => String(x.ref).includes(frameRef) || frameRef.includes(String(x.ref)));
      if (fg) {
        const cr = fg.kind === "creature";
        const hgt = cr ? (fg.rig?.body ?? fg.rig?.height ?? 0.5) : 1.75 * (fg.scale ?? 1);
        const ext = cr ? (fg.creature?.modelInfo ? (fg.rig?.height ?? 0.5) / 0.55 : (fg.rig?.height ?? 0.5) * 1.8) : 1.9 * (fg.scale ?? 1);
        const tgt: V3 = [fg.x, Math.max(0.15, hgt * 0.55), fg.z];
        const dist = Math.max(2.4, ext * 1.7);
        const hx = camS[0] - tgt[0], hz = camS[2] - tgt[2], hd = Math.hypot(hx, hz) || 1;
        const ux = Math.abs(hx) + Math.abs(hz) < 0.01 ? 0 : hx / hd, uz = Math.abs(hx) + Math.abs(hz) < 0.01 ? 1 : hz / hd;
        let want: V3 = [tgt[0] + ux * dist, Math.max(0.9, tgt[1] + ext * 0.2), tgt[2] + uz * dist];
        if (R.room) want = [Math.max(-R.room.w / 2 + 0.3, Math.min(R.room.w / 2 - 0.3, want[0])), Math.max(0.3, Math.min(R.room.h - 0.3, want[1])), Math.max(-R.room.d / 2 + 0.3, Math.min(R.room.d / 2 - 0.3, want[2]))];
        camS = [mix(camS[0], want[0], frameS), mix(camS[1], want[1], frameS), mix(camS[2], want[2], frameS)];
        lookS = [mix(lookS[0], tgt[0], frameS), mix(lookS[1], tgt[1], frameS), mix(lookS[2], tgt[2], frameS)];
      }
    }
    // the judge's request: a shot that was too tight is pulled back
    if (widenS > 0.01) {
      const back = vsub(camS, lookS);
      const k = 1 + 1.1 * widenS;
      camS = [lookS[0] + back[0] * k, lookS[1] + back[1] * k + 0.4 * widenS, lookS[2] + back[2] * k];
      fovS += 7 * widenS;
      // indoors the lens never goes out through a wall
      if (R.room) camS = [Math.max(-R.room.w / 2 + 0.3, Math.min(R.room.w / 2 - 0.3, camS[0])), Math.max(0.3, Math.min(R.room.h - 0.3, camS[1])), Math.max(-R.room.d / 2 + 0.3, Math.min(R.room.d / 2 - 0.3, camS[2]))];
    }
    // the judge's request: the subject was off to one side, so look at the people
    if (aimS > 0.01) {
      const ppl = (R.figures as any[]).filter((x) => !x.onMachine);
      if (ppl.length) {
        const cx = ppl.reduce((a, x) => a + x.x, 0) / ppl.length, cz = ppl.reduce((a, x) => a + x.z, 0) / ppl.length;
        lookS = [mix(lookS[0], cx, aimS), mix(lookS[1], 1.15, aimS * 0.6), mix(lookS[2], cz, aimS)];
      }
    }
    // the camera never sits inside or against a placed thing: unless it is looking at that thing, keep clear of it
    for (const a of R.assets as any[]) {
      if (a.label === "growth") continue; // flowers and grass tufts are underfoot: stepping round each one walked the camera into the person it was filming
      const dx = camS[0] - a.pos[0];
      const dz = camS[2] - a.pos[2];
      const d = Math.hypot(dx, dz);
      const focused = Math.hypot(lookS[0] - a.pos[0], lookS[2] - a.pos[2]) < 1.6;
      const need = focused ? 1.3 : 2.2;
      if (d < need && camS[1] < 3.5) {
        const ux = d > 1e-3 ? dx / d : 0;
        const uz = d > 1e-3 ? dz / d : 1;
        camS = [a.pos[0] + ux * need, camS[1], a.pos[2] + uz * need];
      }
    }
    for (const c of on("quake")) shakeS += 0.045 * (c.amount ?? 0.6) * bell(cueQ(c, p)); // a rumble you can read, not a jitter: the old one was three times this at a buzz of 11 Hz
    // whatever the cues did, a lens indoors stays inside the room (a pull-back to "see the event" would otherwise end up outside the walls)
    if (R.room) camS = [Math.max(-R.room.w / 2 + 0.3, Math.min(R.room.w / 2 - 0.3, camS[0])), Math.max(0.3, Math.min(R.room.h - 0.3, camS[1])), Math.max(-R.room.d / 2 + 0.3, Math.min(R.room.d / 2 - 0.3, camS[2]))];
  }
  let dimOv = 0; // a dark veil over the picture: the painted looks' flat sky ignores the lights, so the dimming is drawn on top
  let veil = "#04050c";
  for (const c of on("sun")) {
    if (!isRedSun(c)) continue;
    // a huge red sun means a dying, reddened day: the whole picture sinks into a deep red dusk
    const q = cueQ(c, p);
    const hold = smooth(0, 0.2, q) * (1 - smooth(0.8, 1, q));
    if (hold * 0.55 > dimOv) { dimOv = hold * 0.55; veil = "#3a0a06"; }
  }
  for (const c of on("moon")) {
    // the moon wants a night sky around it, not a flat grey one
    const q = cueQ(c, p);
    const hold = smooth(0, 0.2, q) * (1 - smooth(0.8, 1, q));
    if (hold * 0.62 > dimOv) { dimOv = hold * 0.62; veil = "#070a1c"; }
  }
  for (const c of on("dim")) {
    const q = cueQ(c, p);
    const hold = smooth(0, 0.25, q) * (1 - smooth(0.75, 1, q));
    const eclipse = (c.how ?? "").includes("eclipse");
    flashM *= 1 - 0.88 * (c.amount ?? 0.7) * hold;
    dimOv = Math.max(dimOv, (eclipse ? 0.6 : 0.78) * (c.amount ?? 0.7) * hold);
  }
  for (const c of on("flash")) {
    const b = bell(cueQ(c, p));
    if ((c.how || "").includes("light")) {
      const bolt = Math.max(0, Math.sin(f * 0.93) * Math.sin(f * 0.41 + 1.3) - 0.55) * 2.2;
      flashM *= 1 + 6 * bolt * b * (c.amount ?? 0.6);
    } else {
      flashM *= 1 + (c.amount ?? 0.6) * b * (Math.sin(f * 0.55) > 0 ? 1.7 : -0.7);
    }
  }
  if (shakeS > 0) camS = [camS[0] + Math.sin(f * 0.37) * shakeS, camS[1] + Math.cos(f * 0.47) * shakeS * 0.7, camS[2] + Math.sin(f * 0.31) * shakeS];

  // a last low-pass on what the camera shows: whatever noise reached the position or the aim (a stepped input, a cue's arithmetic, two
  // corrections taking turns) is smoothed out over a few frames, while the real moves (shots, drifts, pull-backs) are far slower and pass untouched.
  // The viewer's own free camera is never filtered.
  {
    const F: any = ((globalThis as any).__camflt ??= { c: null, l: null, f: -1 });
    if (takenOver || !F.c || Math.abs(f - F.f) > 20 || Math.hypot(camS[0] - F.c[0], camS[1] - F.c[1], camS[2] - F.c[2]) > 6) { F.c = [camS[0], camS[1], camS[2]]; F.l = [lookS[0], lookS[1], lookS[2]]; }
    else {
      const k = 0.3;
      F.c = [F.c[0] + (camS[0] - F.c[0]) * k, F.c[1] + (camS[1] - F.c[1]) * k, F.c[2] + (camS[2] - F.c[2]) * k];
      F.l = [F.l[0] + (lookS[0] - F.l[0]) * k, F.l[1] + (lookS[1] - F.l[1]) * k, F.l[2] + (lookS[2] - F.l[2]) * k];
      camS = [F.c[0], F.c[1], F.c[2]]; lookS = [F.l[0], F.l[1], F.l[2]];
    }
    F.f = f;
  }
  return (
    <AbsoluteFill style={{ background: "#05070b" }}>
      <Camera3d transform={Transform.fromXyz(...camS).lookingAt(lookS, upS)} projection={{ Perspective: { fov: (fovS * Math.PI) / 180 } }}>
        <DepthOfField focal_distance={Math.hypot(camS[0] - lookS[0], camS[2] - lookS[2])} aperture_f_stops={c.fstop} />
      </Camera3d>
      {LANTERN ? null : <Environment src={media(sky.file)} intensity={R.interior ? 0.35 : R.sky.intensity} rotation={R.sky.rotation} background={!R.interior} />}
      <AmbientLight brightness={(LANTERN ? 6 : (R.interior ? 220 : 30) * toneLight()) * (1 + (flashM - 1) * 0.6)} />
      {LANTERN ? (
        <DirectionalLight transform={Transform.fromXyz(lookS[0] * 2 - camS[0] + 1.2, lookS[1] + 0.5, lookS[2] * 2 - camS[2]).lookingAt(lookS)} illuminance={4200 * flashM} color={lanternSky(elev)[3]} />
      ) : (
        <DirectionalLight transform={Transform.fromXyz(...sunPos).lookingAt([0, 0, 0])} illuminance={(R.interior ? illum * 0.25 : illum) * flashM * toneLight()} color={sunColor} shadow_maps_enabled />
      )}
      {PAINTED ? <Shadows distance={36} firstCascade={36} cascades={1} mapSize={4096} /> : <Shadows distance={40} firstCascade={10} cascades={2} mapSize={2048} bias={0.03} normalBias={2} />}
      {LANTERN ? (
        <>
          <Fog color={R.interior ? c2h(mixC(h2c(roomTone().base), h2c(roomTone().warm), 0.3)) : lanternSky(elev)[1]} density={R.interior ? 0.035 : 0.006 + 0.05 * airNow("mist")} />
          <Bloom intensity={0.9} threshold={0.9} />
          <ToneMapping mode="none" />
          <Grade vignette={0.3 + 0.45 * TONES[0].dark} />
        </>
      ) : null}
      {R.fog.density > 0 && STYLE !== "pixel" && !LANTERN ? <Fog color={R.fog.color} density={STYLE === "cinematic" ? R.fog.density : R.fog.density * 0.5} /> : null}
      {STYLE === "cinematic" ? (
        <>
          <Bloom intensity={0.45} threshold={1.5} />
          <ToneMapping mode="aces" exposure={R.exposure * (1 + 0.8 * brightS)} />
          <Grade vignette={0.2 + 0.3 * TONES[0].dark} />
        </>
      ) : null}
      {STYLE === "storybook" ? (
        <>
          <Look mode="paint" bands={3} shadow={lookTone("#a9afc6")} mid={lookTone("#d8b6a8")} grain={0.3} rag={2} stroke={0.45} wash={0.55} saturate={1.08} calm="#97a366" foliage={0.6} cloudShadows={0.3} sky={skyColours()} />
          <Grade temperature={0.05 + NIGHT_COOL} vignette={0.2 + 0.25 * TONES[0].dark} />
        </>
      ) : null}
      {STYLE === "cartoon" ? (
        <>
          <Look mode="cartoon" outline="none" sky={skyColours()} wash={0.7} saturate={1.2} />
          <Outline color="#2b1d14" width={5} depth={0.05} far={42} />
          <Grade saturation={1.1} temperature={NIGHT_COOL} />
        </>
      ) : null}
      {STYLE === "dream" ? (
        <>
          <Look mode="paint" bands={4} shadow={lookTone("#cbc8e4")} mid={lookTone("#efdbe8")} grain={0.5} rag={3.6} stroke={0.7} saturate={0.95} cloudShadows={0.35} sky={skyColours()} />
          <Bloom intensity={0.9} threshold={0.85} />
          <Grade temperature={-0.02 + NIGHT_COOL} vignette={0.15 + 0.25 * TONES[0].dark} />
        </>
      ) : null}
      {STYLE === "noir" ? (
        <>
          <Look mode="ink" pixelSize={3} ink="#07080c" paper="#e9e5d9" line={0.12} threshold={0.45} band={0.5} />
          <Grade vignette={0.5} />
        </>
      ) : null}
      {STYLE === "pixel" ? (
        <>
          <Look mode="paint" bands={3} shadow={lookTone("#9aa0b8")} mid={lookTone("#cdb09f")} grain={0} rag={0} texel={0.045} texelJitter={0.06} wash={0.9} saturate={1.15} calm="#97a366" sky={skyColours()} />
          <Grade vignette={0.2} temperature={NIGHT_COOL} />
        </>
      ) : null}

      {R.ground ? (
        <Mesh3d transform={R.water ? Transform.fromXyz(0, 0, (R.water.zEdge + 70) / 2) : undefined}>
          <Plane3d normal={[0, 1, 0]} half_size={[70, R.water ? (70 - R.water.zEdge) / 2 : 70]} />
          {LANTERN ? (
            // the ground of a lantern slide is a dark shape too, a shade under the horizon's colour so it lifts toward the light with the haze
            <StandardMaterial base_color={c2h(mixC(h2c(lanternSky(elev)[2]), [0.02, 0.012, 0.03], 0.6))} unlit />
          ) : (
            <StandardMaterial
            base_color_texture={tex(R.ground.id, "diff.jpg")}
            normal_map_texture={tex(R.ground.id, "nor.jpg")}
            metallic_roughness_texture={tex(R.ground.id, "arm.jpg")}
            occlusion_texture={tex(R.ground.id, "arm.jpg")}
            metallic={1}
            perceptual_roughness={1}
            uv_transform={Affine2.fromScale([140 / R.ground.tile, (R.water ? 70 - R.water.zEdge : 140) / R.ground.tile])}
          />
          )}
        </Mesh3d>
      ) : null}
      {R.afloat ? <Raft w={R.afloat.w} d={R.afloat.d} x={R.afloat.x} z={R.afloat.z} /> : null}
      {LANTERN && !R.interior ? <LanternSky elev={elev} sun={lanternSun(camS, lookS)} /> : null}
      {R.water ? <Sea elev={elev} sunPos={LANTERN ? lanternSun(camS, lookS) : sunPos} night={night} sunColor={LANTERN ? lanternSky(elev)[3] : sunColor} weather={wxNow()} lower={R.afloat ? 0.38 : 0} /> : null}
      {R.room ? <Room p={p} /> : null}

      {R.assets.map((a: any, i: number) =>
        String(a.id).startsWith("bld:") ? (
          <Building key={i} a={a} />
        ) : String(a.id).startsWith("proc:") ? (
          <ProcProp key={i} a={a} />
        ) : (
          <Model key={i} src={media(a.file)} position={a.pos} rotation={[0, a.rotY, 0]} scale={a.scale} />
        ),
      )}
      {R.hero.kind === "time_machine" ? <Machine p={p} f={f} /> : null}
      {(R.figures as any[]).filter((x) => !x.onMachine).map((x, i) => (x.enter ? <Entity key={i} transform={at(0, p < x.enter - 0.003 ? -80 : 0, 0)}><Figure fig={x} f={f} p={p} /></Entity> : <Figure key={i} fig={x} f={f} p={p} />))}
      {crowdFigs(...crowdAnchor(shotIdx, dirShot, takenOver, camS, lookS)).map((x: any, i: number) => <Figure key={`c${i}`} fig={x} f={f} p={p} />)}
      {R.hero.sphinx ? <Sphinx /> : null}
      {HAS_RAIN ? <Rain f={f} amount={rainNow()} /> : null}
      {STYLE !== "noir" && STYLE !== "pixel" ? AIR_KINDS.map((k) => <Air key={k} kind={k} f={f} at={lookS} tint={LANTERN ? lanternSky(elev)[2] : R.fog.color} />) : null}

      {cues.map((c, i) => {
        if (c.k === "moon") return <Moon key={i} c={c} p={p} cam={camS} />;
        if (c.k === "sun") return isRedSun(c) ? LANTERN ? null : <RedSun key={i} c={c} p={p} cam={camS} f={f} /> : <SunStreak key={i} c={c} p={p} cam={camS} />;
        if (c.k === "creature") return <Creature key={i} c={c} p={p} f={f} />;
        if (c.k === "dim" && (c.how ?? "").includes("eclipse")) return <Eclipse key={i} c={c} p={p} cam={camS} />;
        if (c.k === "grow") return <Grow key={i} c={c} p={p} f={f} />;
        if (c.k === "streak") return <Streaks key={i} c={c} p={p} cam={camS} look={lookS} f={f} />;
        return null;
      })}

      {PAINTED ? (() => {
        // a paint look flattens the light, so the hour and the mood are laid over it: a veil of the night's or the tone's own dark, as deep as the passage is dark
        // (the veil is dark with only a breath of the sky's colour in it: the sky's own colour laid over a picture turns it to mud)
        const night = R.interior ? 0 : clamp((-elev - 3) / 9), sk = (TN.k < 0.5 ? TN.a : TN.b).sky as string[] | null;
        const op = clamp((1 - toneLight()) * 0.55 + night * 0.42, 0, 0.66);
        const dark: V3 = night > 0.3 ? [0.02, 0.03, 0.09] : [0.05, 0.04, 0.06];
        return op > 0.01 ? <div style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, background: c2h(sk ? mixC(mixC(h2c(sk[0]), h2c(sk[1]), 0.5), dark, 0.8) : dark), opacity: op }} /> : null;
      })() : null}
      {dimOv > 0.004 ? <div style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, background: veil, opacity: dimOv }} /> : null}
      {live && world.fade > 0.002 ? <div style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, background: "#000", opacity: world.fade }} /> : null}

      {R.lights.map((l: any, i: number) => (
        <PointLight key={i} transform={Transform.fromXyz(...(l.pos as [number, number, number]))} intensity={l.intensity * (LANTERN ? 0.015 : 1) * (0.92 + 0.08 * Math.sin(f * 0.37 + i))} color={l.color} range={14} />
      ))}
    </AbsoluteFill>
  );
}

registerRoot(() => <Composition id="scene" component={Scene} width={W} height={H} fps={R.fps} durationInFrames={N} />);
