// A benchmark carry's build without a build (#412): their KQM quick guide's main stats and stat priority
// (data/carry-builds.json; else their data/subdps-builds.json priority, else a default build for the stat they scale
// on), their guide weapon (kit.json benchmarkWeapons) and their level 90 base stats and ascension stat (kit.json
// carries), built by benchmark.ts carryBenchmark. null for a carry kit.json has no base stats for: they keep the fixed
// benchmark carry (BENCHMARK.carry*).
import carryBuildsJson from "../../../data/carry-builds.json";
import kitJson from "../../../data/kit.json";
import subDpsBuildsJson from "../../../data/subdps-builds.json";
import { benchmarkWeapon, carryBenchmark, type CarryBenchmarkStats, type CarryMain, type SubDpsPriority } from "./benchmark";
import type { ScoringCharacter } from "./types";

interface Build extends SubDpsPriority {
  quote: string;
  main?: CarryMain;
}
const GUIDES = (carryBuildsJson as unknown as { characters: Record<string, Build> }).characters;
const SUB_DPS_GUIDES = (subDpsBuildsJson as unknown as { characters: Record<string, Build> }).characters;
const CARRY_BASE = kitJson.carries as unknown as Record<
  string,
  { baseHp?: number; baseDef?: number; baseAtk?: number; ascension?: { stat: string; value: number } }
>;

// Without a guide's main stats: sands of the stat they scale on (EM: EM sands, goblet and circlet), their element's
// goblet, a CRIT Rate circlet, as subDpsBenchmark builds sub-DPS.
function defaultMain(c: ScoringCharacter): CarryMain {
  const scale = (c.scalesOn?.[0]?.toLowerCase() ?? "atk") as "atk" | "hp" | "def" | "em";
  return scale === "em" ? { sands: "em", goblet: "em", circlet: "em" } : { sands: `${scale}Pct`, goblet: "element", circlet: "crit" };
}

// Keyed by what the build reads, not the object: scoring makes views of a character (another element, #187; Moonsign
// families) that would each rebuild it.
const cache = new Map<string, CarryBenchmarkStats | null>();
export function benchmarkCarry(c: ScoringCharacter): CarryBenchmarkStats | null {
  const key = `${c.id}|${c.element}|${c.erTarget}|${c.scalesOn?.[0] ?? ""}`;
  if (cache.has(key)) return cache.get(key)!;
  const k = CARRY_BASE[c.id];
  let out: CarryBenchmarkStats | null = null;
  if (k?.baseAtk !== undefined && k.baseHp !== undefined && k.baseDef !== undefined) {
    const guide = GUIDES[c.id] ?? SUB_DPS_GUIDES[c.id];
    // "ER (until requirement)" first: ER rolls up to their ER target (#173), as erFirstTarget does for sub-DPS.
    const quote = guide?.quote.replace(/^[^:]*:\s*/, "").replace(/^\(/, "");
    const erFirst = !!quote && /^(ER|Energy Recharge)\b/.test(quote);
    out = carryBenchmark(
      { hp: k.baseHp, atk: k.baseAtk, def: k.baseDef, ascension: k.ascension },
      guide?.main ?? defaultMain(c),
      guide,
      c.element,
      erFirst && c.erTarget !== undefined ? c.erTarget / 100 : undefined,
      benchmarkWeapon(c.id),
    );
  }
  cache.set(key, out);
  return out;
}
