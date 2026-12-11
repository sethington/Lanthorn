// Carries the people's motion (CMU capture, retargeted once onto Anny's cmu_mb rig, which raea 0.1.17 no longer reads) onto
// the bodies raea's character tool writes now (game_engine rig, SOMA's joint names). Every bone of the new body is pointed
// the way the same bone pointed in the old body, frame by frame, so the old T-pose against the new A-pose doesn't matter.
//
//   bun --tsconfig-override ~/sites/raea/sdk/raea/tsconfig.json scripts/convert-clips.ts OLD_SKELETON.json OLD_CLIPS.json NEW_SKELETON.json OUT.json
//
// (the capture itself isn't kept here: to start from the BVH again, use raea's tools/retarget.ts on the new skeleton.)
import { readFileSync, writeFileSync } from "node:fs";
import { held, pose, rest, somaName, type Skeleton } from "raea/character";
import { readClips, writeClips, type Clip } from "raea/clip";

type V3 = [number, number, number];
type Q4 = [number, number, number, number];

const [oldSkelPath, oldClipsPath, newSkelPath, out] = process.argv.slice(2);
if (!out) {
  console.error("usage: convert-clips.ts OLD_SKELETON.json OLD_CLIPS.json NEW_SKELETON.json OUT.json");
  process.exit(2);
}
const oldSkel = JSON.parse(readFileSync(oldSkelPath, "utf8")) as Skeleton;
const newSkel = JSON.parse(readFileSync(newSkelPath, "utf8")) as Skeleton;
const oldClips = readClips(JSON.parse(readFileSync(oldClipsPath, "utf8")));

// the old (CMU) joint each new joint follows: CMU's names are not SOMA's, and two collide (CMU's Leg is a shin)
const CMU: Record<string, string> = {
  Hips: "Hips", Spine1: "LowerBack", Spine2: "Spine", Chest: "Spine1", Neck1: "Neck", Head: "Head",
  LeftShoulder: "LeftShoulder", LeftArm: "LeftArm", LeftForeArm: "LeftForeArm", LeftHand: "LeftHand",
  RightShoulder: "RightShoulder", RightArm: "RightArm", RightForeArm: "RightForeArm", RightHand: "RightHand",
  LeftLeg: "LeftUpLeg", LeftShin: "LeftLeg", LeftFoot: "LeftFoot", LeftToeBase: "LeftToeBase",
  RightLeg: "RightUpLeg", RightShin: "RightLeg", RightFoot: "RightFoot", RightToeBase: "RightToeBase",
};
const oldIndex = new Map(oldSkel.joints.map((j, i) => [j.name, i]));
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const rot = (q: Q4, v: V3): V3 => {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
};

// the new body's joints in the order its clips turn them (the body's, not its fingers)
const nj = newSkel.joints.length;
let nCaptured = 0;
while (nCaptured < nj && !/^(thumb|index|middle|ring|pinky)_/.test(newSkel.joints[nCaptured].name)) nCaptured++;
const targets = newSkel.joints.slice(0, nCaptured).map((j) => ({ name: j.name, from: oldIndex.get(CMU[somaName(j.name)] ?? "") }));
const missing = targets.filter((t) => t.from === undefined).map((t) => t.name);
if (missing.length) console.log(`no old joint for: ${missing.join(", ")} (they stay at rest)`);

const pelvisOld = oldSkel.joints[oldIndex.get("Hips")!].head, pelvisNew = newSkel.joints[0].head;
const lift = pelvisNew[1] - pelvisOld[1];

const converted: Clip[] = [];
for (const [name, c] of oldClips) {
  const nOld = c.turns.length / (c.frames * 4);
  const turns = new Float32Array(c.frames * nCaptured * 4);
  const root = new Float32Array(c.frames * 3);
  for (let f = 0; f < c.frames; f++) {
    const p = {
      root: [c.root[f * 3], c.root[f * 3 + 1], c.root[f * 3 + 2]] as V3,
      turns: Array.from({ length: nOld }, (_, i) => Array.from(c.turns.subarray((f * nOld + i) * 4, (f * nOld + i) * 4 + 4)) as Q4),
    };
    const w = pose(oldSkel, p as any);
    const aims: Record<string, V3> = {};
    for (const t of targets) {
      if (t.from === undefined) continue;
      const j = oldSkel.joints[t.from];
      aims[t.name] = rot(w.rot[t.from] as Q4, sub(j.tail as V3, j.head as V3));
    }
    const q = held(newSkel, aims, rest(newSkel));
    for (let i = 0; i < nCaptured; i++) turns.set(q.turns[i] ?? [0, 0, 0, 1], (f * nCaptured + i) * 4);
    root.set([c.root[f * 3], c.root[f * 3 + 1] + lift, c.root[f * 3 + 2]], f * 3);
  }
  converted.push({ ...c, name, turns, root });
  console.log(`${name}: ${c.frames} frames`);
}
writeFileSync(out, JSON.stringify(writeClips(newSkel, converted)));
console.log(`${out}: ${converted.length} clips`);
