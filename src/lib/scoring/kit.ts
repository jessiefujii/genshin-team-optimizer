// Buffer strength from the game's own numbers (#68): data/kit.json values turned into the damage a
// benchmark carry gains, instead of a tier list. The benchmark is a rough level 90 carry with a typical
// build; it only has to rank buffs against each other, not predict real damage.
import kitJson from "../../../data/kit.json";
import type { Element, Reaction } from "../../types/tags";
import { BENCHMARK, benchmarkBaseAtk, critGain, defShredGain, dmgBonusGain, emGain, resShredGain } from "./benchmark";
import { benchmarkCarry } from "./carry-benchmark";
import { canTrigger, INDIRECT_DAMAGE, reactionElements, reactionShare, TRANSFORMATIVE } from "./reactions";
import type { ScoringCharacter } from "./types";

export interface KitBuff {
  kind: string;
  value: number;
  max?: number;
  perHp?: number;
  elements?: string[];
  appliesTo?: string[];
  reactions?: string[];
  physical?: boolean;
  condition?: "fightingSpirit" | "rescueEssentials" | "fanfare";
  maxFanfare?: number; // fanfare: Furina's Fanfare cap
  drainFloor?: number; // fanfare: her Salon Members only drain characters above this share of HP
  points?: { max: number; own: number }; // rescueEssentials: the cap, and Ifa's own Nightsoul points from his Skill
  threshold?: number; // dmgBonusFromExcessAtk: ATK above this counts; a perHp reactionBonus: HP above this (Nilou)
  whileOnField?: boolean; // only while this member is the on-field carry (Kaveh's Painted Dome, #256)
  perEm?: number; // a reactionBonus per this many points of the buffer's EM (Mizuki, #235)
  every?: number; // a flatDmgFromEm on one reaction per this many seconds at most, not each (Mizuki's C1, #362)
  burst?: boolean; // comes from the Burst (or a passive it triggers): up only in the rotations its Energy funds (#207)
  steps?: { count: "members" | "elementTypes"; of?: string[]; values: number[] };
  teamOnly?: string[];
  carryReactions?: string[]; // the carry triggers one of these (Albedo's Burst EM, only where he Bursts: #186)
  notCarryReactions?: string[]; // the carry triggers none of these (Valeriy's Offensive Directive outside Radiance, #458)
  lunar?: string; // lunarAdditiveFromEm/Atk: the direct Lunar reaction hits it adds to (Illuga's Lunar-Crystallize, #186)
  stacks?: number; // used one per hit of the carry's, this many per use (Illuga's Nightingale's Song, #186)
  stacksOnLunar?: boolean; // the stacks are used only by the carry's direct hits of `lunar` (Valeriy in Radiance, #458)
  stacksOnTypes?: string[]; // the stacks are a trigger quota used only by the carry's hits of these attack types (#481: Yun Jin's)
  elementalOnly?: boolean; // only on hits that deal Elemental DMG, not Physical (#481: Candace's Normal Attack bonuses)
  constellation?: number; // only from that constellation of the buffer's on (#106: Faruzan's C6 CRIT DMG)
  ascendantGleam?: boolean; // only at Ascendant Gleam, two Moonsign members (#450: Aino's C6 further +20%)
  nascentOnly?: boolean; // only below Ascendant Gleam (#482: Lauma's Nascent Gleam Bloom CRIT)
  carryElement?: boolean; // a RES shred of the carry's element only (#450: Nicole's C2 Guidance of Theosis)
  ownHits?: boolean; // also on the member's own hits when they carry: their damage model doesn't read it (#450: Zibai's C2)
  weapons?: string[]; // only carries with these weapon types (#358: Chongyun's ATK SPD for Sword, Claymore, Polearm)
  perBurstCost?: boolean; // value per Energy of the carry's Burst cost (#358: Raiden's Eye of Stormy Judgment)
  cd?: number | null;
  unit: string;
  source: string;
  uptime: number | null;
}

interface KitCharacter {
  base: { hp: number; atk: number; def: number } | null;
  // stats to assume without a build, for a buffer built for their buff (Prune); em "built": the EM-built carry
  // benchmark's (Mizuki, #235)
  buildFor?: { atk?: number; em?: number | "built" };
  buffs: KitBuff[];
  missing?: string;
  inLunarBase?: boolean; // their buff is a Base DMG bonus already in team damage (kit.json lunarBase, #358)
}

const KIT = kitJson.characters as Record<string, KitCharacter>;
// A buffer's buffs at their constellation (#106): values from a higher one are left out (none = C0).
const buffsAt = (entry: KitCharacter, m: ScoringCharacter) => entry.buffs.filter((b) => !b.constellation || (m.constellation ?? 0) >= b.constellation);
// Values of one kind are alternatives and the best counts, but a constellation's adds to the base kit's (#451: Bennett's
// C1 ATK on top of his Burst's), so each constellation picks its own.
// An Ascendant Gleam value adds to the same constellation's base one too (#450: Aino's C6 +15%, then +20% more).
const kindKey = (b: KitBuff) => (b.constellation ? `${b.kind}|c${b.constellation}${b.ascendantGleam ? "|gleam" : ""}` : b.kind);

// A character without a build reads as wearing their KQM guide's 4pc set (#279, #206; supports' party sets #338,
// extract-kit benchmarkSets): the first option that fits the team (the reaction it triggers, or one of `members` in
// it). A build's own sets always count.
// One wearer per party set (#348): two of the same party set don't stack, so a member whose pick a teammate already
// wears takes their next option that fits. Builds keep theirs; among benchmark members, those whose option isn't
// `defer` (the guide's "if no one else is holding it") choose first, in id order, so the team's order doesn't matter.
// Personal sets (Golden Troupe) can be worn twice.
type BenchmarkSet = { set: string; defer?: boolean; when?: { reaction?: Reaction; members?: string[] } };
const BENCHMARK_SETS = (kitJson as unknown as { benchmarkSets: Record<string, BenchmarkSet[]> }).benchmarkSets;
const isPartySet = (set: string) => set in PARTY_SETS || set in GEAR_SETS;
// Cached per team array, or per character for a one-member team: callers build a new `[c]` every time (#422).
// `last`: the same reactions array as the call before, usually the team context's, skips building the key.
type BenchmarkEntry = { byActive: Map<string, Map<string, string>>; last?: readonly Reaction[]; lastPicks?: Map<string, string> };
const benchmarkCache = new WeakMap<object, BenchmarkEntry>();
function benchmarkPicks(active: readonly Reaction[], team: readonly ScoringCharacter[]): Map<string, string> {
  const owner = team.length === 1 ? team[0] : team;
  let entry = benchmarkCache.get(owner);
  if (!entry) benchmarkCache.set(owner, (entry = { byActive: new Map() }));
  if (entry.last === active) return entry.lastPicks!;
  const picks = readBenchmarkPicks(active, team, entry.byActive);
  entry.last = active;
  entry.lastPicks = picks;
  return picks;
}
function readBenchmarkPicks(active: readonly Reaction[], team: readonly ScoringCharacter[], byActive: Map<string, Map<string, string>>): Map<string, string> {
  const key = active.join(",");
  const cached = byActive.get(key);
  if (cached) return cached;
  const fits = ({ when: w }: BenchmarkSet) =>
    (!w?.reaction || active.includes(w.reaction)) && (!w?.members || team.some((m) => w.members!.includes(m.id)));
  const taken = new Set(team.flatMap((m) => (m.stats || m.sets ? (m.sets ?? []).filter((s) => s.pieces >= 4).map((s) => s.set) : [])).filter(isPartySet));
  const free = (b: BenchmarkSet) => !isPartySet(b.set) || !taken.has(b.set);
  const picks = new Map<string, string>();
  const wear = (m: ScoringCharacter, b: BenchmarkSet) => {
    picks.set(m.id, b.set);
    if (isPartySet(b.set)) taken.add(b.set);
  };
  const benchmark = team.filter((m) => !m.stats && !m.sets && BENCHMARK_SETS[m.id]).sort((a, b) => (a.id < b.id ? -1 : 1));
  const later: ScoringCharacter[] = [];
  for (const m of benchmark) {
    const first = BENCHMARK_SETS[m.id].find(fits);
    if (first && !first.defer && free(first)) wear(m, first);
    else if (first) later.push(m);
  }
  for (const m of later) {
    const options = BENCHMARK_SETS[m.id].filter(fits);
    wear(m, options.find(free) ?? options[0]); // every option taken: the first, which then adds nothing
  }
  byActive.set(key, picks);
  return picks;
}
export function setsOf(c: ScoringCharacter, active: readonly Reaction[], team: readonly ScoringCharacter[] = [c]): NonNullable<ScoringCharacter["sets"]> {
  if (c.stats || c.sets) return c.sets ?? [];
  if (!BENCHMARK_SETS[c.id]) return [];
  const set = benchmarkPicks(active, team.includes(c) ? team : [c]).get(c.id);
  return set ? [{ set, pieces: 4 }] : [];
}

// Party-wide set effects (#306, extract-kit SETS `party`): Silken Moon's Serenade's EM to all party members, and the
// Gleaming Moon sets' Lunar Reaction DMG, 10% per different Gleaming Moon effect in the party (Night's Intent, Silken's
// Devotion; a second wearer of the same set adds nothing: "Effects from Gleaming Moon cannot stack"). On every member's
// hits: the carry's (damage.ts), the sub-DPS's and the reactions' (score.ts), the buffers' EM-based buffs (bufferStats).
// `when`: moonsign (the party's level: Nascent Gleam with one Moonsign member, Ascendant with two or more; `gleam`),
// onField (the wearer is the on-field carry: Night's "if the equipping character is on the field"), lunar (the team
// triggers a Lunar reaction: Night's "when nearby party members trigger Lunar Reactions"). The Lunar bonus is Reaction
// Bonus (Genshin Impact Wiki, Damage § Reaction DMG Bonus, fetched 2026-10-21, lists both sets).
// wearerReacts (Instructor: the wearer triggers one of the team's reactions, #345). `reactionBonus` with Stellar
// reactions: Heart of the Furnace's party Stellar Glimmer reaction DMG (#345), one wearer per set.
type PartySetEffect = {
  kind: "em" | "gleamingMoon" | "reactionBonus";
  party: true;
  value: number;
  effect?: string;
  reactions?: string[];
  when?: { moonsign?: "nascent" | "ascendant"; onField?: boolean; lunar?: boolean; wearerReacts?: boolean };
};
const PARTY_SET_KINDS = new Set(["em", "gleamingMoon", "reactionBonus"]);
const PARTY_SETS = Object.fromEntries(
  Object.entries((kitJson as unknown as { sets: Record<string, { party?: boolean }[]> }).sets)
    .map(([name, effects]) => [name, effects.filter((e) => e.party && PARTY_SET_KINDS.has((e as PartySetEffect).kind)) as PartySetEffect[]])
    .filter(([, effects]) => effects.length > 0),
) as Record<string, PartySetEffect[]>;
// Whether a set has party-wide effects in damage (#306): score.ts then drops its effects.json flat points.
export const partySetModeled = (set: string) => set in PARTY_SETS;
// The party sets' EM with no reactions or wearer on field: read per buffer per team, so once per team array (#422).
const partyEmCache = new WeakMap<readonly ScoringCharacter[], number>();
function partyEmOf(team: readonly ScoringCharacter[]): number {
  let em = partyEmCache.get(team);
  if (em === undefined) partyEmCache.set(team, (em = partySetBuffs(team).em));
  return em;
}
export function partySetBuffs(
  team: readonly ScoringCharacter[],
  active: readonly Reaction[] = [],
  onField: ScoringCharacter | null = null,
  gleam = team.filter((m) => m.families?.includes("moonsign")).length >= 2,
): { em: number; lunar: number; stellar: number } {
  const moonsign = team.some((m) => m.families?.includes("moonsign"));
  const lunar = active.some((r) => r.startsWith("lunar-"));
  let em = 0;
  let stellar = 0;
  const effects = new Map<string, number>(); // Gleaming Moon effect -> its value
  const seen = new Set<string>(); // one wearer's EM per set: the same effect doesn't stack (estimate for EM)
  for (const m of team) {
    for (const { set, pieces } of setsOf(m, active, team)) {
      if (pieces < 4) continue;
      for (const b of PARTY_SETS[set] ?? []) {
        const w = b.when ?? {};
        if (w.moonsign && (!moonsign || (w.moonsign === "ascendant") !== gleam)) continue;
        if (w.onField && m !== onField) continue;
        if (w.lunar && !lunar) continue;
        if (w.wearerReacts && !m.reactions.some((r) => active.includes(r))) continue;
        if (b.kind === "gleamingMoon") effects.set(b.effect!, b.value);
        else if (b.kind === "reactionBonus") {
          if (!seen.has(set)) stellar += b.value;
          seen.add(set);
        }
        else if (!seen.has(`${set}|${w.moonsign}`)) {
          seen.add(`${set}|${w.moonsign}`);
          em += b.value;
        }
      }
    }
  }
  return { em, lunar: [...effects.values()].reduce((a, v) => a + v, 0), stellar };
}


// Whether the carry's rotation has Normal Attacks (KQM "N", e.g. Hu Tao's "N2C x8", Clorinde's "6[N3E]"; not
// Neuvillette's charged attack, Mavuika's "C8F" or Xiao's plunges): Xingqiu's, Yelan's and Beidou's hits need them.
export const normalAttacks = (c: ScoringCharacter) => c.rotation.actions.some((a) => /(^|[\s[])N(\d|\s|$)/.test(a));

// Mavuika's Fighting Spirit per rotation (#116), from data/kit.json `fightingSpirit` (her Burst text and each Nightsoul
// member's points, sources there): her own Skill's points, plus each teammate's Nightsoul points, plus 1.5 per Normal
// Attack hit (at most one per 0.1s) of the carry, up to the 200 limit.
// The Normal Attack hits are the on-field carry's Normal Attack hits x instances in kit.json `carries`: `type:
// "normal"` hits, plus Raiden's Musou Isshin Normal Attacks (Burst DMG, labelled "1-Hit DMG" etc. in her Burst
// table) (Jessie, #126). Kinich's Loop Shots (Skill DMG) don't count. A carry not in `carries` yet counts 0 (#126: it
// gets its count with a damage model, #137). Teammates who take the field for Normal Attacks in their rotation tags
// (Xilonen's "N x2", Ifa's "N x3", Nilou's "N3") add theirs too (#414): "party members' Normal Attacks" (her Burst
// text, kit.json fightingSpirit), one hit per strike. Every rotation is taken as one of Mavuika's Bursts (no rescaling
// by length).
// A teammate entry can add points when another member has one of `fromTeammates.elements` (Ororon: other members'
// Hydro/Electro hits), up to its `cap` (#126), and when the team can trigger one of `fromReactions.reactions` (Citlali's
// passive 1 after a Melt or Frozen; Jessie, #126).
// Her Burst needs at least 100 (50% of the limit). Below that she can't Burst (KQM's "E only" teams): returns 0, so her
// passive 2 buff and the Burst's own damage drop out, and only her Skill (Flamestrider) damage counts.
interface FightingSpiritKit {
  limit: number;
  burstMin: number;
  perNormalHit: number;
  normalHitEvery: number;
  own: { points: number };
  teammates: Record<
    string,
    { points: number; fromTeammates?: { elements: string[]; points: number }; fromReactions?: { reactions: Reaction[]; points: number }; cap?: number }
  >;
}
const FIGHTING_SPIRIT = (kitJson as unknown as { fightingSpirit: FightingSpiritKit }).fightingSpirit;
export const FIGHTING_SPIRIT_LIMIT = FIGHTING_SPIRIT.limit;

type CarryHits = { rotationSeconds: number; hits: { type: string; label: string; count: number; instances?: number }[] };
const CARRY_HITS = (kitJson as unknown as { carries: Record<string, CarryHits> }).carries;

// Normal Attack hits in one rotation of the carry, at most one per normalHitEvery seconds.
function normalAttackHits(carry: ScoringCharacter): number {
  const kit = CARRY_HITS[carry.id];
  if (!kit) return 0;
  const isNormal = (h: CarryHits["hits"][number]) => h.type === "normal" || (h.type === "burst" && /^\d-Hit DMG$/.test(h.label));
  const hits = kit.hits.filter(isNormal).reduce((a, h) => a + h.count * (h.instances ?? 1), 0);
  return Math.min(hits, kit.rotationSeconds / FIGHTING_SPIRIT.normalHitEvery);
}

// Normal Attack hits in a teammate's rotation tags (#414): "N3" is a 3-hit string, "N x2" two single hits, "2[N3E]"
// twice a 3-hit string. One hit per strike, so a strike with several instances counts once (estimate).
export function rotationNormalHits(m: ScoringCharacter): number {
  let hits = 0;
  for (const action of m.rotation.actions) {
    const times = Number(action.match(/\sx(\d+)$/)?.[1] ?? 1);
    let text = action.replace(/\sx\d+$/, "");
    let inner = 0;
    text = text.replace(/(\d+)\[([^\]]*)\]/g, (_, k: string, body: string) => {
      inner += Number(k) * countN(body);
      return " ";
    });
    hits += times * (inner + countN(text));
  }
  return hits;
}
const countN = (text: string) => [...text.matchAll(/(?:^|[\s[])N(\d*)(?=\d|\s|$|[A-Z\]])/g)].reduce((a, m) => a + (m[1] ? Number(m[1]) : 1), 0);

// The Fighting Spirit Mavuika (s) bursts with in this team, or 0 when the team can't build the minimum.
export function fightingSpirit(s: ScoringCharacter, carry: ScoringCharacter, team: readonly ScoringCharacter[]): number {
  const total = fightingSpiritBuilt(s, carry, team);
  return total >= FIGHTING_SPIRIT.burstMin ? total : 0;
}

// The Fighting Spirit the team builds for Mavuika (s) in one rotation, before the 100 her Burst needs.
export function fightingSpiritBuilt(s: ScoringCharacter, carry: ScoringCharacter, team: readonly ScoringCharacter[]): number {
  const fs = FIGHTING_SPIRIT;
  const elements = new Set(team.map((m) => m.element));
  const teammatePoints = (m: ScoringCharacter) => {
    const t = fs.teammates[m.id];
    if (!t) return 0;
    const fed = t.fromTeammates && team.some((o) => o !== m && t.fromTeammates!.elements.includes(o.element));
    const reacts = t.fromReactions && t.fromReactions.reactions.some((r) => canTrigger(r, elements));
    return Math.min(t.cap ?? Infinity, t.points + (fed ? t.fromTeammates!.points : 0) + (reacts ? t.fromReactions!.points : 0));
  };
  const points = team.filter((m) => m !== s).reduce((a, m) => a + teammatePoints(m), fs.own.points);
  // The carry's from their damage model; the rest of the team's (not Mavuika's own) from their rotation tags (#414).
  const others = team.filter((m) => m !== s && m !== carry).reduce((a, m) => a + rotationNormalHits(m), 0);
  return Math.min(fs.limit, points + fs.perNormalHit * (normalAttackHits(carry) + others));
}
export const FIGHTING_SPIRIT_MIN = FIGHTING_SPIRIT.burstMin;

// Plunging carries say so in their rotation tags (Xiao "plunge x10", Gaming "E plunge x4", KQM "P" as in Varesa's "ECP").
const plunges = (c: ScoringCharacter) => c.rotation.actions.some((a) => /plunge/i.test(a) || /(^|\s)[A-Z]*P(\s|$)/.test(a));

// Base ATK (character + weapon), which ATK % buffs are a percent of (#80): the build's when it has one, else
// the character's level 90 base plus their guide weapon's (#412; or the benchmark carry's, for a carry not in kit.json).
export function baseAtkOf(m: ScoringCharacter): number {
  if (m.stats?.baseAtk) return m.stats.baseAtk;
  const base = KIT[m.id]?.base;
  return base ? benchmarkBaseAtk(m.id, base.atk) : (benchmarkCarry(m)?.baseAtk ?? BENCHMARK.carryBaseAtk);
}

// What +pct ATK % is worth to the carry: a percent of their base ATK, against their total ATK.
export function atkPctGain(carry: ScoringCharacter, pct: number): number {
  const bm = carry.stats ? null : benchmarkCarry(carry); // their guide build (#412)
  const atk = carry.stats?.atk ?? bm?.atk ?? BENCHMARK.carryAtk;
  return ((carry.stats?.baseAtk ?? bm?.baseAtk ?? BENCHMARK.carryBaseAtk) * pct) / atk;
}

// The buffer's own stats: from their build when the player has one, else the benchmark. `partyEm`: party-wide set EM
// (Silken Moon's Serenade, #306), on no one's character screen: Illuga's EM-based buffs grow with it.
// A buffer's own set DEF% (Husk's stacks, #346), of base DEF: on DEF-based buffs (Linnea's EM, Zhongli's shield). Sets
// with a team condition don't give DEF, so the wearer alone picks them.
const SET_DEF_PCT = Object.fromEntries(
  Object.entries((kitJson as unknown as { sets: Record<string, { kind: string; value: number; pieces?: number }[]> }).sets).map(([id, effects]) => [
    id,
    effects.filter((e) => e.kind === "defPct" && !e.pieces).reduce((a, e) => a + e.value, 0),
  ]),
);
const setDefPct = (s: ScoringCharacter) => setsOf(s, []).reduce((a, { set, pieces }) => a + (pieces >= 4 ? (SET_DEF_PCT[set] ?? 0) : 0), 0);
function bufferStats(s: ScoringCharacter, base: KitCharacter["base"], buildFor: KitCharacter["buildFor"], partyEm = 0) {
  const b = BENCHMARK.buffer;
  return {
    baseAtk: s.stats?.baseAtk ?? (base ? benchmarkBaseAtk(s.id, base.atk) : b.weaponBaseAtk), // guide weapon's base ATK (#412)
    atk: s.stats?.atk ?? buildFor?.atk ?? b.atk,
    hp: s.stats?.hp ?? b.hp,
    def: (s.stats?.def ?? b.def) + setDefPct(s) * (base?.def ?? 0),
    em: (s.stats?.elementalMastery ?? (buildFor?.em === "built" ? BENCHMARK.carry.emBuilt : buildFor?.em) ?? b.em) + partyEm,
  };
}

// The fraction of extra damage one buff value gives the benchmark carry, or 0 when it can't help this carry.
// What the team looks like, for values that depend on it (Escoffier, Lynette, Chevreuse, Mavuika).
interface TeamShape {
  elements: string[]; // one per member
  fightingSpirit: number;
  nightsoulOthers: number; // Nightsoul members other than the buffer
  moonsign: number; // Moonsign members: two make Ascendant Gleam, which adds carry hits (stackShare, #186)
  partyEm: number; // party-wide set EM (partySetBuffs, #306)
  healersOthers: number; // healers other than the buffer
}

// Ifa's Rescue Essentials: one point per Nightsoul point the party holds, up to the max. His Skill gives him
// `own` points that drain while he hovers, so half count; other Nightsoul members are assumed to hold about
// 40 each (their pools vary by kit).
const rescueEssentials = (p: { max: number; own: number }, team: TeamShape) => Math.min(p.max, p.own / 2 + 40 * team.nightsoulOthers);

// A reactionBonus's value: flat, or per `perHp` of the member's Max HP above `threshold` (Baizhu; Nilou above 30,000),
// capped at `max`. Ifa's Rescue Essentials scaling is applied by the caller.
function reactionBonusValue(buff: KitBuff, stats: ReturnType<typeof bufferStats>): number {
  const v = buff.perHp
    ? (buff.value * Math.max(0, stats.hp - (buff.threshold ?? 0))) / buff.perHp
    : buff.perEm
      ? (buff.value * stats.em) / buff.perEm
      : buff.value;
  return buff.max === undefined ? v : Math.min(v, buff.max);
}

// A value per `perHp` of the buffer's Max HP, capped at `max`, or the flat value (#482: Chevreuse's passive 2 ATK %).
const perHpValue = (buff: KitBuff, stats: ReturnType<typeof bufferStats>) =>
  buff.perHp ? Math.min((buff.value * stats.hp) / buff.perHp, buff.max ?? Infinity) : buff.value;

// Furina's Fanfare (#90): 1 point per 1% of Max HP any party member gains or loses during her Burst, cleared when
// it ends. Her Salon Members drain HP only down to drainFloor, so without another healer each member gives at most
// (1 - floor) x 100 points; with one, healing adds the rest, up to the max. It builds up during the Burst: assumed
// to reach that ceiling halfway through (genshin-db has no Salon attack intervals), so it averages 3/4 of it.
const FANFARE_RAMP = 0.5;
function fanfareShare(buff: KitBuff, team: TeamShape): number {
  const fromDrain = ((1 - buff.drainFloor!) * 100 * team.elements.length) / buff.maxFanfare!;
  const ceiling = team.healersOthers > 0 ? 1 : Math.min(1, fromDrain);
  return ceiling * (1 - FANFARE_RAMP / 2);
}

// A stepped value at this team's count (Escoffier: 1-4 Hydro/Cryo members; Lynette: 1-4 element types).
function stepValue(buff: KitBuff, team: TeamShape): number {
  const steps = buff.steps!;
  const n = steps.count === "elementTypes" ? new Set(team.elements).size : team.elements.filter((e) => steps.of!.includes(e)).length;
  return n === 0 ? 0 : steps.values[Math.min(n, steps.values.length) - 1];
}

// A modeled carry's hits per rotation (kit.json carries, default combo): the hits of their own element that land in this
// team (a `when` met: the reaction active, Ascendant Gleam at two Moonsign members), and of those the direct Lunar hits.
// Zibai's Passive 1 bonus is part of a Stride hit, not a hit of its own. Other `when` conditions are taken as met.
type CarryKitHit = { count: number; type?: string; instances?: number; element?: string; lunar?: string; additive?: boolean; when?: { reaction?: string; ascendantGleam?: boolean } };
const CARRY_KITS = (kitJson as unknown as { carries: Record<string, { rotationSeconds: number; hits: CarryKitHit[] }> }).carries;
function carryHitCounts(carry: ScoringCharacter, carryReactions: readonly Reaction[], team: TeamShape) {
  const kit = CARRY_KITS[carry.id];
  if (!kit) return null;
  const lands = (h: CarryKitHit) =>
    !h.additive && (h.element ?? carry.element) === carry.element &&
    (!h.when || ((!h.when.reaction || carryReactions.includes(h.when.reaction as Reaction)) && (!h.when.ascendantGleam || team.moonsign >= 2)));
  let all = 0;
  const lunar = new Map<string, number>();
  for (const h of kit.hits.filter(lands)) {
    all += h.count * (h.instances ?? 1);
    if (h.lunar) lunar.set(h.lunar, (lunar.get(h.lunar) ?? 0) + h.count * (h.instances ?? 1));
  }
  // Hits by attack type, any element (a Normal Attack trigger quota counts Physical hits too, #481).
  const types = new Map<string, number>();
  const met = (h: CarryKitHit) =>
    !h.additive && (!h.when || ((!h.when.reaction || carryReactions.includes(h.when.reaction as Reaction)) && (!h.when.ascendantGleam || team.moonsign >= 2)));
  for (const h of kit.hits.filter(met)) if (h.type) types.set(h.type, (types.get(h.type) ?? 0) + h.count * (h.instances ?? 1));
  return { all, lunar, types, rotationSeconds: kit.rotationSeconds };
}

// A buff with stacks (Illuga's Nightingale's Song, #186: "Illuga gains 21 stacks", one "consumed" per Geo hit of the
// active character; Genshin Impact Wiki, Shadowless Reflection, fetched 2026-10-20) reaches only that many of the
// carry's hits: the share of their hits per rotation the stacks cover, one use per CD. Which hits get them isn't
// modeled: an even share (estimate). A carry without a damage model: 1.
function stackShare(buff: KitBuff, carry: ScoringCharacter, carryReactions: readonly Reaction[], team: TeamShape): number {
  if (!buff.stacks) return 1;
  const hits = carryHitCounts(carry, carryReactions, team);
  if (!hits || hits.all === 0) return 1;
  const uses = buff.cd ? hits.rotationSeconds / Math.max(buff.cd, hits.rotationSeconds) : 1;
  // A trigger quota (#481: Yun Jin's 30 Normal Attack hits per Burst): the buff reaches at most that many of the
  // carry's hits of those types per use. Its uptime weight already counts the duration, so the share returned is the
  // quota's limit beyond it: weight x share = min(uptime, quota / hits).
  // Bursts per rotation here are rotation / CD, not capped at one: the quota refills with each.
  if (buff.stacksOnTypes) {
    const typed = buff.stacksOnTypes.reduce((a, t) => a + (hits.types.get(t) ?? 0), 0);
    if (typed === 0) return 1;
    const bursts = buff.cd ? hits.rotationSeconds / buff.cd : 1;
    return Math.min(1, (buff.stacks * bursts) / typed / (buff.uptime ?? 1));
  }
  // Stacks only direct Lunar hits use (Valeriy's Offensive Directive in Radiance, #458) are shared among those hits.
  const using = buff.stacksOnLunar ? (hits.lunar.get(buff.lunar!) ?? 0) : hits.all;
  if (using === 0) return 1;
  return Math.min(1, (buff.stacks * uses) / using);
}

// The buff as it applies to this carry and team (a stepped value read at the team's count), or null when it can't
// help them: wrong element, team makeup, attack type or reaction, or Physical.
function applicable(buff: KitBuff, carry: ScoringCharacter, carryReactions: readonly Reaction[], team: TeamShape): KitBuff | null {
  if (buff.elements && !buff.elements.includes(carry.element)) return null;
  if (buff.weapons && !buff.weapons.includes(carry.weapon)) return null;
  if (buff.perBurstCost) buff = { ...buff, value: buff.value * (carry.burstCost ?? 0), perBurstCost: undefined };
  if (buff.teamOnly && !team.elements.every((e) => buff.teamOnly!.includes(e))) return null;
  if (buff.carryReactions && !buff.carryReactions.some((r) => carryReactions.includes(r as Reaction))) return null;
  if (buff.notCarryReactions?.some((r) => carryReactions.includes(r as Reaction))) return null;
  if (buff.ascendantGleam && team.moonsign < 2) return null;
  if (buff.steps) buff = { ...buff, value: stepValue(buff, team) };
  // An attack-type buff reaches a modeled carry whose hits include that type, whatever their key talent (#382: Yun Jin's
  // Normal Attack DMG on Clorinde, whose key talent is her Skill but whose hits in it are Normal Attacks).
  const hitsOfType = (t: string) => CARRY_KITS[carry.id]?.hits.some((h) => h.type === t) ?? false;
  if (buff.appliesTo && !buff.appliesTo.some((t) => (t === "plunge" ? plunges(carry) : carry.keyTalent === t || hitsOfType(t)))) return null;
  if (buff.reactions && !buff.reactions.some((r) => carryReactions.includes(r as Reaction))) return null;
  if (buff.physical) return null; // Physical hits are in damage (#222); Physical buffs from weapons and sets wait for #206
  if (buff.whileOnField && !buff.reactions) return null; // the buffer is on field: her teammates' hits, never a carry's
  return buff;
}

function gain(raw: KitBuff, stats: ReturnType<typeof bufferStats>, carry: ScoringCharacter, carryReactions: readonly Reaction[], team: TeamShape): number {
  const buff = applicable(raw, carry, carryReactions, team);
  if (!buff) return 0;
  const fs = team.fightingSpirit;
  const B = BENCHMARK;
  const cap = (n: number) => (buff.max === undefined ? n : Math.min(n, buff.max));
  const dmg = dmgBonusGain;
  const flat = (n: number) => cap(n) / B.hitDamage;
  const em = emGain;
  switch (buff.kind) {
    case "atkFromBase":
      return (stats.baseAtk * buff.value) / B.carryAtk;
    case "atkFromAtk":
      return cap(stats.atk * buff.value) / B.carryAtk;
    case "atkPct":
      return atkPctGain(carry, perHpValue(buff, stats));
    case "atkFlat":
      return buff.value / B.carryAtk;
    case "defPct":
      return 0; // as defFlat: the benchmark carry doesn't scale on DEF; a modeled DEF carry reads it in damage (#482)
    case "dmgBonus":
      if (buff.condition === "fanfare") return dmg(buff.value * fanfareShare(buff, team));
      return dmg(buff.condition === "fightingSpirit" ? (buff.value * fs) / FIGHTING_SPIRIT_LIMIT : buff.value);
    case "dmgBonusPerEm":
      return dmg(buff.value * stats.em);
    case "dmgBonusPerHp":
      return dmg(buff.value * stats.hp);
    case "reactionBonus":
      if (buff.condition === "rescueEssentials") return dmg(buff.value * rescueEssentials(buff.points!, team));
      return dmg(reactionBonusValue(buff, stats));
    case "dmgBonusFromExcessAtk":
      return dmg(cap(buff.value * Math.max(0, stats.atk - buff.threshold!)));
    case "resShred":
      return resShredGain(buff.value);
    case "defShred":
      return defShredGain(buff.value);
    case "critRate":
      return critGain(buff.value);
    case "critDmg":
      return critGain(0, buff.value);
    case "atkSpd":
      return buff.value * 0.5; // more hits, but only the attacks the speed applies to
    case "em":
      return em(buff.value);
    case "emFromAtk":
      return em(stats.atk * buff.value);
    case "emFromDef":
      return em(stats.def * buff.value);
    case "emFromEm":
      return em(stats.em * buff.value);
    case "emFromTopEm":
      return em(Math.min(stats.em * buff.value, 250)); // Nahida's passive caps at 250 EM
    case "flatDmgFromAtk":
      return flat(stats.atk * buff.value);
    case "flatDmgFromBaseAtk": // Faruzan's Hurricane Guard (#482)
      return flat(stats.baseAtk * buff.value);
    case "flatDmgFromDef":
      return flat(stats.def * buff.value);
    case "flatDmgFromEm":
      return flat(stats.em * buff.value);
    case "flatDmgFromHp":
      return flat(stats.hp * buff.value);
    case "lunarAdditiveFromEm": {
      // Only on a carry's direct Lunar hits of that reaction (Zibai's), as a share of their hits.
      const hits = carryHitCounts(carry, carryReactions, team);
      const share = hits && hits.all ? (hits.lunar.get(buff.lunar!) ?? 0) / hits.all : 0;
      return flat(stats.em * buff.value) * share;
    }
    case "lunarAdditiveFromAtk": {
      // As lunarAdditiveFromEm, of the buffer's ATK (Valeriy's Offensive Directive in Radiance, #458).
      const hits = carryHitCounts(carry, carryReactions, team);
      const share = hits && hits.all ? (hits.lunar.get(buff.lunar!) ?? 0) / hits.all : 0;
      return flat(stats.atk * buff.value) * share;
    }
    case "flatDmg":
      return flat(Math.max(0, (stats.hp - 30000) / 1000) * buff.value); // Sigewinne: per 1,000 HP above 30,000
    case "defFlat":
      return 0; // the benchmark carry doesn't scale on DEF; a modeled DEF carry reads it in damage (#470)
    default:
      throw new Error(`Unknown kit buff kind ${buff.kind}`);
  }
}

export interface KitBuffValue {
  gain: number; // extra damage for the benchmark carry, weighted by uptime (0.2 = +20%)
}

// What a buffer's kit is worth to this carry, or null when kit.json has no value for them (Ifa, Prune).
// Different kinds stack multiplicatively; values of the same kind are alternatives (Lauma's Bloom or
// Lunar-Bloom bonus), so the best one counts.
// The search asks for the same buffer and carry many times, so values are cached per object pair and the
// carry's reactions (objects, not ids: a test or a build can give the same id other stats).
// Capped (#507): `burst`, party EM and the reaction shares change from team to team, so the search adds entries for
// nearly every team it scores; past the cap the cache starts over.
const CACHE_CAP = 50_000;
let cache = new WeakMap<ScoringCharacter, WeakMap<ScoringCharacter, Map<string, KitBuffValue | null>>>();
let cached = 0;

// `outsideDamage`: only the buffs a modeled carry's damage doesn't already read through teamBuffStats (#202): EM,
// Reaction Bonus, RES and DEF shred, attack speed, and buffs for some reactions only.
// `burst`: the share of rotations the buffer's Burst is funded in this team (#207, energy.ts); their `burst` buffs
// count that share of the time, like the Burst's own damage.
export function kitBuffValue(
  s: ScoringCharacter,
  carry: ScoringCharacter,
  carryReactions: readonly Reaction[],
  team: readonly ScoringCharacter[],
  // true: leave out what is already in damage (the carry's modeled damage, and reaction damage); "reactions": only the
  // bonuses to reactions that deal their own damage, which transformativeLines adds there for any carry (#256).
  outsideDamage: boolean | "reactions" = false,
  burst = 1,
  // A modeled carry's measured reaction shares (damage.ts CarryDamage.shares, #94), for buffs to some reactions only.
  shares?: Partial<Record<string, number>>,
): KitBuffValue | null {
  if (cached >= CACHE_CAP) {
    cache = new WeakMap();
    cached = 0;
  }
  let byCarry = cache.get(s);
  if (!byCarry) cache.set(s, (byCarry = new WeakMap()));
  let byReactions = byCarry.get(carry);
  if (!byReactions) byCarry.set(carry, (byReactions = new Map()));
  const shape: TeamShape = {
    elements: team.map((m) => m.element),
    fightingSpirit: fightingSpirit(s, carry, team),
    nightsoulOthers: team.filter((m) => m !== s && m.families?.includes("nightsoul")).length,
    healersOthers: team.filter((m) => m !== s && m.roles.includes("healer")).length,
    moonsign: team.filter((m) => m.families?.includes("moonsign")).length,
    partyEm: partyEmOf(team),
  };
  const shareKey = shares ? Object.entries(shares).map(([r, v]) => `${r}:${v!.toFixed(4)}`).join(",") : "";
  // Joined, not a template string: a template keeps the key as a tree of pieces (#507).
  const key = [outsideDamage, burst, carryReactions.join(","), shape.fightingSpirit, shape.nightsoulOthers, shape.healersOthers, shape.moonsign, shape.partyEm, [...shape.elements].sort().join(","), shareKey].join("|");
  if (byReactions.has(key)) return byReactions.get(key)!;
  const value = computeKitBuffValue(s, carry, carryReactions, shape, outsideDamage, burst, shares);
  byReactions.set(key, value);
  cached++;
  return value;
}

function computeKitBuffValue(
  s: ScoringCharacter,
  carry: ScoringCharacter,
  carryReactions: readonly Reaction[],
  team: TeamShape,
  outsideDamage: boolean | "reactions",
  burst: number,
  shares?: Partial<Record<string, number>>,
): KitBuffValue | null {
  const entry = KIT[s.id];
  if (!entry || entry.missing || buffsAt(entry, s).length === 0) return null;
  const stats = bufferStats(s, entry.base, entry.buildFor, team.partyEm);
  const best = new Map<string, number>();
  for (const b of buffsAt(entry, s)) {
    if (outsideDamage === true && !b.reactions && IN_CARRY_DAMAGE.has(b.kind)) continue;
    if (offFieldOnly(s, b)) continue; // not the carry's (Sigewinne's Convalescence, #204)
    if (outsideDamage && b.reactions?.every((r) => TRANSFORMATIVE[r as Reaction])) continue;
    // The rest of the reaction-only buffs (Lunar, Stellar, Spread and Aggravate bonuses; Lauma's flat Lunar-Bloom DMG)
    // are in the hits that deal those reactions (#420: damage.ts and the sub-DPS hits read reactionBonusesFor).
    if (outsideDamage === true && b.reactions) continue;
    // A buff for some reactions only reaches the share of the carry's damage that is those reactions (#87). Outside
    // damage, a modeled carry's share of a reaction they deal no hits of leaves out the ones with indirect damage: the
    // bonus is in those lines (#426).
    const counted = outsideDamage && shares ? b.reactions?.filter((r) => !(INDIRECT_DAMAGE.has(r as Reaction) && shares[r] === undefined)) : b.reactions;
    // EM reaches only the reactions it scales inside a modeled carry's damage (#506: Sucrose's EM was read as raising
    // all of Neuvillette's damage, +21%, where his damage rose under 1%): their measured share, as for a reaction bonus.
    // Without measured shares (no damage model) the benchmark carry's reading stands.
    const emOnly = !counted && shares && EM_KINDS.has(b.kind) ? EM_SCALED : undefined;
    const share = counted ? reactionShare(carry, counted, carryReactions, shares) : emOnly ? reactionShare(carry, emOnly, carryReactions, shares) : 1;
    const g = gain(b, stats, carry, carryReactions, team) * (b.uptime ?? 1) * share * (b.burst ? burst : 1) * stackShare(b, carry, carryReactions, team);
    best.set(kindKey(b), Math.max(best.get(kindKey(b)) ?? 0, g));
  }
  let total = 1;
  for (const g of best.values()) total *= 1 + g;
  return { gain: total - 1 };
}

// Buffs that raise EM, and the reactions inside carry damage that EM scales (damage.ts: amplifying, Catalyze, Lunar and
// Stellar hits); transformative reactions deal their own damage beside the carry's (#506).
const EM_KINDS = new Set(["em", "emFromAtk", "emFromDef", "emFromEm", "emFromTopEm"]);
const EM_SCALED = ["vaporize", "melt", "aggravate", "spread", "lunar-charged", "lunar-bloom", "lunar-crystallize", "stellar-conduct", "stellar-swirl"];

// The team's kit buffs as stats added to the carry's own (#157), so carry damage can be read with them: flat
// reaction damage (Aggravate, Spread, Clorinde's passive) is then weighed against buffed hits, not bare ones.
// Same buffs, conditions, uptimes and reaction shares as kitBuffValue, and the same best-per-kind choice per buffer.
// RES and DEF shred are in it too (#204): they scale the hits they reach; Normal ATK SPD too, as more Normal Attack hits
// in the same rotation (#411). EM too (#186), for the reactions the hits trigger. Kit Reaction Bonuses aren't stats here:
// damage.ts reads them per reaction with reactionBonusesFor (#420); the family ones are in `reactionBonus`.
export interface TeamBuffStats {
  atk: number; // flat ATK
  atkPct: number; // of the carry's base ATK
  dmgBonus: number;
  critRate: number;
  critDmg: number; // #106: Faruzan's C6
  flat: number; // flat DMG per hit instance (Additive Base DMG Bonus: Shenhe)
  // Flat DMG and DMG Bonus for some attack types only (appliesTo: Yun Jin's and Candace's Normal Attacks, Xianyun's
  // plunges, Sigewinne's Skill, #299), by hit type: damage.ts adds them to those hits alone, not to `flat`/`dmgBonus`.
  byHit?: Partial<Record<string, { flat: number; dmgBonus: number }>>;
  // Reaction Additive Base DMG Bonus on the carry's direct Lunar hits, by reaction (Illuga's Lunar-Crystallize, #186):
  // per hit, added after the Lunar multipliers (damage.ts). Summed by teamBuffStats beside the numbers.
  lunarAdditive?: Partial<Record<Reaction, number>>;
  // Family Reaction Bonus by reaction (#420: Mona's Secret Rite Vaporize, Qiqi's and Alyosha's Stellar), on the hits that
  // deal that reaction. Summed beside the numbers, like lunarAdditive.
  reactionBonus?: Partial<Record<string, number>>;
  // Family CRIT by reaction (#421: Lauma's Ascendant Gleam Lunar-Bloom CRIT Rate and CRIT DMG), on the hits of that reaction.
  reactionCrit?: Partial<Record<string, { rate: number; dmg: number }>>;
  resShred: number; // enemy RES decrease on the hits it reaches (#204)
  defShred: number; // enemy DEF decrease (#204)
  em: number; // flat EM (#186: kit EM buffs and Sprawling Greenery), for the reactions the hits trigger
  hpPct: number; // of the member's base HP (#186: Soothing Water)
  def: number; // flat DEF (#470: Gorou's Standing Firm), for hits that scale on DEF
  defPct: number; // of the carry's base DEF (#482: Gorou's passive 1), for hits that scale on DEF
  normalSpd: number; // Normal ATK SPD (#411: Mika, Chongyun, Dahlia): damage.ts lands this share more Normal Attack hits
  // Teammates' Moonsign Benediction Base DMG bonus to the carry's direct Lunar hits, by reaction (#88; score.ts
  // teammatesLunarBase). Set by the scorer beside these sums, so teamBuffStats leaves it out.
  lunarBase?: Partial<Record<Reaction, number>>;
  // Each member's funded Burst share (#207), for buffs from their Burst; set by the scorer, like lunarBase.
  burstShares?: BurstShares;
}
// The share of rotations each member's Burst is funded in this team (#207, energy.ts energyNeeds); 1 when missing.
export type BurstShares = ReadonlyMap<ScoringCharacter, number>;

type NumericBuff = Exclude<keyof TeamBuffStats, "lunarBase" | "burstShares" | "lunarAdditive" | "byHit" | "reactionBonus" | "reactionCrit">;
export const NO_TEAM_BUFFS: TeamBuffStats = { atk: 0, atkPct: 0, dmgBonus: 0, critRate: 0, critDmg: 0, flat: 0, resShred: 0, defShred: 0, em: 0, hpPct: 0, def: 0, defPct: 0, normalSpd: 0 };

// The buff kinds addBuffStats turns into carry stats: inside a modeled carry's damage, so not scored again (#202).
const IN_CARRY_DAMAGE = new Set([
  "atkFromBase", "atkFromAtk", "atkPct", "atkFlat", "dmgBonus", "dmgBonusPerEm", "dmgBonusPerHp", "dmgBonusFromExcessAtk", "critRate", "critDmg",
  "flatDmgFromAtk", "flatDmgFromBaseAtk", "flatDmgFromDef", "flatDmgFromEm", "flatDmgFromHp", "flatDmg", "resShred", "defShred", "lunarAdditiveFromEm", "lunarAdditiveFromAtk",
  "em", "emFromAtk", "emFromDef", "emFromEm", "emFromTopEm", // #186: EM feeds the reactions inside damage now
  "atkSpd", // #411: more Normal Attack hits in the carry's rotation
  "defFlat", // #470: Gorou's Standing Firm, on DEF-scaling hits
  "defPct", // #482: Gorou's passive 1, on DEF-scaling hits
]);

function addBuffStats(buff: KitBuff, stats: ReturnType<typeof bufferStats>, team: TeamShape, weight: number, into: TeamBuffStats) {
  if (buff.appliesTo) {
    const part = { ...NO_TEAM_BUFFS };
    addBuffStats({ ...buff, appliesTo: undefined }, stats, team, weight, part);
    into.atk += part.atk; // the other kinds aren't limited by attack type
    into.atkPct += part.atkPct;
    into.critRate += part.critRate;
    into.critDmg += part.critDmg;
    into.resShred += part.resShred;
    into.defShred += part.defShred;
    into.normalSpd += part.normalSpd; // ATK SPD for Normal Attacks (Mika's, Dahlia's): damage.ts puts it on those alone
    // Elemental DMG only (#481): kept apart as "<type>:elemental", which damage.ts adds to that type's non-Physical hits.
    for (const t of buff.appliesTo) addByHit(into, buff.elementalOnly ? `${t}:elemental` : t, part.flat, part.dmgBonus);
    return;
  }
  const cap = (n: number) => (buff.max === undefined ? n : Math.min(n, buff.max));
  const v = buff.value;
  switch (buff.kind) {
    case "atkFromBase":
      into.atk += stats.baseAtk * v * weight;
      break;
    case "atkFromAtk":
      into.atk += cap(stats.atk * v) * weight;
      break;
    case "atkPct":
      into.atkPct += perHpValue(buff, stats) * weight;
      break;
    case "defPct": // Gorou's passive 1 (#482): of the carry's base DEF, for the hits that scale on DEF (damage.ts)
      into.defPct += v * weight;
      break;
    case "atkFlat":
      into.atk += v * weight;
      break;
    case "dmgBonus": {
      const fs = team.fightingSpirit / FIGHTING_SPIRIT_LIMIT;
      const share = buff.condition === "fanfare" ? fanfareShare(buff, team) : buff.condition === "fightingSpirit" ? fs : 1;
      into.dmgBonus += v * share * weight;
      break;
    }
    case "dmgBonusPerEm":
      into.dmgBonus += v * stats.em * weight;
      break;
    case "dmgBonusPerHp": // Candace's Celestial Dome of Sand (#481)
      into.dmgBonus += v * stats.hp * weight;
      break;
    case "dmgBonusFromExcessAtk":
      into.dmgBonus += cap(v * Math.max(0, stats.atk - buff.threshold!)) * weight;
      break;
    case "critRate":
      into.critRate += v * weight;
      break;
    case "critDmg":
      into.critDmg += v * weight;
      break;
    // RES and DEF shred (#204): on the enemy, so on every hit of the element they cover (`applicable`); uptime-weighted.
    case "resShred":
      into.resShred += v * weight;
      break;
    case "defShred":
      into.defShred += v * weight;
      break;
    case "flatDmgFromAtk":
      into.flat += cap(stats.atk * v) * weight;
      break;
    case "flatDmgFromBaseAtk": // Faruzan's Hurricane Guard (#482), on the hits its quota reaches (`weight` has stackShare)
      into.flat += cap(stats.baseAtk * v) * weight;
      break;
    case "flatDmgFromDef":
      into.flat += cap(stats.def * v) * weight;
      break;
    case "flatDmgFromEm":
      into.flat += cap(stats.em * v) * weight;
      break;
    case "defFlat": // Gorou's Standing Firm (#470): the carry's DEF, for the hits that scale on it (damage.ts)
      into.def += v * weight;
      break;
    case "flatDmgFromHp": // Layla's C4 Dawn Star (#450), on the hits its stacks reach (`weight` has stackShare)
      into.flat += cap(stats.hp * v) * weight;
      break;
    case "lunarAdditiveFromEm": {
      const r = buff.lunar as Reaction;
      into.lunarAdditive = { ...into.lunarAdditive, [r]: (into.lunarAdditive?.[r] ?? 0) + cap(stats.em * v) * weight };
      break;
    }
    case "lunarAdditiveFromAtk": {
      const r = buff.lunar as Reaction;
      into.lunarAdditive = { ...into.lunarAdditive, [r]: (into.lunarAdditive?.[r] ?? 0) + cap(stats.atk * v) * weight };
      break;
    }
    case "flatDmg":
      into.flat += cap(Math.max(0, (stats.hp - 30000) / 1000) * v) * weight;
      break;
    // EM (#186), as `gain` reads it: of the buffer's own stats; Nahida's of the party's highest EM (her own), capped.
    case "em":
      into.em += v * weight;
      break;
    case "emFromAtk":
      into.em += stats.atk * v * weight;
      break;
    case "emFromDef":
      into.em += stats.def * v * weight;
      break;
    case "emFromEm":
      into.em += stats.em * v * weight;
      break;
    case "emFromTopEm":
      into.em += Math.min(stats.em * v, 250) * weight;
      break;
    case "atkSpd":
      into.normalSpd += v * weight;
      break;
  }
}

// Constellation team buffs with a fixed value (#410, extract-kit CONSTELLATION_BUFFS), on every hit they reach.
type ConstellationBuff = {
  id: string;
  constellation: number;
  kind: "atkPct" | "dmgBonus" | "resShred" | "em" | "critRate" | "critDmg" | "hpPct" | "byHit";
  value: number;
  uptime: number;
  scope: "team" | "active" | "others";
  elements?: Element[];
  types?: string[];
  weapons?: string[];
};
const CONSTELLATION_BUFFS = (kitJson as unknown as { constellationBuffs: ConstellationBuff[] }).constellationBuffs;
// Also a kit buff from that constellation (#106, #451: Faruzan C6, Bennett C1, Sucrose C6).
export const constellationInDamage = (id: string, constellation: number) =>
  CONSTELLATION_BUFFS.some((b) => b.id === id && b.constellation === constellation) || !!KIT[id]?.buffs.some((b) => b.constellation === constellation);
function constellationStats(m: ScoringCharacter, carry: ScoringCharacter, team: readonly ScoringCharacter[], into: TeamBuffStats) {
  for (const s of team) {
    for (const b of CONSTELLATION_BUFFS) {
      if (b.id !== s.id || (s.constellation ?? 0) < b.constellation) continue;
      if ((b.scope === "active" && m !== carry) || (b.scope === "others" && m === s)) continue;
      if ((b.elements && !b.elements.includes(m.element)) || (b.weapons && !b.weapons.includes(m.weapon))) continue;
      const value = b.value * b.uptime;
      if (b.kind === "byHit") for (const t of b.types ?? []) addByHit(into, t, 0, value);
      else into[b.kind] += value;
    }
  }
}

function addByHit(into: TeamBuffStats, type: string, flat: number, dmgBonus: number) {
  const h = into.byHit?.[type];
  into.byHit = { ...into.byHit, [type]: { flat: (h?.flat ?? 0) + flat, dmgBonus: (h?.dmgBonus ?? 0) + dmgBonus } };
}

// Whether this member has a kit buff from their Burst, which scales with the share of rotations Energy funds (#207).
export const hasBurstBuff = (m: ScoringCharacter) => {
  const entry = KIT[m.id];
  return !!entry && !entry.missing && buffsAt(entry, m).some((b) => b.burst);
};

// One buffer's part, cached like kitBuffValue (per buffer and carry object, then team shape), not per team: the search
// reads thousands of teams per carry.
// Capped like kitBuffValue (#507).
let statsCache = new WeakMap<ScoringCharacter, WeakMap<ScoringCharacter, Map<string, TeamBuffStats>>>();
let statsCached = 0;
// What a buffer's conditions read from the team: its elements, Mavuika's Fighting Spirit, Ifa's and Furina's partners.
function shapeOf(s: ScoringCharacter, carry: ScoringCharacter, team: readonly ScoringCharacter[]): TeamShape {
  return {
    elements: team.map((m) => m.element),
    fightingSpirit: fightingSpirit(s, carry, team),
    nightsoulOthers: team.filter((m) => m !== s && m.families?.includes("nightsoul")).length,
    healersOthers: team.filter((m) => m !== s && m.roles.includes("healer")).length,
    moonsign: team.filter((m) => m.families?.includes("moonsign")).length,
    partyEm: partyEmOf(team),
  };
}

// `own`: the carry's own buffs that their damage model doesn't read (`ownHits`, #450: Flins's C2 shred), on their hits.
function bufferPart(s: ScoringCharacter, carry: ScoringCharacter, carryReactions: readonly Reaction[], team: readonly ScoringCharacter[], burst: number, own = false): TeamBuffStats {
  const shape = shapeOf(s, carry, team);
  if (statsCached >= CACHE_CAP) {
    statsCache = new WeakMap();
    statsCached = 0;
  }
  let byCarry = statsCache.get(s);
  if (!byCarry) statsCache.set(s, (byCarry = new WeakMap()));
  let byKey = byCarry.get(carry);
  if (!byKey) byCarry.set(carry, (byKey = new Map()));
  const key = [own, burst, carryReactions.join(","), shape.fightingSpirit, shape.nightsoulOthers, shape.healersOthers, shape.moonsign, shape.partyEm, [...shape.elements].sort().join(",")].join("|");
  const cached = byKey.get(key);
  if (cached) return cached;
  const out = { ...NO_TEAM_BUFFS };
  const entry = KIT[s.id];
  const stats = bufferStats(s, entry.base, entry.buildFor, shape.partyEm);
  // The buff kitBuffValue counts for each kind: the one worth most to this carry.
  const best = new Map<string, { buff: KitBuff; weight: number; g: number }>();
  for (const b of buffsAt(entry, s)) {
    // A buff for some reactions only (Lauma's flat Bloom-type DMG) adds to that reaction's damage, not the carry's
    // hits: like Reaction Bonus, buffer points score it.
    if (b.reactions || offFieldOnly(s, b)) continue;
    if (own && !b.ownHits) continue;
    // Their own buff while they're on field: they are (whileOnField otherwise means teammates' hits).
    const buff = applicable(own ? { ...b, whileOnField: undefined } : b, carry, carryReactions, shape);
    if (!buff) continue;
    const weight = (b.uptime ?? 1) * (b.burst ? burst : 1) * stackShare(b, carry, carryReactions, shape);
    const g = gain(b, stats, carry, carryReactions, shape) * weight;
    // Flat DEF scores 0 points (the benchmark carry doesn't scale on DEF) but is real damage for a DEF carry, whose model
    // reads it (#470: Gorou's Standing Firm), so it's kept with nothing to beat.
    const floor = best.get(kindKey(b))?.g ?? (b.kind === "defFlat" || b.kind === "defPct" ? -1 : 0); // DEF % too (#482: Gorou's passive 1)
    if (g > floor) best.set(kindKey(b), { buff, weight, g });
  }
  for (const { buff, weight } of best.values()) addBuffStats(buff, stats, shape, weight, out);
  byKey.set(key, out);
  statsCached++;
  return out;
}

// `active`: the team's reactions, for family bonuses that a teammate's reaction turns on (Fischl's ATK after Overloaded);
// without it, the carry's own.
export function teamBuffStats(
  carry: ScoringCharacter,
  carryReactions: readonly Reaction[],
  team: readonly ScoringCharacter[],
  shares?: BurstShares,
  active: readonly Reaction[] = carryReactions,
): TeamBuffStats {
  const out = { ...NO_TEAM_BUFFS };
  familyBuffStats(carry, carry, active, team, out);
  resonanceStats(carry, active, team, out);
  polestarStats(carry, active, out);
  partyGearStats(carry, carry, active, team, out);
  constellationStats(carry, carry, team, out);
  for (const s of team) {
    const entry = KIT[s.id];
    if (!entry || entry.missing || buffsAt(entry, s).length === 0) continue;
    if (s === carry && !buffsAt(entry, s).some((b) => b.ownHits)) continue;
    const part = bufferPart(s, carry, carryReactions, team, shares?.get(s) ?? 1, s === carry);
    for (const k of Object.keys(NO_TEAM_BUFFS) as NumericBuff[]) out[k] += part[k];
    for (const [t, v] of Object.entries(part.byHit ?? {})) addByHit(out, t, v!.flat, v!.dmgBonus);
    for (const [r, v] of Object.entries(part.lunarAdditive ?? {}) as [Reaction, number][])
      out.lunarAdditive = { ...out.lunarAdditive, [r]: (out.lunarAdditive?.[r] ?? 0) + v };
  }
  return out;
}

const offFieldOnly = (s: ScoringCharacter, b: KitBuff) => !!PARTY_WIDE[s.id]?.offField && PARTY_WIDE[s.id].kinds.includes(b.kind);

// Kit buffs that reach every party member's hits, not only the on-field character's (#204), hand-tagged from the
// talent text. teamBuffStats gives the carry every buff; these also reach sub-DPS hits (memberBuffStats). The rest
// stay on-field only (Bennett's field, Yelan's and Iansan's active-character buffs, Xianyun's plunges, Alyosha...).
// offField: only off-field members' hits, never the on-field carry's (Sigewinne's Convalescence): kept out of the
// carry's damage and buffer points (offFieldOnly).
// others: the text leaves the buffer out ("other", "excluding"), so their own hits don't get it; every other one
// reaches the buffer's own hits too (#413: Furina's Fanfare on her Salon members, Shenhe's quills on her own Cryo hits).
const PARTY_WIDE: Record<string, { kinds: string[]; elements?: Element[]; needs?: Reaction[]; offField?: boolean; others?: boolean; note: string }> = {
  Faruzan: { kinds: ["dmgBonus"], note: "Prayerful Wind's Benefit: all nearby party members' Anemo DMG" },
  Furina: { kinds: ["dmgBonus"], note: "Let the People Rejoice: all nearby party members' DMG, by Fanfare" },
  "Kaedehara Kazuha": {
    kinds: ["dmgBonusPerEm"],
    elements: ["Pyro", "Hydro", "Electro", "Cryo"],
    needs: ["swirl", "stellar-swirl"],
    note: "Poetics of Fuubutsu: all party members' DMG of the element he swirls",
  },
  Lynette: { kinds: ["atkPct"], note: "Sophisticated Synergy: all party members' ATK" },
  Mavuika: { kinds: ["dmgBonus"], note: "Kiongozi: all nearby party members' DMG, by Fighting Spirit" },
  Mona: { kinds: ["dmgBonus"], note: "Illusory Bubble's Omen: opponents take more DMG from every hit" },
  Rosaria: { kinds: ["critRate"], others: true, note: "Shadow Samaritan: CRIT Rate of all party members but Rosaria" },
  Shenhe: { kinds: ["flatDmgFromAtk"], note: "Icy Quill: all party members' Cryo hits (the quills are shared: estimate)" },
  // Checked against the talent text (#204): Alyosha's Hunter's Precision raises ATK "when they are on the field", and
  // Illuga's Burst reaches "nearby active party members", so those stay on-field only.
  // EM (#186): Albedo's passive 2 "Elemental Mastery of nearby party members", Nilou's "all nearby characters", Sucrose's
  // passive 2 "all party members' (excluding Sucrose)". Ineffa's, Linnea's and Nahida's are the active character's.
  Albedo: { kinds: ["em"], note: "Homuncular Nature: \"increases the Elemental Mastery of nearby party members by 125\"" },
  Nilou: { kinds: ["em"], note: "Court of Dancing Petals: \"increase the Elemental Mastery of all nearby characters by 100\"" },
  Sucrose: {
    kinds: ["emFromEm", "dmgBonus"],
    others: true,
    note: "Mollis Favonius: \"increases all party members' (excluding Sucrose) Elemental Mastery\"; C6 (#451): \"all party members gain a 20% Elemental DMG Bonus\" (her own hits are Anemo, so `others` changes nothing for it)",
  },
  Nicole: { kinds: ["atkFromAtk"], note: "Grace of Kenosis: \"bestowing the Grace of Kenosis effect on nearby party members\"" },
  "Yumemizuki Mizuki": {
    kinds: ["dmgBonusPerEm"],
    elements: ["Pyro", "Hydro", "Cryo", "Electro"],
    note: "C2: \"all nearby party members' Pyro, Hydro, Cryo, and Electro DMG Bonuses\" while she's in Dreamdrifter",
  },
  // #450: Escoffier's C1 ("all nearby party members will have their Cryo DMG CRIT DMG increased"), Durin's C2 ("all
  // nearby party members gain a 50% increase to their Pyro DMG"), Citlali's C6 ("all nearby party members a 1.5% Pyro
  // and Hydro DMG Bonus" per point).
  Columbina: { kinds: ["critDmg"], note: "C6: \"the CRIT DMG of the corresponding Elemental DMG done by all party members is increased by 80%\"" },
  Escoffier: { kinds: ["critDmg"], elements: ["Cryo"], note: "C1: \"all nearby party members will have their Cryo DMG CRIT DMG increased by 60%\"" },
  Durin: { kinds: ["dmgBonus"], elements: ["Pyro"], needs: ["vaporize", "melt", "burning", "overloaded", "swirl", "crystallize"], note: "C2: \"all nearby party members gain a 50% increase to their Pyro DMG\"" },
  Citlali: { kinds: ["dmgBonus"], elements: ["Pyro", "Hydro"], note: "C6: \"all nearby party members a 1.5% Pyro and Hydro DMG Bonus\" per Cifra point" },
  Illuga: { kinds: ["critRate"], elements: ["Geo"], others: true, note: "Lightkeeper's Oath (passive 1): \"other nearby party members\", Geo DMG" },
  Prune: { kinds: ["dmgBonusFromExcessAtk"], others: true, note: "Tolling Rally (passive 2): \"other nearby party members will gain the Tolling Rally effect\"" },
  Sigewinne: {
    kinds: ["flatDmg"],
    offField: true,
    others: true,
    note: "Convalescence (passive 1): \"the Elemental Skills of your nearby off-field party members other than Sigewinne\"",
  },
};

// The party-wide kit buffs one member's hits get from their teammates (#204), as teamBuffStats gives the carry: same
// values, conditions and uptimes. A buffer's party buff reaches their own hits unless its text leaves them out (#413,
// PARTY_WIDE `others`); self-only buffs are #98's. `talent`: the hit's talent, for a
// buff limited to some (appliesTo). Cached per team array object, like the scorer's other team readings.
const memberCache = new WeakMap<readonly ScoringCharacter[], Map<string, TeamBuffStats>>();
export function memberBuffStats(
  m: ScoringCharacter,
  carry: ScoringCharacter,
  active: readonly Reaction[],
  team: readonly ScoringCharacter[],
  talent?: string,
  shares?: BurstShares,
): TeamBuffStats {
  let byKey = memberCache.get(team);
  if (!byKey) memberCache.set(team, (byKey = new Map()));
  const key = `${m.id}|${carry.id}|${active.join(",")}|${talent ?? ""}|${shares ? "funded" : ""}`;
  const cached = byKey.get(key);
  if (cached) return cached;
  const out = { ...NO_TEAM_BUFFS };
  byKey.set(key, out);
  familyBuffStats(m, carry, active, team, out);
  resonanceStats(m, active, team, out);
  partyGearStats(m, carry, active, team, out);
  constellationStats(m, carry, team, out);
  for (const s of team) {
    const wide = PARTY_WIDE[s.id];
    const entry = KIT[s.id];
    if (!entry || entry.missing) continue;
    // RES and DEF shred are on the enemy: every member's hits of the element they cover get them (#204), their own
    // included (#364: Beidou's C6 shred on her own lightning, Zhongli's on his pillar).
    const shape0 = shapeOf(s, carry, team);
    // Every matching shred: a constellation's adds to the base kit's (#450: Citlali's C2 on her passive 1).
    for (const kind of ["resShred", "defShred"] as const) {
      const matching = buffsAt(entry, s).filter(
        (x) =>
          x.kind === kind &&
          !x.reactions &&
          (!x.elements || x.elements.includes(m.element)) &&
          (!x.carryElement || m.element === carry.element) &&
          (!x.whileOnField || s === carry) && // Flins's C2: only while he's on field (#450)
          (!x.ascendantGleam || shape0.moonsign >= 2) &&
          (!x.teamOnly || shape0.elements.every((e) => x.teamOnly!.includes(e))) &&
          (!x.carryReactions || x.carryReactions.some((r) => carry.reactions.includes(r as Reaction) && active.includes(r as Reaction))),
      );
      for (const b of matching) {
        const funded = b.burst ? (shares?.get(s) ?? 1) : 1;
        addBuffStats(b.steps ? { ...b, value: stepValue(b, shape0) } : b, bufferStats(s, entry.base, entry.buildFor, shape0.partyEm), shape0, (b.uptime ?? 1) * funded, out);
      }
    }
    if (!wide || (s === m && wide.others)) continue;
    if (wide.elements && !wide.elements.includes(m.element)) continue;
    if (wide.needs && !wide.needs.some((r) => active.includes(r))) continue;
    const shape = shape0;
    const stats = bufferStats(s, entry.base, entry.buildFor, shape.partyEm);
    const seen = new Set<string>(); // one buff per kind, as bufferPart
    for (const b of buffsAt(entry, s)) {
      if (b.reactions || !wide.kinds.includes(b.kind) || seen.has(b.kind)) continue;
      if (b.whileOnField && s !== carry) continue; // Mizuki's C2: only while she's the one on field
      if (b.elements && !b.elements.includes(m.element)) continue;
      if (b.teamOnly && !shape.elements.every((e) => b.teamOnly!.includes(e))) continue;
      if (b.carryReactions && !b.carryReactions.some((r) => carry.reactions.includes(r as Reaction) && active.includes(r as Reaction))) continue;
      if (b.appliesTo && !(talent && b.appliesTo.includes(talent))) continue;
      seen.add(b.kind);
      // Gated by this hit's talent above, so it counts in full on it.
      addBuffStats({ ...b, appliesTo: undefined, ...(b.steps ? { value: stepValue(b, shape) } : {}) }, stats, shape, (b.uptime ?? 1) * (b.burst ? (shares?.get(s) ?? 1) : 1), out);
    }
  }
  return out;
}

// Elemental Resonance as stats (#186), on every member's hits: Genshin Impact Wiki, Elemental Resonance (fetched
// 2026-10-21). Fervent Flames "Increases ATK by 25%"; Soothing Water "Increases Max HP by 25%"; Shattering Ice "Increases
// CRIT Rate against enemies that are Frozen or affected by Cryo by 15%" (two Cryo members keep an aura: taken as always);
// Enduring Rock, "when characters protected by a shield or when Moondrifts formed by Lunar-Crystallize reactions are
// nearby": "DMG dealt increased by 15%", "decrease their Geo RES by 20%" (a shielder, Crystallize's shards, or
// Lunar-Crystallize); Sprawling Greenery "Elemental Mastery increased by 50", +30 after Burning, Quicken, Bloom or
// Lunar-Bloom and +20 after Aggravate, Spread, Hyperbloom or Burgeon (kept up while the team triggers them). High Voltage
// (particles) and Impetuous Winds (CD) are in the energy model (energy.ts, #439).
export const RESONANCE_IN_DAMAGE = new Set<string>(["Pyro", "Hydro", "Cryo", "Geo", "Dendro"]);
function resonanceStats(m: ScoringCharacter, active: readonly Reaction[], team: readonly ScoringCharacter[], into: TeamBuffStats) {
  const count = (e: string) => team.filter((x) => x.element === e).length;
  if (count("Pyro") >= 2) into.atkPct += 0.25;
  if (count("Hydro") >= 2) into.hpPct += 0.25;
  if (count("Cryo") >= 2) into.critRate += 0.15;
  const shielded = team.some((x) => x.roles.includes("shielder")) || active.includes("crystallize") || active.includes("lunar-crystallize");
  if (count("Geo") >= 2 && shielded) {
    into.dmgBonus += 0.15;
    if (m.element === "Geo") into.resShred += 0.2;
  }
  if (count("Dendro") >= 2) {
    const any = (rs: Reaction[]) => rs.some((r) => active.includes(r));
    into.em += 50 + (any(["burning", "quicken", "bloom", "lunar-bloom"]) ? 30 : 0) + (any(["aggravate", "spread", "hyperbloom", "burgeon"]) ? 20 : 0);
  }
}

// The Polestar Field (#327): after a Stellar-Conduct, "Characters inside the field have their Cryo and Electro DMG Bonus
// increased by 20%. If at least 1 Cryo or Electro hit is included, Cryo and Electro DMG Bonus is instead increased by
// 28% plus an additional 1% for each recorded hit, up to a maximum of 12 hits" (Genshin Impact Wiki, Stellar-Conduct,
// fetched 2026-10-22): 40%, saturated as the Stellar-Conduct coefficient is (damage.ts LUNAR_COEFFICIENT). Only the
// on-field carry is inside the field. Its enemies' Physical RES -40% is on the carry's Physical hits (damage.ts, #416).
function polestarStats(carry: ScoringCharacter, active: readonly Reaction[], into: TeamBuffStats) {
  if (active.includes("stellar-conduct") && (carry.element === "Cryo" || carry.element === "Electro")) into.dmgBonus += 0.4;
}

// Family team bonuses as stats (#204): the Secret Rite, Stellar and Ascendant Gleam party values that are DMG Bonus,
// ATK % or RES shred (kit.json secretRite, stellar, ascendantGleam), on the hits they reach, with the conditions and
// uptimes their points use (score.ts partyValueGain). EM and Reaction Bonus too since #420; Nicole's Arcane Projections and Prune's own ATK are on their own hits and buff. Who a value reaches, from
// the talent text: RES shred is on the enemy, so every member's hits of its element; Albedo's Isotomas and Sucrose's
// Wind Spirits "nearby party members'"; Fischl's ATK "Fischl and other nearby active party members"; Prune's and
// Venti's, the character whose Swirl triggered it (the carry).
type FamilyValue = {
  kind: string;
  value: number;
  max?: number;
  perDef?: number;
  elements?: string[];
  reactions?: string[];
  teamReactions?: string[];
  hexereiOnly?: boolean;
  radiance?: string;
  uptime: number | null;
};
type FamilyEntry = { target: string; values?: FamilyValue[] };
const FAMILY_PARTY: { family: "hexerei" | "stellar" | "moonsign"; entries: Record<string, FamilyEntry>; members: number }[] = [
  { family: "hexerei", entries: kitJson.secretRite as Record<string, FamilyEntry>, members: 2 }, // Secret Rite
  { family: "stellar", entries: kitJson.stellar as Record<string, FamilyEntry>, members: 1 }, // Radiance: by reaction
  { family: "moonsign", entries: kitJson.ascendantGleam as unknown as Record<string, FamilyEntry>, members: 2 }, // Ascendant Gleam
];
// Lauma's Ascendant Gleam: "All nearby party members' Lunar-Bloom DMG CRIT Rate +10%, CRIT DMG +20%" (#421).
const FAMILY_SCOPE: Record<string, "party" | "active" | "activeAndSelf"> = { Albedo: "party", Sucrose: "party", Fischl: "activeAndSelf", Lauma: "party" };
// The family value kinds in damage, so a modeled carry's family lines score the rest (score.ts). EM and Reaction Bonus
// since #420 (Fischl's and Illuga's EM, Mona's Vaporize, Qiqi's and Alyosha's Stellar bonuses); CRIT since #421 (Lauma's).
export const FAMILY_IN_DAMAGE = new Set(["dmgBonus", "atkPct", "resShred", "em", "reactionBonus", "critRate", "critDmg"]);

function familyBuffStats(m: ScoringCharacter, carry: ScoringCharacter, active: readonly Reaction[], team: readonly ScoringCharacter[], into: TeamBuffStats) {
  for (const { family, entries, members } of FAMILY_PARTY) {
    if (team.filter((x) => x.families?.includes(family)).length < members) continue;
    for (const s of team) {
      const entry = entries[s.id];
      if (entry?.target !== "party" || !s.families?.includes(family)) continue;
      const stats = bufferStats(s, KIT[s.id]?.base ?? null, KIT[s.id]?.buildFor);
      for (const v of entry.values ?? []) {
        if (!FAMILY_IN_DAMAGE.has(v.kind)) continue;
        const scope = v.kind === "resShred" ? "party" : (FAMILY_SCOPE[s.id] ?? "active");
        if (scope === "active" ? m !== carry : scope === "activeAndSelf" ? m !== carry && m !== s : false) continue;
        if (v.elements && !v.elements.includes(m.element)) continue;
        // A Reaction Bonus's or CRIT's `reactions` are what it boosts: on whichever hits deal them (the damage reads it per
        // reaction).
        const byReaction = v.kind === "reactionBonus" || ((v.kind === "critRate" || v.kind === "critDmg") && !!v.reactions);
        if (!byReaction && v.reactions && !v.reactions.some((r) => carry.reactions.includes(r as Reaction) && active.includes(r as Reaction))) continue;
        if (v.teamReactions && !v.teamReactions.some((r) => active.includes(r as Reaction))) continue;
        if (v.radiance && !active.includes(v.radiance as Reaction)) continue;
        if (v.hexereiOnly && !m.families?.includes("hexerei")) continue;
        const value = (v.perDef ? Math.min(v.max ?? Infinity, (v.value * stats.def) / v.perDef) : v.value) * (v.uptime ?? 1);
        if (v.kind === "dmgBonus") into.dmgBonus += value;
        else if (v.kind === "atkPct") into.atkPct += value;
        else if (v.kind === "em") into.em += value;
        else if (v.kind === "critRate" || v.kind === "critDmg") {
          if (!v.reactions) into[v.kind] += value;
          else {
            const rc = { ...into.reactionCrit };
            for (const r of v.reactions) {
              const c = rc[r] ?? { rate: 0, dmg: 0 };
              rc[r] = v.kind === "critRate" ? { ...c, rate: c.rate + value } : { ...c, dmg: c.dmg + value };
            }
            into.reactionCrit = rc;
          }
        }
        else if (v.kind === "reactionBonus") {
          const rb = { ...into.reactionBonus };
          for (const r of v.reactions ?? []) rb[r] = (rb[r] ?? 0) + value;
          into.reactionBonus = rb;
        } else into.resShred += value;
      }
    }
  }
}

// Support gear's party effects as stats (#206, extract-kit SETS / WEAPONS `party`, with a `scope`): ATK %, flat ATK from
// the holder's EM, DMG Bonus (by hit type, or per 1,000 of the holder's DEF) and RES shred, on the hits they reach, from
// the members whose build has the gear (imported builds: a benchmark support has none). EM and Reaction Bonus stay
// effects.json points, as for kit buffs. Scope: party (every member, the holder too), others (all but the holder), active
// (the on-field carry, not the holder: Thrilling Tales' "new character taking the field"). One of each set or weapon,
// and one per Millennial Movement `group` and kind ("buffs of the same type will not stack"); RES shred of one element
// doesn't stack either (VV: "RES debuffs of the same elemental type do not stack"): the largest counts. `when`:
// reaction(s) (the team triggers it, one of them), holderReacts (the holder triggers one of the team's reactions), swirled
// (VV: an aura element, while the team Swirls), crystallized (Petra: the crystallized element), reactionElements (Scroll,
// Hakushin: the elements in the holder's reactions with this team), nightsoul (the holder has Nightsoul's Blessing).
// hexerei: the holder's Hexerei family (Witch's Homework done; Celestial Gift, #345); secretRite: two Hexerei members;
// wearerElement / wearerOrActiveElement: the hit's member has the holder's element / or the on-field carry's.
type GearWhen = {
  hexerei?: boolean;
  secretRite?: boolean;
  wearerElement?: boolean;
  wearerOrActiveElement?: boolean;
  reaction?: Reaction;
  reactions?: Reaction[];
  holderReacts?: boolean;
  swirled?: boolean;
  crystallized?: boolean;
  reactionElements?: boolean;
  nightsoul?: boolean;
};
type GearEffect = {
  kind: string;
  party?: boolean;
  scope?: "party" | "others" | "active";
  value?: number; // a set's
  values?: number[]; // a weapon's, by refinement
  max?: number[];
  types?: string[];
  element?: string;
  elements?: string[];
  group?: string;
  when?: GearWhen;
};
const GEAR_KINDS = new Set(["atkPct", "atkFromHolderEm", "dmgBonus", "dmgBonusPerDef", "resShred"]);
const partyGear = (all: Record<string, GearEffect[]>) =>
  Object.fromEntries(
    Object.entries(all)
      .map(([id, effects]) => [id, effects.filter((e) => e.party && GEAR_KINDS.has(e.kind))])
      .filter(([, effects]) => effects.length > 0),
  ) as Record<string, GearEffect[]>;
const BENCHMARK_WEAPONS = (kitJson as unknown as { benchmarkWeapons: Record<string, { weapon: string; refinement: number }> }).benchmarkWeapons;
const benchmarkWeaponOf = (id: string) => BENCHMARK_WEAPONS[id] && { id: BENCHMARK_WEAPONS[id].weapon, level: 90, refinement: BENCHMARK_WEAPONS[id].refinement };
const GEAR_SETS = partyGear((kitJson as unknown as { sets: Record<string, GearEffect[]> }).sets);
const GEAR_WEAPONS = partyGear((kitJson as unknown as { weapons: Record<string, GearEffect[]> }).weapons);
// Whether this gear's party stats are in damage (#206): score.ts then scores only the rest of its effects.json buffs.
export const partyGearModeled = (source: string, id: string) => !!(source === "set" ? GEAR_SETS : source === "weapon" ? GEAR_WEAPONS : {})[id];

const AURA_ELEMENTS = ["Pyro", "Hydro", "Electro", "Cryo"];
// Archaic Petra's one element: the carry's when it can crystallize, else the team's first aura element.
const crystallizedElement = (carry: ScoringCharacter, team: readonly ScoringCharacter[]) =>
  AURA_ELEMENTS.includes(carry.element) ? carry.element : AURA_ELEMENTS.find((e) => team.some((x) => x.element === e));
// The elements in the holder's reactions with this team (Scroll, Hakushin): theirs and those it reacts with.
function holderReactionElements(holder: ScoringCharacter, active: readonly Reaction[], team: readonly ScoringCharacter[]): string[] {
  const out = new Set<string>();
  for (const r of holder.reactions.filter((x) => active.includes(x))) {
    const els = reactionElements(r);
    if (!els.includes(holder.element)) continue;
    for (const e of els) if (e === holder.element || team.some((x) => x.element === e)) out.add(e);
  }
  return [...out];
}

function gearFits(w: GearWhen, holder: ScoringCharacter, m: ScoringCharacter, carry: ScoringCharacter, active: readonly Reaction[], team: readonly ScoringCharacter[]) {
  return (
    (!w.reaction || active.includes(w.reaction)) &&
    (!w.reactions || w.reactions.some((r) => active.includes(r))) &&
    (!w.holderReacts || holder.reactions.some((r) => active.includes(r))) &&
    (!w.swirled || (active.includes("swirl") && AURA_ELEMENTS.includes(m.element))) &&
    (!w.crystallized || ((active.includes("crystallize") || active.includes("lunar-crystallize")) && m.element === crystallizedElement(carry, team))) &&
    (!w.reactionElements || holderReactionElements(holder, active, team).includes(m.element)) &&
    (!w.nightsoul || !!holder.families?.includes("nightsoul")) &&
    (!w.hexerei || !!holder.families?.includes("hexerei")) &&
    (!w.secretRite || team.filter((x) => x.families?.includes("hexerei")).length >= 2) &&
    (!w.wearerElement || m.element === holder.element) &&
    (!w.wearerOrActiveElement || m.element === holder.element || m.element === carry.element)
  );
}

function partyGearStats(m: ScoringCharacter, carry: ScoringCharacter, active: readonly Reaction[], team: readonly ScoringCharacter[], into: TeamBuffStats) {
  const seen = new Set<string>();
  const shred = new Map<string, number>(); // by element: the largest
  for (const s of team) {
    const gear: { id: string; e: GearEffect; value: number; max?: number }[] = [];
    for (const { set, pieces } of setsOf(s, active, team)) if (pieces >= 4) for (const e of GEAR_SETS[set] ?? []) gear.push({ id: set, e, value: e.value! });
    const w = s.weaponBuild ?? (s.stats ? undefined : benchmarkWeaponOf(s.id)); // a benchmark member's guide weapon (#349)
    const r = w ? Math.min(5, Math.max(1, w.refinement)) - 1 : 0;
    for (const e of (w && GEAR_WEAPONS[w.id]) || []) gear.push({ id: w!.id, e, value: e.values![r], max: e.max?.[r] });
    if (gear.length === 0) continue;
    const stats = bufferStats(s, KIT[s.id]?.base ?? null, KIT[s.id]?.buildFor);
    for (const { id, e, value, max } of gear) {
      const scope = e.scope ?? "party";
      if ((scope === "others" && m.id === s.id) || (scope === "active" && (m.id !== carry.id || m.id === s.id))) continue;
      const elements = e.element ? [e.element] : e.elements;
      if (elements && !elements.includes(m.element)) continue;
      if (e.when && !gearFits(e.when, s, m, carry, active, team)) continue;
      if (e.kind === "resShred") {
        shred.set(m.element, Math.max(shred.get(m.element) ?? 0, value));
        continue;
      }
      const key = `${e.group ?? id}|${e.kind}|${e.types?.join(",") ?? ""}|${e.when?.nightsoul ? "nightsoul" : ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (e.kind === "atkPct") into.atkPct += value;
      else if (e.kind === "atkFromHolderEm") into.atk += value * stats.em;
      else if (e.kind === "dmgBonusPerDef") into.dmgBonus += Math.min(max ?? Infinity, (value * stats.def) / 1000);
      else if (e.types) for (const t of e.types) addByHit(into, t, 0, value);
      else into.dmgBonus += value;
    }
  }
  for (const v of shred.values()) into.resShred += v;
}

// The team's kit bonuses to a transformative reaction's own damage (#256), for score.ts transformativeLines: Reaction
// Bonus (Baizhu per 1,000 Max HP, Nilou per 1,000 above 30,000 in an all-Dendro/Hydro team, Kaveh's Painted Dome while
// he is on field, Ifa per Rescue Essentials point) and Reaction Additive Base DMG Bonus from EM (Lauma's), each times
// its uptime. Buffer points leave them out (kitBuffValue outsideDamage).
// Cached per team array object, like memberBuffStats: since #420 every reacting hit reads it. Keyed by object identity
// (carry, excluded member, the team context's Burst shares, which score.ts burstSharesFor keeps per team and carry), so
// a lookup builds no string.
type ReactionBonuses = { bonus: number; additive: number; once?: { flat: number; every: number } };
type ByReaction = Map<string, ReactionBonuses>;
const reactionCache = new WeakMap<readonly ScoringCharacter[], Map<ScoringCharacter, Map<ScoringCharacter | null, Map<BurstShares | null, ByReaction>>>>();
const at = <K, V>(m: Map<K, V>, k: K, make: () => V): V => {
  let v = m.get(k);
  if (v === undefined) m.set(k, (v = make()));
  return v;
};
export function reactionBonusesFor(
  r: Reaction,
  carry: ScoringCharacter,
  team: readonly ScoringCharacter[],
  shares?: BurstShares,
  // A member whose own kit is left out: the carry's, on their own hits, whose self-buffs their damage model has (#420).
  exclude?: ScoringCharacter,
): ReactionBonuses {
  let byCarry = reactionCache.get(team);
  if (!byCarry) reactionCache.set(team, (byCarry = new Map()));
  const byReaction = at(at(at(byCarry, carry, () => new Map()), exclude ?? null, () => new Map()), shares ?? null, () => new Map());
  return at(byReaction, r, () => computeReactionBonuses(r, carry, team, shares, exclude));
}
// CRIT on a reaction's own damage from the team's kits (#450: Mizuki's C6, Swirl at a fixed 30% / 100% and Stellar
// Swirl +10% / +20%, while she's on field): summed CRIT Rate and CRIT DMG of the critRate/critDmg kit buffs for it.
export function reactionCritFor(r: Reaction, carry: ScoringCharacter, team: readonly ScoringCharacter[]): { rate: number; dmg: number } {
  let rate = 0;
  let dmg = 0;
  const ascendant = team.filter((m) => m.families?.includes("moonsign")).length >= 2;
  for (const m of team) {
    const entry = KIT[m.id];
    if (!entry || entry.missing) continue;
    for (const b of buffsAt(entry, m)) {
      if ((b.kind !== "critRate" && b.kind !== "critDmg") || !b.reactions?.includes(r)) continue;
      if (b.whileOnField && m !== carry) continue;
      if (b.nascentOnly && ascendant) continue; // Lauma's Nascent Gleam CRIT (#482)
      if (b.kind === "critRate") rate += b.value * (b.uptime ?? 1);
      else dmg += b.value * (b.uptime ?? 1);
    }
  }
  return { rate, dmg };
}
function computeReactionBonuses(r: Reaction, carry: ScoringCharacter, team: readonly ScoringCharacter[], shares?: BurstShares, exclude?: ScoringCharacter): ReactionBonuses {
  let bonus = 0;
  let additive = 0;
  let once: { flat: number; every: number } | undefined;
  const elements = team.map((m) => m.element);
  const partyEm = partyEmOf(team); // Silken's EM on the members' EM-based bonuses (#306)
  const moonsign = team.filter((m) => m.families?.includes("moonsign")).length;
  const shape = { elements, nightsoulOthers: 0, healersOthers: 0, fightingSpirit: 0, moonsign, partyEm };
  for (const m of team) {
    const entry = KIT[m.id];
    if (!entry || entry.missing) continue;
    const stats = bufferStats(m, entry.base, entry.buildFor, partyEm);
    for (const b of buffsAt(entry, m)) {
      if (m === exclude && !b.ownHits) continue; // their own kit is in their damage model, but not this (#450: Zibai's C2)
      if (!b.reactions?.includes(r)) continue;
      if (b.teamOnly && !elements.every((e) => b.teamOnly!.includes(e))) continue;
      if (b.whileOnField && m !== carry) continue;
      if (b.ascendantGleam && moonsign < 2) continue; // Aino's C6 further +20% (#450)
      const up = (b.uptime ?? 1) * (b.burst ? (shares?.get(m) ?? 1) : 1);
      if (b.kind === "reactionBonus") {
        const others = team.filter((x) => x !== m && x.families?.includes("nightsoul")).length;
        const essentials = () => rescueEssentials(b.points!, { ...shape, nightsoulOthers: others });
        const points = b.condition === "rescueEssentials" ? essentials() : 1;
        bonus += up * reactionBonusValue(b, stats) * points;
      }
      if (b.kind === "flatDmgFromEm" && b.every) once = { flat: (once?.flat ?? 0) + up * b.value * stats.em, every: b.every };
      else if (b.kind === "flatDmgFromEm") additive += up * b.value * stats.em;
    }
  }
  return { bonus, additive, ...(once ? { once } : {}) };
}
