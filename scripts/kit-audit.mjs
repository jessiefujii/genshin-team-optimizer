// Kit audit (#482): every numeric sentence in each character's kit text (genshin-db, plus kit-overrides.json slots),
// and whether anything in the repo reads or addresses it. Writes .compare/kit-audit.md (the review list) and
// .compare/kit-audit.json. Read-only: changes no data and no scoring.
//
// "Addressed" is a heuristic: a run of 5 words around the sentence's first number (or 6 with numbers as wildcards, for a
// SPEC regex) appears in that character's own entries (haystackOf). A SPEC regex, a quoted source or a "left out"
// comment all count. So "unaddressed" means nobody has quoted that sentence anywhere: the place to look, not proof of a gap.
// Talent-table values (Skill and Burst multipliers by label) are listed per label, addressed when the label is quoted.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const genshindb = require("genshin-db");
const OVERRIDES = require("../data/kit-overrides.json");
const tags = require("../data/tags.json");

const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/<[^>]+>/g, "")
    .replace(/\\[nr]/g, " ")
    .replace(/[^a-z0-9%.'/# -]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// Numbers as wildcards: a SPEC regex quotes a sentence with its number as a capture group ("a ([\d.]+)% Elemental DMG
// Bonus"), so both sides read "#" where a number or a number group stands.
const wild = (s) => s.replace(/\(\[\\d[^)]*\)[+*?]?|\\d[+*]?|\d[\d,.]*/g, " # ").replace(/[()\[\]\\?+*|^$]/g, " ");

// Each character's own haystack, so generic phrasing in someone else's entry ("for every # points of") doesn't count:
// their entries in every kit.json, kit-overrides.json and particles.json section, their effects.json and tags.json
// entries, and the extract-kit.mjs blocks keyed by them (plus a few lines around any other mention, for comments).
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const KIT = JSON.parse(read("data/kit.json"));
const PARTICLES = JSON.parse(read("data/particles.json"));
const EFFECTS = JSON.parse(read("data/effects.json"));
const EXTRACT_LINES = read("scripts/extract-kit.mjs").split("\n");
const entriesOf = (obj, id, depth = 0) => {
  if (!obj || typeof obj !== "object" || depth > 2) return [];
  return Object.entries(obj).flatMap(([k, v]) => (k === id ? [v] : entriesOf(v, id, depth + 1)));
};
function extractBlocks(id) {
  const keys = [`${id}:`, `"${id}":`, `'${id}':`];
  const out = [];
  EXTRACT_LINES.forEach((line, i) => {
    const t = line.trimStart();
    if (keys.some((k) => t.startsWith(k))) {
      const indent = line.length - t.length;
      let j = i + 1;
      // the block runs until the next line at the same indent that starts a new key, or closes the parent
      while (j < EXTRACT_LINES.length) {
        const l = EXTRACT_LINES[j];
        const lt = l.trimStart();
        if (lt && l.length - lt.length <= indent && !lt.startsWith("//") && !lt.startsWith("]") && !lt.startsWith("}")) break;
        if (lt && l.length - lt.length < indent) break;
        j++;
      }
      out.push(EXTRACT_LINES.slice(Math.max(0, i - 6), j + 1).join(" "));
    } else if (line.includes(id)) out.push(EXTRACT_LINES.slice(Math.max(0, i - 3), i + 4).join(" "));
  });
  return out.join(" ");
}
const haystacks = new Map();
function haystackOf(id) {
  if (!haystacks.has(id)) {
    const raw = [
      JSON.stringify(entriesOf(KIT, id)),
      JSON.stringify(entriesOf(OVERRIDES, id)),
      JSON.stringify(entriesOf(PARTICLES, id)),
      JSON.stringify(EFFECTS.filter((e) => e.id === id)),
      JSON.stringify(tags.find((t) => t.id === id) ?? {}),
      extractBlocks(id),
    ].join(" ");
    haystacks.set(id, { plain: norm(raw), wild: norm(wild(raw)), raw });
  }
  return haystacks.get(id);
}

// The talents and constellations extract-kit reads (talentsOf there), with each slot's kind for grouping.
function sourcesOf(id) {
  const t = genshindb.talents(id) ?? {};
  const c = genshindb.constellations(id) ?? {};
  const out = [];
  for (const [k, kind] of [
    ["combat1", "Normal Attack"],
    ["combat2", "Skill"],
    ["combat3", "Burst"],
    ["passive1", "Passive 1"],
    ["passive2", "Passive 2"],
    ["passive3", "Passive 3"],
  ])
    if (t[k]) out.push({ slot: k, kind, name: t[k].name, text: t[k].description ?? "", table: t[k].attributes?.labels ?? [] });
  for (const s of OVERRIDES.characters?.[id]?.slots ?? [])
    if (s.text?.trim() && s.talent) {
      const i = out.findIndex((o) => o.slot === s.talent);
      const o = { slot: s.talent, kind: out[i]?.kind ?? s.talent, name: s.name || out[i]?.name, text: s.text, table: out[i]?.table ?? [] };
      if (i >= 0) out[i] = o;
      else out.push(o);
    }
  for (const k of ["c1", "c2", "c3", "c4", "c5", "c6"]) if (c[k]) out.push({ slot: k, kind: `C${k[1]}`, name: c[k].name, text: c[k].description ?? "", table: [] });
  return out;
}

const HAS_NUMBER = /\d/;
// Effects with no number in their sentence that still change damage (#481: Candace's "obtain a Hydro Infusion").
const NO_NUMBER_EFFECT = /infusion|infused|converted (?:in)?to .*DMG|cannot be overridden/i;
// Talent-level constellations (C3/C5 "Increases the Level of ... by 3") and pure flavor/utility lines aren't model gaps.
const SKIP = [/increases the level of .* by 3/i, /maximum upgrade level is 15/i];

function sentences(text) {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z·•"(])|·/)
    .map((s) => s.trim())
    .filter((s) => s && (HAS_NUMBER.test(s) || NO_NUMBER_EFFECT.test(s)) && !SKIP.some((re) => re.test(s)));
}

// A run of 5 words around the sentence's first number in the character's own haystack; or, with numbers as wildcards
// (a SPEC regex), any run of 6 with a number and at least 4 other words.
function addressed(id, sentence) {
  const h = haystackOf(id);
  const words = norm(sentence).split(" ");
  const at = Math.max(0, words.findIndex((w) => /\d|infus|convert/.test(w)));
  const len = Math.min(5, words.length);
  const runs = [words.slice(Math.max(0, at - len + 1), at + 1), words.slice(at, at + len), words.slice(Math.max(0, at - 2), at + 3)];
  if (runs.some((r) => r.length >= len && r.some((w) => !/\d/.test(w)) && h.plain.includes(r.join(" ")))) return true;
  const ww = norm(wild(sentence)).split(" ");
  for (let i = 0; i + 6 <= ww.length; i++) {
    const r = ww.slice(i, i + 6);
    if (r.includes("#") && r.filter((w) => w !== "#").length >= 4 && h.wild.includes(r.join(" "))) return true;
  }
  return false;
}

// A talent table label (e.g. "DMG Bonus|{param2:P}") is addressed when the character's haystack quotes it.
const labelName = (l) => l.split("|")[0].trim();
const SKIP_LABELS = /^(cd|energy cost|stamina cost|duration|low\/high plunge dmg|plunge dmg|charged attack stamina cost)$/i;
const labelAddressed = (id, label) => haystackOf(id).raw.includes(`"${label}"`) || haystackOf(id).raw.includes(`'${label}'`) || haystackOf(id).raw.includes(`\\"${label}\\"`);

const rows = [];
const ids = tags.map((t) => t.id).filter((id) => genshindb.talents(id) || OVERRIDES.characters?.[id]);
for (const id of ids) {
  for (const src of sourcesOf(id)) {
    for (const s of sentences(src.text)) rows.push({ id, kind: src.kind, name: src.name, type: "text", text: s, addressed: addressed(id, s) });
    if (src.slot === "combat2" || src.slot === "combat3")
      for (const l of src.table.map(labelName).filter((l) => !SKIP_LABELS.test(l)))
        rows.push({ id, kind: src.kind, name: src.name, type: "table", text: l, addressed: labelAddressed(id, l) });
  }
}

// The review list: Skill, Burst and Passive 1/2, where #481's misses were. Normal Attack text (attack counts, stamina),
// Passive 3 (utility) and constellations (#450, #473) go in the appendix counts only.
const REVIEW = new Set(["Skill", "Burst", "Passive 1", "Passive 2"]);
const UTILITY = /stamina|mini-?map|expedition|crafting|cooking|forging|dispatch|sprint|climb|swim|gliding|reveal|locat/i;
const open = rows.filter((r) => !r.addressed && REVIEW.has(r.kind) && !UTILITY.test(r.text));
const appendix = {};
for (const r of rows.filter((r) => !r.addressed && !REVIEW.has(r.kind))) appendix[r.kind] = (appendix[r.kind] ?? 0) + 1;
const byKind = {};
for (const r of open) byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
const byChar = {};
for (const r of open) (byChar[r.id] ??= []).push(r);

if (!existsSync(new URL("../.compare/", import.meta.url))) mkdirSync(new URL("../.compare/", import.meta.url));
writeFileSync(new URL("../.compare/kit-audit.json", import.meta.url), JSON.stringify({ generated: new Date().toISOString(), rows }, null, 2) + "\n");

const md = [
  "# Kit audit (#482)",
  "",
  `${ids.length} characters, ${rows.length} numeric sentences and table labels. For review: ${open.length} from Skill, Burst and Passives 1-2 not quoted anywhere in the repo (utility lines left out).`,
  `Not in the review (counts only): ${Object.entries(appendix).map(([k, n]) => `${k} ${n}`).join(", ")}. Constellations are #450 and #473.`,
  "Heuristic: unaddressed = no run of its words appears in extract-kit.mjs, kit-overrides.json, effects.json, tags.json, kit.json or particles.json.",
  "",
  "## Unaddressed by kind",
  "",
  "| Kind | Count |",
  "|---|---|",
  ...Object.entries(byKind)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `| ${k} | ${n} |`),
  "",
  "## By character",
  "",
  ...Object.entries(byChar)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .flatMap(([id, rs]) => [
      `### ${id} (${rs.length})`,
      "",
      ...rs.map((r) => `- **${r.kind}** ${r.name}${r.type === "table" ? ` — table label "${r.text}"` : `: ${r.text}`}`),
      "",
    ]),
].join("\n");
writeFileSync(new URL("../.compare/kit-audit.md", import.meta.url), md);
console.log(`${ids.length} characters, ${rows.length} rows, ${open.length} to review. By kind: ${JSON.stringify(byKind)}; ${Object.keys(byChar).length} characters`);
