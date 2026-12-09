// Plays the reader's read-ahead for one chapter with the model's replies supplied as files (for testing the prompt without the app's model):
// node scripts/readahead-step.mjs <dir with sentences.json> "<Title, by Author>" prints the next prompt to answer, or writes book.json when every reply is in.
import { createServer } from "vite";
import fs from "node:fs";
const dir = process.argv[2];
const v = await createServer({ root: process.cwd(), configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } });
const { SYSTEM, buildUser, endState, extractJson, validateChunk } = await v.ssrLoadModule("/src/lib/scene.ts");
const { s: all } = JSON.parse(fs.readFileSync(dir + "/sentences.json", "utf8"));
const CHUNK = 40, chunks = Math.ceil(all.length / CHUNK);
let b = { characters: [], locations: [] }, prevEnd = null; const local = [];
let out = "";
for (let i = 0; i < chunks; i++) {
  const slice = all.slice(i * CHUNK, (i + 1) * CHUNK);
  const user = buildUser(b, prevEnd, slice, "", process.argv[3] ?? "");
  const rf = `${dir}/reply-${i}.json`;
  if (!fs.existsSync(rf)) { fs.writeFileSync(`${dir}/prompt-${i}.txt`, `=== SYSTEM PROMPT ===\n${SYSTEM}\n\n=== USER MESSAGE ===\n${user}\n`); out = `NEXT: answer ${dir}/prompt-${i}.txt and write the reply to ${rf}`; break; }
  try {
    const chunk = validateChunk(extractJson(fs.readFileSync(rf, "utf8")), slice[0].id, slice[slice.length - 1].id, b);
    b = chunk.bible; chunk.scenes.forEach((sc, k) => (sc.id = `s${local.length + k + 1}`)); local.push(...chunk.scenes); prevEnd = endState(chunk.scenes[chunk.scenes.length - 1]);
  } catch (e) { out = `INVALID ${rf}: ${e.message}. Rewrite that file.`; break; }
}
if (!out) { fs.writeFileSync(dir + "/book.json", JSON.stringify({ scenes: local, bible: b })); out = `DONE: ${local.length} scenes, ${local.filter((s) => s.tone).length} with tone`; }
console.log(out);
await v.close();
