// Candace's and Yun Jin's Normal Attack support in full (#481).
import { describe, expect, test } from "vitest";
import kitJson from "../../../data/kit.json";
import { carryDamage, infusionOver } from "./damage";
import { teamBuffStats } from "./kit";
import { loadScoringCharacters } from "./load";

const all = loadScoringCharacters();
const byId = new Map(all.map((c) => [c.id, c]));
const team = (...ids: string[]) => ids.map((id) => byId.get(id)!);
type Buff = { kind: string; value: number; stacks?: number; steps?: { count: string; values: number[] }; elementalOnly?: boolean; stacksOnTypes?: string[] };
const kit = kitJson.characters as unknown as Record<string, { buffs: Buff[]; infusion?: { element: string; uptime: number } }>;

describe("Candace and Yun Jin (#481)", () => {
  test("kit.json reads Candace's infusion and passive, and Yun Jin's passive and quota", () => {
    expect(kit.Candace.infusion).toMatchObject({ element: "Hydro", uptime: 0.6 });
    expect(kit.Candace.buffs.map((b) => b.kind)).toEqual(["dmgBonus", "dmgBonusPerHp"]);
    expect(kit.Candace.buffs.every((b) => b.elementalOnly)).toBe(true);
    expect(kit.Candace.buffs[1].value).toBeCloseTo(0.005 / 1000, 9); // 0.5% per 1,000 Max HP
    const y = kit["Yun Jin"].buffs[0];
    expect(y.stacks).toBe(30);
    expect(y.stacksOnTypes).toEqual(["normal"]);
    // Breaking Conventions: +2.5/5/7.5/11.5% of her DEF for 1-4 element types, on the level 9 DMG Increase.
    const base = y.steps!.values[0] - 0.025;
    expect(y.steps!.values.map((v) => +(v - base).toFixed(4))).toEqual([0.025, 0.05, 0.075, 0.115]);
  });

  test("Candace infuses a Physical melee carry's Normal Attacks with Hydro", () => {
    const members = team("Eula", "Candace", "Rosaria", "Mika");
    expect(infusionOver(byId.get("Eula")!, [], members)).toBe("Hydro");
    // Not a bow carry, and not a carry of her own element.
    expect(infusionOver(byId.get("Yoimiya")!, [], team("Yoimiya", "Candace", "Bennett", "Yun Jin"))).toBeUndefined();
  });

  test("Candace's Normal Attack bonuses are kept to Elemental hits", () => {
    const buffs = teamBuffStats(byId.get("Hu Tao")!, [], team("Hu Tao", "Candace", "Xingqiu", "Zhongli"));
    expect(buffs.byHit?.["normal:elemental"]?.dmgBonus).toBeGreaterThan(0.2 * 0.6); // her Burst's, plus her passive's
    expect(buffs.byHit?.normal?.dmgBonus ?? 0).toBe(0);
  });

  test("Yun Jin's flat damage is limited by her 30-hit quota", () => {
    // Same Yun Jin, same 3 element types. Hu Tao's 14 Normal Attack hits per rotation stay under the quota; Cyno's 58
    // in 20 s pass it: 30 per Burst x 20/15 Bursts over 58 x 80% uptime = 86% of the uptime's value.
    const flat = (carry: string, ...rest: string[]) => teamBuffStats(byId.get(carry)!, [], team(carry, "Yun Jin", ...rest)).byHit!.normal!.flat;
    const ratio = flat("Cyno", "Nahida", "Zhongli") / flat("Hu Tao", "Xingqiu", "Zhongli");
    expect(ratio).toBeCloseTo((30 * (20 / 15)) / (58 * 0.8), 2);
  });

  test("Candace raises a Physical melee carry's damage through her infusion and bonuses", () => {
    const eula = byId.get("Eula")!;
    const withCandace = team("Eula", "Candace", "Rosaria", "Mika");
    const without = team("Eula", "Diona", "Rosaria", "Mika");
    const a = carryDamage(eula, [], withCandace, teamBuffStats(eula, [], withCandace))!.perSecond;
    const b = carryDamage(eula, [], without, teamBuffStats(eula, [], without))!.perSecond;
    expect(a).not.toBe(b);
  });
});
