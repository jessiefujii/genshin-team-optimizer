import { describe, expect, test } from "vitest";
import { carryBenchmark } from "./benchmark";
import { benchmarkCarry } from "./carry-benchmark";
import { carryStats, expectedCrit } from "./damage";
import { loadScoringCharacters } from "./load";

const all = loadScoringCharacters();
const byId = new Map(all.map((c) => [c.id, c]));
const carry = (id: string) => benchmarkCarry(byId.get(id)!)!;

describe("benchmark carries from their KQM guide (#412)", () => {
  test("every modeled carry gets a guide build", () => {
    // kit.json carries all have base stats, so none falls back to the fixed benchmark carry.
    const carries = all.filter((c) => c.roles.includes("main-dps") && benchmarkCarry(c));
    expect(carries.length).toBeGreaterThanOrEqual(50);
  });

  test("no CRIT Rate roll past 100%: it goes to CRIT DMG or the next stat, so CRIT Rate buffs still count", () => {
    // Hu Tao's Deathmatch (36.8% CRIT Rate) put an even CRIT split at 106%; Wriothesley's weapon at 97%.
    expect(carry("Hu Tao").critRate).toBeLessThan(1);
    const wrio = carry("Wriothesley");
    expect(wrio.critRate).toBeLessThan(0.97);
    expect(wrio.critDmg).toBeGreaterThan(2.178); // the rolls moved to CRIT DMG
    for (const c of all.filter((x) => x.roles.includes("main-dps"))) {
      const b = benchmarkCarry(c);
      if (b) expect(b.critRate, c.id).toBeLessThanOrEqual(1);
    }
  });

  test("the guide's main stats: Zibai's DEF% sands and goblet, no DMG Bonus goblet", () => {
    const z = carry("Zibai");
    // Two DEF% main stats (58.3% each) on top of the DEF% rolls: more than double her base DEF.
    expect(z.def).toBeGreaterThan(2 * 900);
    expect(z.critRate).toBeGreaterThan(0.6);
    expect(z.dmgBonus).toBeCloseTo(0.15, 3); // the 2pc only
  });

  test("a Physical goblet carry gets Physical DMG Bonus, not elemental (Eula)", () => {
    const e = carry("Eula");
    expect(e.dmgBonus).toBe(0);
    expect(e.physicalDmgBonus).toBeCloseTo(0.583 + 0.25, 3);
  });

  test("a crit circlet is CRIT Rate or CRIT DMG, whichever gives the higher expected crit", () => {
    const base = { hp: 15000, atk: 300, def: 900 };
    const main = { sands: "atkPct", goblet: "element", circlet: "crit" } as const;
    const priority = { priority: [["critRate", "critDmg"]] } as never;
    const crit = (b: ReturnType<typeof carryBenchmark>) => 1 + Math.min(b.critRate, 1) * b.critDmg;
    // A 36.75% CRIT Rate weapon: still better on a CRIT Rate circlet than a CRIT DMG one.
    const withRate = carryBenchmark(base, main, priority, "Pyro", undefined, { baseAtk: 500, substat: { stat: "critRate", value: 0.3675 } });
    // An ATK% weapon: below 100%, so a CRIT Rate circlet.
    const plain = carryBenchmark(base, main, priority, "Pyro", undefined, { baseAtk: 500, substat: { stat: "atkPct", value: 0.4 } });
    for (const b of [withRate, plain]) {
      const other = { ...b, critRate: b.critRate + (b.circlet === "critRate" ? -0.311 : 0.311), critDmg: b.critDmg + (b.circlet === "critRate" ? 0.622 : -0.622) };
      expect(crit(b)).toBeGreaterThanOrEqual(crit(other));
    }
  });

  test("carryStats and expectedCrit read the guide build; ER stays the ER target", () => {
    const hu = byId.get("Hu Tao")!;
    const b = carry("Hu Tao");
    expect(carryStats(hu)).toMatchObject({ atk: b.atk, hp: b.hp, em: b.em, dmgBonus: b.dmgBonus, er: (hu.erTarget ?? 100) / 100 });
    expect(expectedCrit(hu)).toBeCloseTo(1 + Math.min(b.critRate, 1) * b.critDmg, 6);
    // A build always wins over the benchmark.
    const built = { ...hu, stats: { ...b, baseAtk: 900, elementalMastery: 100, critRate: 50, critDmg: 100, energyRecharge: 100, elementalDmgBonus: 46.6 } };
    expect(expectedCrit(built as never)).toBeCloseTo(1.5, 6);
  });
});
