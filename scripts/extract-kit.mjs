// Writes data/kit.json: each buffer's buff values read from genshin-db's talent data (#68).
// Run with `npm run kit` after a genshin-db update. src/lib/scoring/kit.ts turns the values into buffer points.
//
// The spec below is hand-written and reviewed: it says where each tags.json buff lives in the kit,
// either a talent table label (values per talent level) or a sentence in the talent text (fixed values).
// The script reads the numbers; it fails if a label or sentence is missing, so a data change can't
// silently drop a buff.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const genshindb = require("genshin-db");
const { version } = require("genshin-db/package.json");

// Hand-filled text for what genshin-db is missing (data/kit-overrides.json, #73). A filled slot replaces the
// description of that talent; empty slots are listed at the end of the run.
const OVERRIDES = require("../data/kit-overrides.json");

function talentsOf(id) {
  const base = genshindb.talents(id);
  const filled = (OVERRIDES.characters[id]?.slots ?? []).filter((s) => s.text.trim() && s.talent);
  if (!base && filled.length === 0) return undefined;
  const merged = { ...(base ?? {}) };
  for (const s of filled) merged[s.talent] = { ...(merged[s.talent] ?? {}), name: s.name || merged[s.talent]?.name, description: s.text, override: s.source };
  // Constellations as c1-c6 (#106), so `from: "c6"` reads like a passive's text. Not enumerable: scans over a kit's
  // talents (the Secret Rite check) stay on its talents (Cyno's and Sethos's constellations name Secret Rite).
  const cons = genshindb.constellations(id);
  for (const k of ["c1", "c2", "c3", "c4", "c5", "c6"]) if (cons?.[k]) Object.defineProperty(merged, k, { value: cons[k], enumerable: false });
  return merged;
}

const TALENT_LEVEL = 9; // the scorer's talent benchmark (POINTS.talentBenchmark)
const COMBAT = { normal: "combat1", skill: "combat2", burst: "combat3" };

// kind says what the value means; the unit text spells it out for review.
// table: { talent, values: [{ kind, label, times?, cap?, unit, ...limits }], duration?, cd? } (labels matched before "|")
// text:  { from, values: [{ kind, re, unit, percent?, max?, perHp?, ...limits }], duration?: re | label, cd?: { talent, label } }
// scale: a factor on the read value (Yelan's ramping bonus averages about half its max)
// condition: the value depends on the team (fightingSpirit: Mavuika, fanfare: Furina; scaled in src/lib/scoring/kit.ts)
// steps: the value steps with the team (members of some elements, or element types); teamOnly: every member's
//        element must be one of these (Chevreuse)
// limits: elements (carry's element), appliesTo (carry's keyTalent, or 'plunge' for carries whose rotation plunges),
//         reactions (one the carry deals), physical
// The teams Albedo Bursts in (#186): KQM's Albedo quick guide (keqingmains.com/q/albedo-quickguide/, accessed
// 2026-10-21) uses his Burst "in teams that benefit from EM like Burgeon, Lunar-Charged, or Lunar-Crystallize" and its
// rotations agree: "Albedo E Q" with Klee's and Childe's Vaporize, Zibai's and Columbina's Lunar reactions; "Albedo E"
// with Navia's Crystallize and the reactionless Arlecchino, Itto, Noelle and Ningguang teams. Read as: the carry
// triggers a reaction that grows with EM (not Crystallize, Freeze or Quicken).
const ALBEDO_BURST_TEAMS = ["vaporize", "melt", "aggravate", "spread", "burning", "bloom", "hyperbloom", "burgeon", "overloaded", "electrocharged", "superconduct", "swirl", "lunar-charged", "lunar-bloom", "lunar-crystallize", "stellar-conduct", "stellar-swirl"];
const DURIN_C2_REACTIONS = ["vaporize", "melt", "burning", "overloaded", "swirl", "crystallize"];
const AINO_C6_REACTIONS = ["electrocharged", "bloom", "lunar-charged", "lunar-bloom", "lunar-crystallize"];
const SPEC = {
  // C6 (#450): "For the next 15s after using the Elemental Burst Precision Hydronic Cooler, DMG from nearby active
  // characters' Electro-Charged, Bloom, Lunar-Charged, Lunar-Bloom, and Lunar-Crystallize reactions is increased by 15%.
  // Moonsign: Ascendant Gleam: DMG from the aforementioned reactions will be further increased by 20%." 15 s per Burst
  // (13.5 s CD): always up. Read as every hit of those reactions, as Columbina's Lunar bonus ("active characters'": the
  // reactions the team triggers, estimate). The +20% only at Ascendant Gleam (two Moonsign members).
  Aino: {
    from: "c6",
    constellation: 6,
    burst: true,
    values: [
      { kind: "reactionBonus", re: /reactions is increased by (\d+)%/, unit: "Electro-Charged/Bloom/Lunar reaction DMG % (C6)", percent: true, reactions: AINO_C6_REACTIONS },
      { kind: "reactionBonus", re: /further increased by (\d+)%/, unit: "Electro-Charged/Bloom/Lunar reaction DMG % at Ascendant Gleam (C6)", percent: true, reactions: AINO_C6_REACTIONS, ascendantGleam: true },
    ],
    duration: /For the next (\d+)s after using/,
    cd: { talent: "burst", label: "CD" },
  },
  // #358. Passive 1: "When Aloy receives the Coil effect from Frozen Wilds ... nearby party members' ATK is increased by
  // 8%. This effect lasts 10s": Coil comes from her Skill's bomblets, once per Skill (20s).
  Aloy: { from: "passive1", values: [{ kind: "atkPct", re: /nearby party members' ATK is increased by (\d+)%/, unit: "ATK % (Coil)", percent: true }], duration: /lasts (\d+)s/, cd: { talent: "skill", label: "CD" } },
  Alyosha: { talent: "skill", values: [{ kind: "atkPct", label: "Hunter's Precision ATK Bonus", unit: "ATK %" }], duration: "Hunter's Precision Duration", cd: "CD" },
  // C6 (#106): "During the duration of Stormbreaker, the Electro RES of surrounding opponents is decreased by 15%".
  Beidou: {
    from: "c6",
    constellation: 6,
    burst: true,
    values: [{ kind: "resShred", re: /Electro RES of surrounding opponents is decreased by (\d+)%/, unit: "Electro RES (C6)", percent: true, elements: ["Electro"] }],
    table: "burst",
    duration: "Duration",
    cd: { talent: "burst", label: "CD" },
  },
  // C1 (#451): "Fantastic Voyage's ATK increase no longer has an HP restriction, and gains an additional 20% of Bennett's
  // Base ATK": a second ATK-from-base buff on the same field (the HP restriction isn't modeled, so that part is nothing).
  Bennett: {
    talent: "burst",
    values: [{ kind: "atkFromBase", label: "ATK Bonus Ratio", unit: "of Bennett's base ATK" }],
    duration: "Duration",
    cd: "CD",
    also: [
      {
        from: "c1",
        constellation: 1,
        burst: true,
        values: [{ kind: "atkFromBase", re: /additional (\d+)% of Bennett's Base ATK/, unit: "of Bennett's base ATK (C1)", percent: true }],
        table: "burst",
        duration: "Duration",
        cd: { talent: "burst", label: "CD" },
      },
    ],
  },
  // #481: Prayer of the Crimson Crown, "Characters deal increased Elemental DMG with their Normal Attacks" (not Physical:
  // elementalOnly), and her passive 2 Celestial Dome of Sand, "0.5% increased DMG ... for every 1,000 points of
  // Candace's Max HP when they deal Elemental DMG with their Normal Attacks", for the Burst's duration. Its Hydro
  // Infusion for Sword, Claymore and Polearm is `infusion` (damage.ts teammateInfusion).
  Candace: {
    talent: "burst",
    values: [{ kind: "dmgBonus", label: "DMG Bonus", unit: "Normal Attack DMG %", appliesTo: ["normal"], elementalOnly: true }],
    duration: "Duration",
    cd: "CD",
    infusion: { element: "Hydro", re: /Sword, Claymore, and Polearm-wielding characters under this effect will obtain a Hydro Infusion/ },
    also: [
      {
        from: "passive2",
        burst: true,
        table: "burst",
        values: [
          {
            kind: "dmgBonusPerHp",
            re: /deal ([\d.]+)% increased DMG to opponents for every 1,000 points of Candace's Max HP/,
            percent: true,
            scale: 0.001,
            unit: "Normal Attack DMG % per point of Candace's Max HP (Celestial Dome of Sand)",
            appliesTo: ["normal"],
            elementalOnly: true,
          },
        ],
        duration: "Duration",
        cd: { talent: "burst", label: "CD" },
      },
    ],
  },
  // #358. Passive 1: "Sword, Claymore, or Polearm-wielding characters within the field ... have their Normal ATK SPD
  // increased by 8%" while the field lasts; passive 2: when it disappears, a blade hits and "Opponents hit by this blade
  // will have their Cryo RES decreased by 10% for 8s".
  // #482: his Skill's field infuses "all Sword, Claymore and Polearm-wielding characters' weapons" with Cryo while it
  // lasts (Field Duration per CD), like Candace's Hydro (damage.ts teammateInfusion).
  Chongyun: {
    from: "passive1",
    values: [{ kind: "atkSpd", re: /Normal ATK SPD increased by (\d+)%/, unit: "Normal ATK SPD % (Sword, Claymore, Polearm)", percent: true, weapons: ["Sword", "Claymore", "Polearm"] }],
    table: "skill",
    duration: "Field Duration",
    cd: { talent: "skill", label: "CD" },
    infusion: { element: "Cryo", talent: "skill", re: /all Sword, Claymore and Polearm-wielding characters' weapons will be infused with Cryo/, duration: "Field Duration", cd: "CD" },
    also: [
      {
        from: "passive2",
        values: [{ kind: "resShred", re: /Cryo RES decreased by (\d+)%/, unit: "Cryo RES (after the field)", percent: true, elements: ["Cryo"] }],
        duration: /decreased by \d+% for (\d+)s/,
        cd: { talent: "skill", label: "CD" },
      },
    ],
  },
  // C6 (#450): "For 8s after characters in the Lunar Domain trigger a Lunar reaction, based on the elements involved in the
  // reaction, the CRIT DMG of the corresponding Elemental DMG done by all party members is increased by 80%. The CRIT
  // DMG-increasing effects for the same Elemental Type do not stack": while her Lunar Domain is out, for the elements of
  // the carry's Lunar reaction (Lunar-Charged: Electro and Hydro; Lunar-Bloom: Dendro and Hydro; Lunar-Crystallize: Geo
  // and Hydro). Its "elevated by 7%" (in C2 too) is a multiplier the model doesn't have: left out until sourced. Her C2's
  // ATK, EM or DEF from her Max HP waits for a Gravity Interference rate.
  Columbina: {
    talent: "burst",
    values: [{ kind: "reactionBonus", label: "Lunar Reaction DMG Bonus", unit: "Lunar reaction DMG %", reactions: ["lunar-charged", "lunar-bloom", "lunar-crystallize"] }],
    duration: "Lunar Domain Duration",
    cd: "CD",
    also: [
      ...[
        ["lunar-charged", ["Electro", "Hydro"]],
        ["lunar-bloom", ["Dendro", "Hydro"]],
        ["lunar-crystallize", ["Geo", "Hydro"]],
      ].map(([reaction, elements]) => ({
        from: "c6",
        constellation: 6,
        burst: true,
        values: [{ kind: "critDmg", re: /done by all party members is increased by (\d+)%/, unit: `CRIT DMG on ${elements.join("/")} DMG with ${reaction} (C6)`, percent: true, elements, carryReactions: [reaction] }],
        table: "burst",
        duration: "Lunar Domain Duration",
        cd: { talent: "burst", label: "CD" },
      })),
    ],
  },
  Faruzan: {
    talent: "burst",
    values: [
      { kind: "dmgBonus", label: "Anemo DMG Bonus", unit: "Anemo DMG %", elements: ["Anemo"] },
      { kind: "resShred", label: "Anemo RES Decrease", unit: "Anemo RES", elements: ["Anemo"] },
    ],
    duration: "Duration",
    cd: "CD",
    // C6 (#106): "Characters affected by The Wind's Secret Ways' Prayerful Wind's Benefit have 40% increased CRIT DMG
    // when they deal Anemo DMG": while her Burst's buff is up. Its Pressurized Collapse on the active character's hits
    // is left out (its shred is the Burst's, already counted).
    also: [
      // Passive 2, Hurricane Guard (#482): Anemo hits of a character with her Burst's buff deal more "based on 32% of
      // Faruzan's Base ATK", "once every 0.8s": at most 15 hits in its 12s (her Burst's Duration over 0.8s). Estimate: the
      // carry lands an Anemo hit in every 0.8s window, up to their own hit count.
      {
        from: "passive2",
        burst: true,
        values: [{ kind: "flatDmgFromBaseAtk", re: /based on (\d+)% of Faruzan's Base ATK/, unit: "of Faruzan's base ATK as flat Anemo DMG, once per 0.8s (Hurricane Guard)", percent: true, elements: ["Anemo"], stacks: 15 }],
        table: "burst",
        duration: "Duration",
        cd: { talent: "burst", label: "CD" },
      },
      {
        from: "c6",
        constellation: 6,
        burst: true,
        values: [{ kind: "critDmg", re: /have (\d+)% increased CRIT DMG when they deal Anemo DMG/, unit: "CRIT DMG on Anemo DMG (C6)", percent: true, elements: ["Anemo"] }],
        table: "burst",
        duration: "Duration",
        cd: { talent: "burst", label: "CD" },
      },
    ],
  },
  // #358. Passive 1, Dragon of White Flame: "After nearby party members trigger Burning, Overloaded, Pyro Swirl, or Pyro
  // Crystallize reactions ... that opponent's Pyro RES, and the RES for the corresponding Element involved in the
  // reaction, are decreased by 20% for 6s", while the dragon is out. Estimates: the carry triggers one of them, Pyro RES
  // only (the other element's left out), and the White Flame form (Dark Decay's is for Vaporize and Melt teams, #316).
  Durin: {
    from: "passive1",
    values: [{ kind: "resShred", re: /are decreased by (\d+)% for/, unit: "Pyro RES (White Flame)", percent: true, elements: ["Pyro"], carryReactions: ["burning", "overloaded", "swirl", "crystallize"] }],
    table: "burst",
    duration: "Dragon of White Flame Duration",
    cd: { talent: "burst", label: "CD" },
    burst: true,
    // C1 (#450), Principle of Purity (his White Flame Burst): "All other nearby party members gain 20 stacks of Cycle of
    // Enlightenment lasting 20s. When nearby active characters deal [...] DMG, 1 stack [...] will be consumed to increase
    // the DMG dealt by 60% of Durin's ATK": in the teams the White Flame shred above reads (estimate, as there). Its
    // Darkness form adds to his own Burst, which his damage model doesn't read yet. C2: "after nearby party members
    // trigger Vaporize, Melt, Burning, Overloaded, Pyro Swirl, or Pyro Crystallize reactions [...] all nearby party
    // members gain a 50% increase to their Pyro DMG and to the corresponding elemental DMG", 6 s per trigger for 20 s
    // after his Burst: Pyro only (the other element's left out, as above).
    also: [
      {
        from: "c1",
        constellation: 1,
        burst: true,
        values: [{ kind: "flatDmgFromAtk", re: /increase the DMG dealt by (\d+)% of Durin's ATK/, unit: "of Durin's ATK as flat DMG, 20 hits per Burst (C1, White Flame)", percent: true, stacks: 20, carryReactions: ["burning", "overloaded", "swirl", "crystallize"] }],
        duration: /lasting (\d+)s/,
        cd: { talent: "burst", label: "CD" },
      },
      {
        from: "c2",
        constellation: 2,
        burst: true,
        values: [{ kind: "dmgBonus", re: /gain a (\d+)% increase to their Pyro DMG/, unit: "Pyro DMG % after Pyro reactions (C2)", percent: true, elements: ["Pyro"], carryReactions: DURIN_C2_REACTIONS }],
        duration: /For (\d+)s after Durin uses/,
        cd: { talent: "burst", label: "CD" },
      },
    ],
  },
  // #358. Hold Skill: "If Grimheart stacks are consumed, surrounding opponents will have their Physical RES and Cryo RES
  // decreased" (her table's Cryo RES Decrease for its RES Decrease Duration, per Hold CD; Physical waits for #206). In
  // her own damage when she carries (CARRIES Eula); this is for her teammates.
  Eula: { talent: "skill", values: [{ kind: "resShred", label: "Cryo RES Decrease", unit: "Cryo RES (Hold Skill)", elements: ["Cryo"] }], duration: "RES Decrease Duration", cd: "Hold CD" },
  Furina: {
    talent: "burst",
    values: [{ kind: "dmgBonus", label: "Fanfare to DMG Increase Conversion Ratio", times: "Maximum Fanfare", unit: "DMG % at max Fanfare", condition: "fanfare" }],
    // Fanfare comes from party HP changes; her Salon Members only drain characters above this HP (#90).
    fanfare: { max: "Maximum Fanfare", drainFloor: { from: "combat2", re: /character\(s\) with more than (\d+)% HP/ } },
    duration: "Duration",
    cd: "CD",
  },
  // #470. The War Banner's buffs by Geo characters in the party: "1 Geo character: Adds "Standing Firm" - DEF Bonus. · 2
  // Geo characters: Adds "Impregnable" - Increased resistance to interruption. · 3 Geo characters: Adds "Crunch" - Geo
  // DMG Bonus." Crunch only from 3 Geo members (`steps.from`). Standing Firm's DEF is for any active character, not
  // only Geo ones: in the carry's damage when their hits scale on DEF (#470).
  Gorou: {
    talent: "skill",
    values: [
      { kind: "dmgBonus", label: "Geo DMG Bonus", unit: "Geo DMG % (Crunch: 3+ Geo members)", elements: ["Geo"], steps: { count: "members", of: ["Geo"], from: 3 } },
      { kind: "defFlat", label: "DEF Increase", unit: "flat DEF (Standing Firm)" },
    ],
    duration: "Duration",
    cd: "CD",
    // C6 (#450): "For 12s after using Inuzaka All-Round Defense or Juuga: Forward Unto Victory, increases the CRIT DMG of
    // all nearby party members' Geo DMG based on the buff level of the skill's field": Standing Firm, Impregnable and
    // Crunch are the field's levels with 1, 2 and 3+ Geo members. 12 s per Skill (10 s CD): always up.
    also: [
      {
        from: "c6",
        constellation: 6,
        values: [
          {
            kind: "critDmg",
            re: /"Standing Firm": \+(\d+)% · "Impregnable": \+(\d+)% · "Crunch": \+(\d+)%/,
            unit: "CRIT DMG on Geo DMG by Geo members (1-3) (C6)",
            percent: true,
            elements: ["Geo"],
            steps: { count: "members", of: ["Geo"] },
          },
        ],
        duration: /For (\d+)s after using/,
        cd: { talent: "skill", label: "CD" },
      },
      // Passive 1 (#482): "After using Juuga: Forward Unto Victory, all nearby party members' DEF is increased by 25% for
      // 12s", per Burst.
      {
        from: "passive1",
        burst: true,
        values: [{ kind: "defPct", re: /DEF is increased by (\d+)% for/, unit: "DEF % (after his Burst)", percent: true }],
        duration: /for (\d+)s/,
        cd: { talent: "burst", label: "CD" },
      },
    ],
  },
  Iansan: { talent: "burst", values: [{ kind: "atkFlat", label: "Max ATK Bonus", unit: "flat ATK (max)" }], duration: "Duration", cd: "CD" },
  // Nightingale's Song (#186): 21 stacks per Burst, one used per Geo hit of the active character, each adding a share of
  // Illuga's EM: "Geo DMG Bonus", or on a hit that is Lunar-Crystallize DMG the "Lunar-Crystallize Reaction DMG Bonus"
  // (Genshin Impact Wiki, Shadowless Reflection, fetched 2026-10-20: Utility "Lunar-Crystallize Additive Base DMG
  // Bonus"). Passive 2 adds to both by the party's Hydro and Geo members (`plus`, read at the team's count; the text's
  // "characters in the party" is read as counting Illuga, like Escoffier's). Geo Constructs' extra stacks: not counted.
  Illuga: {
    talent: "burst",
    values: [
      {
        kind: "flatDmgFromEm",
        label: "Geo DMG Bonus",
        unit: "of Illuga's EM as flat Geo DMG (not on Lunar-Crystallize hits)",
        elements: ["Geo"],
        plus: { from: "passive2", re: /DMG is equal to (\d+)%\/(\d+)%\/(\d+)% of Illuga's Elemental Mastery\. If/, steps: { count: "members", of: ["Hydro", "Geo"] } },
      },
      {
        kind: "lunarAdditiveFromEm",
        label: "Lunar-Crystallize Reaction DMG Bonus",
        unit: "of Illuga's EM as Additive Base DMG on the active character's direct Lunar-Crystallize hits",
        elements: ["Geo"],
        lunar: "lunar-crystallize",
        plus: { from: "passive2", re: /Lunar-Crystallize reaction, increase in DMG is equal to (\d+)%\/(\d+)%\/(\d+)%/, steps: { count: "members", of: ["Hydro", "Geo"] } },
      },
    ],
    stacks: "Nightingale's Song Stacks Gained from Elemental Burst",
    duration: "Duration",
    cd: "CD",
    // Passive 1, Lightkeeper's Oath: "For Geo DMG dealt to opponents, CRIT Rate increases by 5% and CRIT DMG increases
    // by 10%" for 20s after his Skill or Burst. Its CRIT DMG isn't counted: team buffs have no CRIT DMG yet.
    also: [
      {
        from: "passive1",
        values: [{ kind: "critRate", re: /CRIT Rate increases by (\d+)%/, unit: "CRIT Rate on Geo DMG", percent: true, elements: ["Geo"] }],
        duration: /Lightkeeper's Oath effect for (\d+)s/,
        cd: { talent: "burst", label: "CD" },
      },
    ],
  },
  // #358. Passive 2: "Celestial Shower grants a 20% Cryo DMG Bonus to active party members in the AoE", while it lasts.
  Ganyu: {
    from: "passive2",
    values: [{ kind: "dmgBonus", re: /grants a (\d+)% Cryo DMG Bonus/, unit: "Cryo DMG % (Celestial Shower)", percent: true, elements: ["Cryo"] }],
    table: "burst",
    duration: "Duration",
    cd: { talent: "burst", label: "CD" },
    burst: true,
  },
  // #358. Passive 2: when a robot "triggers healing on an active team member, if that character's HP is above 70%, their
  // Elemental Mastery will be increased by 100 for 6s": while his robots are out (estimate: his heals keep the active
  // character above 70%).
  Jahoda: {
    from: "passive2",
    values: [{ kind: "em", re: /Elemental Mastery will be increased by (\d+)/, unit: "EM (robot heals above 70% HP)" }],
    table: "burst",
    duration: "Purrsonal Coordinated Assistance Robot Duration",
    cd: { talent: "burst", label: "CD" },
    burst: true,
  },
  // #358. Burst: Bloomwater Blades rain down "increasing the Normal Attack DMG of characters within".
  "Kamisato Ayato": { talent: "burst", values: [{ kind: "dmgBonus", label: "Normal Attack DMG Bonus", unit: "Normal Attack DMG %", appliesTo: ["normal"] }], duration: "Duration", cd: "CD" },
  "Kujou Sara": { talent: "skill", values: [{ kind: "atkFromBase", label: "ATK Bonus Ratio", unit: "of Sara's base ATK" }], duration: "ATK Bonus Duration", cd: "CD" },
  Lauma: {
    talent: "burst",
    values: [
      { kind: "flatDmgFromEm", label: "Bloom, Hyperbloom, and Burgeon DMG Increase", unit: "of Lauma's EM as flat Bloom-type DMG", reactions: ["bloom", "hyperbloom", "burgeon"] },
      { kind: "flatDmgFromEm", label: "Lunar-Bloom DMG Increase", unit: "of Lauma's EM as flat Lunar-Bloom DMG", reactions: ["lunar-bloom"] },
    ],
    duration: "Pale Hymn Duration",
    cd: "CD",
    // #482: "when Lauma's Elemental Skill or attacks from Frostgrove Sanctuary hit an opponent, that opponent's Dendro RES
    // and Hydro RES will be decreased for 10s": the Sanctuary attacks every 2s while it lasts, so the shred is up for its
    // duration per Skill CD.
    also: [
      {
        talent: "skill",
        values: [{ kind: "resShred", label: "Elemental RES Decrease", unit: "Dendro/Hydro RES (Frostgrove Sanctuary)", elements: ["Dendro", "Hydro"] }],
        duration: "Frostgrove Sanctuary Duration",
        cd: "CD",
      },
      // Passive 1 at Nascent Gleam (#482): for 20s after her Skill (12s CD: always up), "Bloom, Hyperbloom, and Burgeon DMG
      // dealt by all nearby party members can score CRIT Hits, with CRIT Rate fixed at 15%, and CRIT DMG fixed at 100%".
      // At Ascendant Gleam her Lunar-Bloom CRIT replaces it ("cannot stack").
      {
        from: "passive1",
        values: [
          { kind: "critRate", re: /CRIT Rate fixed at (\d+)%/, unit: "Bloom/Hyperbloom/Burgeon CRIT Rate (Nascent Gleam)", percent: true, reactions: ["bloom", "hyperbloom", "burgeon"], nascentOnly: true },
          { kind: "critDmg", re: /CRIT DMG fixed at (\d+)%/, unit: "Bloom/Hyperbloom/Burgeon CRIT DMG (Nascent Gleam)", percent: true, reactions: ["bloom", "hyperbloom", "burgeon"], nascentOnly: true },
        ],
        table: "skill",
        duration: /For the next (\d+)s after Lauma uses/,
        cd: { talent: "skill", label: "CD" },
      },
    ],
  },
  Mika: { talent: "skill", values: [{ kind: "atkSpd", label: "ATK SPD Bonus", unit: "ATK SPD %", appliesTo: ["normal"] }], duration: "Soulwind Duration", cd: "CD" },
  Mona: { talent: "burst", values: [{ kind: "dmgBonus", label: "DMG Bonus", unit: "DMG % while Omen lasts" }], duration: "Omen Duration", cd: "CD" },
  Nicole: {
    talent: "skill",
    values: [
      { kind: "atkFromAtk", label: "Grace of Kenosis ATK Bonus Ratio", cap: "Grace of Kenosis Max ATK Bonus", unit: "of Nicole's ATK as flat ATK (capped)" },
    ],
    duration: "Grace of Kenosis Duration",
    cd: "CD",
    // C2 (#450): "Grace of Kenosis increases ATK by an additional 300 [...], while Guidance of Theosis decreases nearby
    // opponents' Elemental RES based on the corresponding character's Elemental Type by 25%". Guidance comes to the
    // active character after 3 s on field (passive 1): the carry, most of the rotation. C4: Guidance's Pathfinder's
    // Blessing, "increased by 70% of Nicole's ATK", 8 hits per 20 s, once per 16 s per character.
    also: [
      {
        from: "c2",
        constellation: 2,
        values: [
          { kind: "atkFlat", re: /increases ATK by an additional (\d+)/, unit: "flat ATK (C2)" },
          { kind: "resShred", re: /Elemental Type by (\d+)%/, unit: "RES of the carry's element (Guidance of Theosis, C2)", percent: true, carryElement: true },
        ],
        table: "skill",
        duration: "Grace of Kenosis Duration",
        cd: { talent: "skill", label: "CD" },
      },
      {
        from: "c4",
        constellation: 4,
        values: [{ kind: "flatDmgFromAtk", re: /increased by (\d+)% of Nicole's ATK/, unit: "of Nicole's ATK as flat DMG, 8 hits per Skill (C4)", percent: true, stacks: 8 }],
        duration: /effect for (\d+)s/,
        cd: { talent: "skill", label: "CD" },
      },
    ],
  },
  // Icy Quill ends "after being triggered a certain number of times" (#482): its Press Trigger Quota, used by the
  // carry's Cryo Normal, Charged, Plunging, Skill and Burst hits, refilled with each Press (stacksOnTypes, as Yun Jin's).
  // Estimate: Press (5 quills, 10s, 10s CD) rather than Hold (7, 15s, 15s CD); no guide says which (web search
  // 2026-12-10).
  Shenhe: {
    talent: "skill",
    values: [{ kind: "flatDmgFromAtk", label: "DMG Bonus", unit: "of Shenhe's ATK as flat Cryo DMG, Press Trigger Quota per Skill", elements: ["Cryo"], stacksOnTypes: ["normal", "charged", "plunge", "skill", "burst"] }],
    duration: "Press/Hold Duration",
    cd: "Press CD",
    stacks: "Press/Hold Trigger Quota",
    // Her Burst field "decreases the Cryo RES and Physical RES of opponents within it" (#177); Physical isn't scored.
    // Passive 1 (#482): "An active character within the field created by Divine Maiden's Deliverance gains 15% Cryo DMG
    // Bonus", while the field lasts.
    also: [
      { talent: "burst", values: [{ kind: "resShred", label: "RES Decrease", unit: "Cryo RES", elements: ["Cryo"] }], duration: "Duration", cd: "CD" },
      {
        from: "passive1",
        burst: true,
        values: [{ kind: "dmgBonus", re: /gains (\d+)% Cryo DMG Bonus/, unit: "Cryo DMG % (in her Burst field)", percent: true, elements: ["Cryo"] }],
        table: "burst",
        duration: "Duration",
        cd: { talent: "burst", label: "CD" },
      },
    ],
  },
  // Offensive Directive (#458): his special Charged Attack gives 15 stacks for 18s (Normal Attack table). Wiki tooltip
  // (in-game text, fetched 2026-11-16, comment on #458): "In the Radiance: Stellar-Conduct state: When a nearby active
  // character in the party deals Electro DMG considered Stellar-Conduct reaction DMG [...] 1 stack of Offensive Directive
  // is consumed"; not in Radiance, any of their Electro DMG does. So in Radiance (his passive 3: in a Polestar Field,
  // read as the team triggering Stellar-Conduct) it is Additive Base DMG on the active character's direct
  // Stellar-Conduct Electro hits ("Stellar-Conduct DMG Bonus", ATK), the stacks shared among those hits alone; outside
  // it, flat Electro DMG ("Electro DMG Bonus", ATK) on their Electro hits, like Shenhe's quills. Passive 2 adds 0.9% /
  // 0.3% of his ATK per Impact Momentum his Charged Attack spends: 100 (estimate: the cap, #458 research; his Skill's 40
  // plus up to 80 from passive 1 while his Burst's shells fall and the Electro carry attacks). One Charged Attack per
  // Skill (genshin-build.com, from prydwen.gg: "Skill and special Charged Attack"), so the stacks come back with it.
  Valeriy: {
    talent: "normal",
    values: [
      {
        kind: "lunarAdditiveFromAtk",
        label: "Stellar-Conduct DMG Bonus",
        add: { from: "passive2", re: /In the Radiance: Stellar-Conduct state: Each point of Impact Momentum consumed increases this DMG Bonus by an amount equal to ([\d.]+)%/, times: 100, note: "Impact Momentum spent, estimate" },
        unit: "of Valeriy's ATK as Additive Base DMG on the active character's direct Stellar-Conduct Electro hits (in Radiance)",
        elements: ["Electro"],
        lunar: "stellar-conduct",
        carryReactions: ["stellar-conduct"],
        stacksOnLunar: true,
      },
      {
        kind: "flatDmgFromAtk",
        label: "Electro DMG Bonus",
        add: { from: "passive2", re: /Not in the Radiance: Stellar-Conduct state: Each point of Impact Momentum consumed increases this DMG Bonus by an amount equal to ([\d.]+)%/, times: 100, note: "Impact Momentum spent, estimate" },
        unit: "of Valeriy's ATK as flat Electro DMG (not in Radiance)",
        elements: ["Electro"],
        notCarryReactions: ["stellar-conduct"],
      },
    ],
    stacks: "Offensive Directive Stacks",
    duration: "Offensive Directive Duration",
    cd: { talent: "skill", label: "CD" },
  },
  Vodyanitsa: { talent: "skill", values: [{ kind: "resShred", label: "Hydro/Cryo RES Reduction", unit: "Hydro/Cryo RES", elements: ["Hydro", "Cryo"] }], duration: "RES Reduction Duration", cd: "Skill CD" },
  // Geo plus party Pyro/Hydro/Cryo/Electro (#337), her skill text: "The initial recorded Source Sample within each Sampler
  // will be Geo, and for each party member who is Pyro/Hydro/Cryo/Electro, 1 Geo Sample will change to that
  // corresponding Element." A Geo member takes a party slot, so one Geo sample is always left: exact for any member.
  Xilonen: {
    talent: "skill",
    values: [
      { kind: "resShred", label: "Elemental RES Decrease", unit: "Geo RES and party Pyro/Hydro/Cryo/Electro RES", elements: ["Geo", "Pyro", "Hydro", "Cryo", "Electro"] },
    ],
    duration: "Source Sample Activation Duration",
    cd: "CD",
  },
  // #481: her passive 2 Breaking Conventions adds "2.5%/5%/7.5%/11.5% of Yun Jin's DEF when the party contains characters
  // of 1/2/3/4 Elemental Types" (plus, by element types), and Flying Cloud Flag Formation ends after its "Trigger Quota"
  // of Normal Attack hits (stacks, used by the carry's Normal Attack hits only: stacksOnTypes).
  "Yun Jin": {
    talent: "burst",
    values: [
      {
        kind: "flatDmgFromDef",
        label: "DMG Increase",
        unit: "of Yun Jin's DEF as flat Normal Attack DMG",
        appliesTo: ["normal"],
        stacksOnTypes: ["normal"],
        plus: { from: "passive2", re: /further increased by ([\d.]+)%\/([\d.]+)%\/([\d.]+)%\/([\d.]+)% of Yun Jin's DEF/, steps: { count: "elementTypes" } },
      },
    ],
    duration: "Duration",
    cd: "CD",
    stacks: "Trigger Quota",
  },

  // His Burst triggers it (#186): only in the teams he Bursts in (ALBEDO_BURST_TEAMS).
  Albedo: { from: "passive2", values: [{ kind: "em", re: /Elemental Mastery of nearby party members by (\d+)/, unit: "EM", carryReactions: ALBEDO_BURST_TEAMS }], duration: /for (\d+)s/, cd: { talent: "burst", label: "CD" } },
  Baizhu: {
    from: "passive2",
    values: [
      { kind: "reactionBonus", re: /Burning, Bloom, Hyperbloom, and Burgeon reaction DMG dealt by these characters by (\d+)%/, unit: "Burning/Bloom-type DMG % per 1,000 of Baizhu's Max HP (up to 50,000)", percent: true, perHp: 1000, max: 1, reactions: ["burning", "bloom", "hyperbloom", "burgeon"] },
      { kind: "reactionBonus", re: /their Lunar-Bloom DMG by ([\d.]+)%/, unit: "Lunar-Bloom DMG % per 1,000 of Baizhu's Max HP (up to 50,000)", percent: true, perHp: 1000, max: 0.35, reactions: ["lunar-bloom"] },
      { kind: "reactionBonus", re: /provided by Aggravate and Spread by ([\d.]+)%/, unit: "Aggravate/Spread bonus % per 1,000 of Baizhu's Max HP (up to 50,000)", percent: true, perHp: 1000, max: 0.4, reactions: ["aggravate", "spread"] },
    ],
    duration: /lasts (\d+)s/,
  },
  Chevreuse: {
    from: "passive1",
    values: [{ kind: "resShred", re: /Pyro and Electro RES of the opponent\(s\) affected by this Overloaded reaction will be decreased by (\d+)%/, unit: "Pyro/Electro RES after Overloaded, only when every member is Pyro or Electro", percent: true, elements: ["Pyro", "Electro"], teamOnly: ["Pyro", "Electro"] }],
    duration: /decreased by \d+% for (\d+)s/,
    // Passive 2 (#482): "After Chevreuse fires an Overcharged Ball [...], nearby Pyro and Electro characters in the party
    // gain 1% increased ATK for every 1,000 Max HP Chevreuse has for 30s. ATK can be increased by up to 40% in this way."
    // The Ball comes from Overloaded, so in the same all-Pyro/Electro teams as passive 1; 30s per Skill CD: always up
    // (estimate: she fires a Ball every Skill).
    also: [
      {
        from: "passive2",
        values: [{ kind: "atkPct", re: /gain (\d+)% increased ATK for every 1,000 Max HP/, unit: "ATK % per 1,000 of Chevreuse's Max HP (up to 40%), Pyro/Electro carries in all-Pyro/Electro teams", percent: true, perHp: 1000, max: 0.4, elements: ["Pyro", "Electro"], teamOnly: ["Pyro", "Electro"] }],
        duration: /for (\d+)s\. ATK can be increased/,
        cd: { talent: "skill", label: "CD" },
      },
    ],
  },
  // C1 (#450): "When a nearby active character other than Citlali deals DMG [...] 1 stack of Stellar Blade will be consumed
  // to increase the DMG dealt by 200% of Citlali's Elemental Mastery", 10 stacks per Skill (the 3 more after Frozen or
  // Melt, once per 8 s, left out). C2: "other characters shielded by her Opal Shield, or who have Itzpapa following them,
  // gain 250 Elemental Mastery" (Itzpapa follows the active character), and her passive 1 shred is "additionally
  // decreased by 20%". C6: "each point Citlali possesses will grant all nearby party members a 1.5% Pyro and Hydro DMG
  // Bonus", up to 40 points from Itzpapa's Nightsoul: read at 30 (estimate: they build up over the Skill, as Fanfare).
  // All while Itzpapa is out (Itzpapa Duration per Skill CD).
  Citlali: {
    from: "passive1",
    values: [{ kind: "resShred", re: /Pyro and Hydro RES of opponents affected by that reaction decreases by (\d+)%/, unit: "Pyro/Hydro RES after Frozen or Melt", percent: true, elements: ["Pyro", "Hydro"] }],
    duration: /decreases by \d+% for (\d+)s/,
    also: [
      {
        from: "c1",
        constellation: 1,
        values: [{ kind: "flatDmgFromEm", re: /increase the DMG dealt by (\d+)% of Citlali's Elemental Mastery/, unit: "of Citlali's EM as flat DMG, 10 hits per Skill (C1)", percent: true, stacks: 10 }],
        table: "skill",
        duration: "Itzpapa Duration",
        cd: { talent: "skill", label: "CD" },
      },
      {
        from: "c2",
        constellation: 2,
        values: [
          { kind: "em", re: /who have Itzpapa following them, gain (\d+) Elemental Mastery/, unit: "EM for the active character (C2)" },
          { kind: "resShred", re: /Pyro and Hydro RES additionally decreased by (\d+)%/, unit: "Pyro/Hydro RES after Frozen or Melt (C2)", percent: true, elements: ["Pyro", "Hydro"] },
        ],
        table: "skill",
        duration: "Itzpapa Duration",
        cd: { talent: "skill", label: "CD" },
      },
      {
        from: "c6",
        constellation: 6,
        values: [{ kind: "dmgBonus", re: /a ([\d.]+)% Pyro and Hydro DMG Bonus/, unit: "Pyro/Hydro DMG % at 30 of 40 Cifra points (C6, estimate)", percent: true, scale: 30, elements: ["Pyro", "Hydro"] }],
        table: "skill",
        duration: "Itzpapa Duration",
        cd: { talent: "skill", label: "CD" },
      },
    ],
  },
  Dahlia: { from: "passive2", values: [{ kind: "atkSpd", re: /up to a maximum of (\d+)%/, unit: "ATK SPD % (max, HP-based)", percent: true, appliesTo: ["normal"] }] },
  // C1 (#450): "When 4 party members are Hydro or Cryo, all nearby party members will have their Cryo DMG CRIT DMG
  // increased by 60% for 15s after Escoffier uses her Elemental Skill [...] or Elemental Burst": 15 s per Skill (15 s
  // Press CD). C2: "When nearby active characters apart from Escoffier deal Cryo DMG [...] they will expend 1 Cold Dish
  // stack to increase their DMG dealt by 240% of Escoffier's ATK", 5 stacks per Cold Storage Mode (her Skill).
  Escoffier: {
    from: "passive2",
    values: [{ kind: "resShred", re: /by (\d+)%\/(\d+)%\/(\d+)%\/(\d+)% for/, unit: "Hydro/Cryo RES by the number of Hydro or Cryo members (1-4)", percent: true, elements: ["Hydro", "Cryo"], steps: { count: "members", of: ["Hydro", "Cryo"] } }],
    duration: /% for (\d+)s/,
    also: [
      {
        from: "c1",
        constellation: 1,
        values: [{ kind: "critDmg", re: /Cryo DMG CRIT DMG increased by (\d+)%/, unit: "CRIT DMG on Cryo DMG, 4 Hydro/Cryo members (C1)", percent: true, elements: ["Cryo"], teamOnly: ["Hydro", "Cryo"] }],
        duration: /increased by \d+% for (\d+)s after/,
        cd: { talent: "skill", label: "Press CD" },
      },
      {
        from: "c2",
        constellation: 2,
        values: [{ kind: "flatDmgFromAtk", re: /by (\d+)% of Escoffier's ATK/, unit: "of Escoffier's ATK as flat Cryo DMG, 5 hits per Cold Storage Mode (C2)", percent: true, elements: ["Cryo"], stacks: 5 }],
        duration: /effect for (\d+)s/,
        cd: { talent: "skill", label: "Press CD" },
      },
    ],
  },
  Ineffa: { from: "passive2", values: [{ kind: "emFromAtk", re: /Elemental Mastery by (\d+)% of Ineffa's ATK/, unit: "of Ineffa's ATK as EM", percent: true }], duration: /for (\d+)s/, cd: { talent: "burst", label: "CD" } },
  "Kaedehara Kazuha": { from: "passive2", values: [{ kind: "dmgBonusPerEm", re: /a ([\d.]+)% Elemental DMG Bonus/, unit: "swirled-element DMG % per point of Kazuha's EM", percent: true }], duration: /for (\d+)s/ },
  // Painted Dome: "All Dendro Cores created by all your own party members through Bloom and Lunar-Bloom reactions will deal
  // additional DMG when they burst", while Kaveh stays on field (#256).
  Kaveh: {
    talent: "burst",
    values: [
      {
        kind: "reactionBonus",
        label: "Dendro Core Burst DMG Bonus",
        unit: "Dendro Core (Bloom) DMG % during Painted Dome",
        reactions: ["bloom"],
        whileOnField: true,
      },
    ],
    duration: "Duration",
    cd: "CD",
  },
  Linnea: {
    from: ["passive1", "passive2"],
    values: [
      { kind: "resShred", re: /Geo RES of opponents near Lumi will decrease by (\d+)%/, unit: "Geo RES", percent: true, elements: ["Geo"] },
      { kind: "emFromDef", re: /based on (\d+)% of Linnea's DEF/, unit: "of Linnea's DEF as EM", percent: true },
    ],
  },
  Lisa: { from: "passive2", values: [{ kind: "defShred", re: /DEF decreased by (\d+)%/, unit: "DEF", percent: true }], duration: /for (\d+)s/ },
  // C4 (#450): "When Nights of Formal Focus starts to fire off Shooting Stars, it will grant all nearby party members the
  // Dawn Star effect, causing their Normal and Charged Attack DMG to increase based on 5% of Layla's Max HP. Dawn Star
  // can last up to 3s and will be removed 0.05s after dealing Normal or Charged Attack DMG": one buffed hit per wave.
  // Waves: 1 Night Star every 1.5 s, firing at 4, so about 2 per 12 s shield (estimate; Skills cast under it add more).
  Layla: {
    from: "c4",
    constellation: 4,
    values: [
      {
        kind: "flatDmgFromHp",
        re: /based on (\d+)% of Layla's Max HP/,
        unit: "of Layla's Max HP as flat Normal/Charged Attack DMG, one hit per Shooting Star wave (C4)",
        percent: true,
        appliesTo: ["normal", "charged"],
        stacks: 2,
      },
    ],
    table: "skill",
    duration: "Shield Duration",
    cd: { talent: "skill", label: "CD" },
  },
  Lynette: { from: "passive1", values: [{ kind: "atkPct", re: /(\d+)%\/(\d+)%\/(\d+)%\/(\d+)% respectively/, unit: "ATK % by the number of element types (1-4)", percent: true, steps: { count: "elementTypes" } }], duration: /Within (\d+)s/, cd: { talent: "skill", label: "CD" } },
  Mavuika: { from: "passive2", values: [{ kind: "dmgBonus", re: /maximum increase obtainable this way is (\d+)%/, unit: "active character DMG % at 200 Fighting Spirit (0.2% per point)", percent: true, condition: "fightingSpirit" }], duration: /lasts (\d+)s/, cd: { talent: "burst", label: "CD" } },
  Nahida: { from: "passive1", values: [{ kind: "emFromTopEm", re: /increased by (\d+)% of the Elemental Mastery of the party member with the highest/, unit: "of the party's highest EM", percent: true }] },
  // Bountiful Cores (passive 1: an all-Dendro/Hydro team, Golden Chalice's Bounty for 30s per Skill) deal more with her
  // Max HP above 30,000 (passive 2); "Bountiful Core DMG is considered DMG dealt by Dendro Cores produced by Bloom" (#256).
  // Dreamdrifter raises the Swirl and Stellar Swirl DMG party members deal by Mizuki's EM (#235), while she is on field
  // (it ends when she leaves): 10s with passive 1's two 2.5s extensions (wiki Aisa Utamakura Pilgrimage notes: "up to 13
  // instances over 10 seconds with her Passive Talent 1 unlocked"), on her 15s Skill. Built for EM (the carry benchmark's).
  "Yumemizuki Mizuki": {
    talent: "skill",
    buildFor: { em: "built" },
    values: [
      { kind: "reactionBonus", label: "Elemental Mastery-Based Swirl DMG Increase", perEm: 100, reactions: ["swirl"], whileOnField: true, unit: "Swirl DMG % per 100 of Mizuki's EM" },
      { kind: "reactionBonus", label: "Elemental Mastery-Based Stellar Swirl DMG Increase", perEm: 100, reactions: ["stellar-swirl"], whileOnField: true, unit: "Stellar Swirl DMG % per 100 of Mizuki's EM" },
    ],
    duration: 10,
    cd: "CD",
    // C2: "When Yumemizuki Mizuki enters the Dreamdrifter state, every Elemental Mastery point she has will increase all
    // nearby party members' Pyro, Hydro, Cryo, and Electro DMG Bonuses by 0.04% until the Dreamdrifter state ends": her
    // teammates' hits while she's on field (PARTY_WIDE), not her own Anemo.
    also: [
      // C1: during Dreamdrifter, every 3.5s she marks nearby opponents for 3s; the next Swirl or Stellar Swirl by Anemo
      // DMG on one "deals DMG against this opponent increased by 1,100% and 550% of Mizuki's Elemental Mastery,
      // respectively", and clears the mark: one such Swirl per `every` seconds at most (score.ts transformativeLines).
      {
        from: "c1",
        constellation: 1,
        values: [
          { kind: "flatDmgFromEm", re: /increased by ([\d,]+)% and [\d,]+% of Mizuki/, unit: "of Mizuki's EM as flat DMG on one Swirl per 3.5s (C1)", percent: true, reactions: ["swirl"], whileOnField: true, every: /for 3s every ([\d.]+)s/ },
          { kind: "flatDmgFromEm", re: /increased by [\d,]+% and ([\d,]+)% of Mizuki/, unit: "of Mizuki's EM as flat DMG on one Stellar Swirl per 3.5s (C1)", percent: true, reactions: ["stellar-swirl"], whileOnField: true, every: /for 3s every ([\d.]+)s/ },
        ],
        duration: 10,
        cd: { talent: "skill", label: "CD" },
      },
      {
        from: "c2",
        constellation: 2,
        values: [{ kind: "dmgBonusPerEm", re: /DMG Bonuses by ([\d.]+)%/, unit: "Pyro/Hydro/Cryo/Electro DMG % per point of Mizuki's EM (C2)", percent: true, elements: ["Pyro", "Hydro", "Cryo", "Electro"], whileOnField: true }],
        duration: 10,
      },
      // C6 (#450): "While Yumemizuki Mizuki is in the Dreamdrifter state, Swirl reaction DMG dealt by nearby party members
      // can score CRIT Hits, with CRIT Rate fixed at 30%, and CRIT DMG fixed at 100%. Any Stellar Swirl reaction DMG dealt
      // by these characters will also have its CRIT Rate and CRIT DMG increased by 10% and 20%": reaction CRIT
      // (score.ts transformativeLines reads it, kit.ts reactionCritFor), while she's on field.
      {
        from: "c6",
        constellation: 6,
        values: [
          { kind: "critRate", re: /CRIT Rate fixed at (\d+)%/, unit: "Swirl CRIT Rate (C6)", percent: true, reactions: ["swirl"], whileOnField: true },
          { kind: "critDmg", re: /CRIT DMG fixed at (\d+)%/, unit: "Swirl CRIT DMG (C6)", percent: true, reactions: ["swirl"], whileOnField: true },
          { kind: "critRate", re: /CRIT Rate and CRIT DMG increased by (\d+)% and \d+%/, unit: "Stellar Swirl CRIT Rate (C6)", percent: true, reactions: ["stellar-swirl"], whileOnField: true },
          { kind: "critDmg", re: /CRIT Rate and CRIT DMG increased by \d+% and (\d+)%/, unit: "Stellar Swirl CRIT DMG (C6)", percent: true, reactions: ["stellar-swirl"], whileOnField: true },
        ],
        duration: 10,
        cd: { talent: "skill", label: "CD" },
      },
    ],
  },
  Nilou: {
    from: ["passive2", "passive1"],
    values: [
      {
        kind: "reactionBonus",
        re: /Bountiful Cores created by characters affected by Golden Chalice's Bounty to increase by (\d+)%/,
        unit: "Bountiful Core (Bloom) DMG % per 1,000 of Nilou's Max HP above 30,000, in an all-Dendro/Hydro team",
        percent: true,
        perHp: 1000,
        hpAbove: /Every 1,000 points of Nilou's Max HP above ([\d,]+)/,
        maxText: /achieved this way is (\d+)%/,
        reactions: ["bloom"],
        teamOnly: ["Dendro", "Hydro"],
      },
      // Golden Chalice's Bounty: the party is hit by Dendro attacks (its own Bountiful Cores) all through it.
      {
        kind: "em",
        re: /increase the Elemental Mastery of all nearby characters by (\d+)/,
        unit: "EM while hit by Dendro attacks, in an all-Dendro/Hydro team",
        teamOnly: ["Dendro", "Hydro"],
      },
    ],
  },
  // Rescue Essentials points = Nightsoul points the party holds, up to the max in the text (#76).
  Ifa: {
    from: "passive1",
    values: [
      { kind: "reactionBonus", re: /Swirl and Electro-Charged DMG dealt by nearby party members by ([\d.]+)%/, unit: "Swirl/Electro-Charged DMG % per Rescue Essentials point", percent: true, reactions: ["swirl", "electrocharged"], condition: "rescueEssentials" },
      { kind: "reactionBonus", re: /Lunar-Charged DMG dealt by ([\d.]+)%/, unit: "Lunar-Charged DMG % per Rescue Essentials point", percent: true, reactions: ["lunar-charged"], condition: "rescueEssentials" },
      { kind: "reactionBonus", re: /Stellar Swirl reaction DMG dealt by ([\d.]+)%/, unit: "Stellar Swirl DMG % per Rescue Essentials point", percent: true, reactions: ["stellar-swirl"], condition: "rescueEssentials" },
    ],
    points: { max: /Max (\d+) points/, own: { talent: "skill", label: "Nightsoul Point Limit" } },
  },
  // Tolling Rally: DMG per point of Prune's ATK above a threshold, up to a max (#76).
  Prune: {
    from: "passive2",
    values: [{ kind: "dmgBonusFromExcessAtk", re: /Every excess ATK point increases that instance of DMG by ([\d.]+)%/, unit: "DMG % per point of Prune's ATK above the threshold", percent: true }],
    excessAtk: { threshold: /ATK in excess of ([\d,]+)/, max: /up to a total of (\d+)% max/ },
    // Without a build: she is built for this buff (ATK above 2,000 is the whole point), not the generic benchmark.
    buildFor: { atk: 3000 },
    duration: /Tolling Rally effect for (\d+)s/,
  },
  // #358. Skill: party members with the Eye "will have their Elemental Burst DMG increased based on the Energy Cost of
  // the Elemental Burst": the table's 0.3% per Energy times the carry's Burst cost (perBurstCost), on Burst DMG.
  "Raiden Shogun": { talent: "skill", values: [{ kind: "dmgBonus", label: "Elemental Burst DMG Bonus", unit: "Burst DMG % per Energy of the carry's Burst", appliesTo: ["burst"], perBurstCost: true }], duration: "Duration", cd: "CD" },
  Rosaria: { from: "passive2", values: [{ kind: "critRate", re: /cannot exceed (\d+)%/, unit: "CRIT Rate % (max)", percent: true }], duration: /for (\d+)s/, cd: { talent: "burst", label: "CD" } },
  // #358. Passive 2: "After Shikanoin Heizou's Heartstopper Strike hits an opponent, increases all party members'
  // (excluding Shikanoin Heizou) Elemental Mastery by 80 for 10s", one Heartstopper Strike per Skill.
  "Shikanoin Heizou": { from: "passive2", values: [{ kind: "em", re: /Elemental Mastery by (\d+)/, unit: "EM (party, not him)" }], duration: /for (\d+)s/, cd: { talent: "skill", label: "CD" } },
  Sigewinne: { from: "passive1", values: [{ kind: "flatDmg", re: /increases the DMG by (\d+)/, unit: "flat Skill DMG per 1,000 Max HP above 30,000", appliesTo: ["skill"] }] },
  // C6 (#451): "If Forbidden Creation - Isomer 75 / Type II triggers an Elemental Absorption, all party members gain a 20%
  // Elemental DMG Bonus for the corresponding absorbed element during its duration": her Burst's duration and CD. Which
  // element it absorbs isn't modeled, so every Pyro, Hydro, Electro and Cryo hit gets it, as Kazuha's passive 2 (estimate).
  Sucrose: {
    from: "passive2",
    values: [{ kind: "emFromEm", re: /equal to (\d+)% of Sucrose's Elemental Mastery/, unit: "of Sucrose's EM as EM", percent: true }],
    duration: /for (\d+)s/,
    also: [
      // Passive 1 (#482): "When Sucrose triggers a Swirl or Stellar Swirl reaction, all characters in the party with the
      // matching element (excluding Sucrose) have their Elemental Mastery increased by 50 for 8s": she swirls the carry's
      // element. 8s per Skill swirl, every Skill CD (15s): 53% (Jessie, 2026-12-10: "always up" was too generous; her
      // Burst's swirls add some, left out: estimate, a lower bound).
      { from: "passive1", values: [{ kind: "em", re: /Elemental Mastery increased by (\d+) for/, unit: "EM for a Pyro/Hydro/Electro/Cryo carry (Swirl)", elements: ["Pyro", "Hydro", "Electro", "Cryo"] }], duration: /for (\d+)s/, table: "skill", cd: { talent: "skill", label: "CD" } },
      {
        from: "c6",
        constellation: 6,
        burst: true,
        values: [{ kind: "dmgBonus", re: /gain a (\d+)% Elemental DMG Bonus/, unit: "absorbed-element DMG % (C6)", percent: true, elements: ["Pyro", "Hydro", "Electro", "Cryo"] }],
        table: "burst",
        duration: "Duration",
        cd: { talent: "burst", label: "CD" },
      },
    ],
  },
  // C2 (#450), at Ascendant Gleam: "While Flins is on the field, after his Electro attacks hit an opponent, that
  // opponent's Electro RES will be decreased by 25% for 7s": while he carries, on every Electro hit, his own too.
  Flins: {
    from: "c2",
    constellation: 2,
    values: [{ kind: "resShred", re: /Electro RES will be decreased by (\d+)%/, unit: "Electro RES while he's on field, at Ascendant Gleam (C2)", percent: true, elements: ["Electro"], ascendantGleam: true, whileOnField: true, ownHits: true }],
  },
  // C2 (#450): "When in the Lunar Phase Shift mode, all nearby party members' Lunar-Crystallize Reaction DMG is increased
  // by 30%": her on-field mode, so while she's the carry, on her own Lunar-Crystallize hits too (`ownHits`: her damage
  // model has no constellations). Her Ascendant Gleam Stride upgrade is a change to her own hits: not here.
  Zibai: {
    from: "c2",
    constellation: 2,
    values: [{ kind: "reactionBonus", re: /Lunar-Crystallize Reaction DMG is increased by (\d+)%/, unit: "Lunar-Crystallize DMG % while she's on field (C2)", percent: true, reactions: ["lunar-crystallize"], whileOnField: true, ownHits: true }],
  },
  // Passive 1 (#482): "Lea Lotus Lamp will obtain one level of Overflowing Lotuslight every second it is on the field,
  // increasing the Elemental Mastery of active character(s) within its AoE by 6. Overflowing Lotuslight has a maximum of
  // 10 stacks." Over the lamp's 12s: 0, 1, ... 9 stacks, then 10 for 2s, 65/12 stacks on average (worked out here; the
  // carry taken as in its AoE throughout: estimate).
  "Traveler (Dendro)": {
    from: "passive1",
    burst: true,
    values: [{ kind: "em", re: /within its AoE by (\d+)/, scale: 65 / 12, unit: "EM (Lea Lotus Lamp, average stacks)" }],
    table: "burst",
    duration: "Lea Lotus Lamp Duration",
    cd: { talent: "burst", label: "CD" },
  },
  Xianyun: { from: "passive2", values: [{ kind: "flatDmgFromAtk", re: /increased by (\d+)% of Xianyun's ATK/, unit: "of Xianyun's ATK as flat Plunge DMG (max 9,000)", percent: true, appliesTo: ["plunge"], max: 9000 }] },
  Xinyan: { from: "passive2", values: [{ kind: "dmgBonus", re: /deal (\d+)% increased Physical DMG/, unit: "Physical DMG %", percent: true, physical: true }] },
  // C2 (#106): "Decreases the Hydro RES of opponents hit by sword rain attacks by 15% for 4s": while his Burst's swords
  // fall (estimate: its 15s; C2's +3s left out).
  Xingqiu: {
    from: "c2",
    constellation: 2,
    burst: true,
    values: [{ kind: "resShred", re: /Hydro RES of opponents hit by sword rain attacks by (\d+)%/, unit: "Hydro RES (C2)", percent: true, elements: ["Hydro"] }],
    table: "burst",
    duration: "Duration",
    cd: { talent: "burst", label: "CD" },
  },
  Yelan: { from: "passive2", values: [{ kind: "dmgBonus", re: /maximum increase to DMG dealt is (\d+)%/, unit: "active character DMG %, averaged over the ramp from 1% to the max", percent: true, scale: 0.5 }] },
  // #358. Passive 2: "Using Ryuukin Saxifrage causes nearby party members (not including Yoimiya) to gain a 10% ATK
  // increase for 15s"; the further 1% per Tricks of the Trouble-Maker stack is left out (estimate: low).
  Yoimiya: {
    from: "passive2",
    // Passive 2 (#482): "a further ATK Bonus [...] based on the number of [...] 'Tricks of the Trouble-Maker' stacks
    // Yoimiya possesses when using Ryuukin Saxifrage. Each stack increases this ATK Bonus by 1%." KQM's quick guide
    // (keqingmains.com/q/yoimiya-quickguide, fetched 2026-12-11) puts her Burst after her Skill combo in most sample
    // rotations ("Yoimiya E [combo] > Bennett E N1 > (Yoimiya Q)"), and passive 1's stacks "can last up to 3s after
    // Niwabi Fire-Dance ends" (KQM library): her E 3[N5] lands 21 hits, so she bursts at passive 1's cap of 10 (estimate).
    values: [
      { kind: "atkPct", re: /gain a (\d+)% ATK increase/, unit: "ATK % (party, not her)", percent: true },
      { kind: "atkPct", re: /Each stack increases this ATK Bonus by (\d+)%/, scale: 10, unit: "ATK % (party, not her) from 10 Tricks stacks", percent: true },
    ],
    duration: /ATK increase for (\d+)s/,
    cd: { talent: "burst", label: "CD" },
    burst: true,
  },
  Zhongli: { from: "combat2", values: [{ kind: "resShred", re: /Elemental RES and Physical RES of opponents in a small AoE by (\d+)%/, unit: "all RES", percent: true }], duration: "Shield Duration", cd: "Hold CD", table: "skill" },
};

// Buffs we know about but can't read a number for: the value isn't in the text genshin-db gives.
// (Ifa and Prune used to be here; their numbers come from data/kit-overrides.json since #75.)
// Buffers whose values aren't read yet: they score standard buffer points (score.ts) until a SPEC entry reads them.
const NO_VALUE = {
  // #358: passive 2 buffs "another nearby party member" who triggers a Cryo reaction "while in Masterstroke mode", his
  // own on-field state: not a buff he gives from off-field. His damage model is #356.
  Lohen: "his passive 2 ATK buff needs him on field in Masterstroke (#358); his damage model is #356",
};
// Base DMG converters (#358): their buff, a Base DMG bonus to the party's Lunar or Stellar reactions, is in team damage
// already (kit.json lunarBase, score.ts teammatesLunarBase), so no buffer points on top. Each needs a lunarBase entry.
const IN_LUNAR_BASE = ["Flins", "Mitya", "Nefer", "Odette", "Sandrone", "Vesna", "Zibai"];

const level = (params, key) => params[key]?.[TALENT_LEVEL - 1];

// Who a buff value can help: the carry's element, the talent its damage comes from (keyTalent), or a
// reaction it deals. Physical buffs never help an elemental carry.
const limits = (v) => ({
  ...(v.elements ? { elements: v.elements } : {}),
  ...(v.appliesTo ? { appliesTo: v.appliesTo } : {}),
  ...(v.reactions ? { reactions: v.reactions } : {}),
  ...(v.physical ? { physical: true } : {}),
  ...(v.condition ? { condition: v.condition } : {}),
  ...(v.teamOnly ? { teamOnly: v.teamOnly } : {}),
  ...(v.carryReactions ? { carryReactions: v.carryReactions } : {}),
  ...(v.notCarryReactions ? { notCarryReactions: v.notCarryReactions } : {}),
  ...(v.stacksOnLunar ? { stacksOnLunar: true } : {}),
  ...(v.stacksOnTypes ? { stacksOnTypes: v.stacksOnTypes } : {}),
  ...(v.elementalOnly ? { elementalOnly: true } : {}),
  ...(v.whileOnField ? { whileOnField: true } : {}),
  ...(v.perEm ? { perEm: v.perEm } : {}),
  ...(v.weapons ? { weapons: v.weapons } : {}),
  ...(v.perBurstCost ? { perBurstCost: true } : {}),
  ...(v.ascendantGleam ? { ascendantGleam: true } : {}),
  ...(v.nascentOnly ? { nascentOnly: true } : {}), // only below Ascendant Gleam (Lauma's passive 1, #482)
  ...(v.carryElement ? { carryElement: true } : {}), // only the carry's element (Nicole's C2 Guidance shred, #450)
  ...(v.ownHits ? { ownHits: true } : {}), // also on their own hits when they carry (Zibai's C2, #450) // only at Ascendant Gleam (Aino's C6, #450)
  ...(v.stacks ? { stacks: v.stacks } : {}), // a text value's uses per cd, one per hit (Layla's C4 Dawn Star, #450)
});

// Reads a table label's first parameter at TALENT_LEVEL.
function tableValue(attrs, label, id) {
  const entry = attrs.labels.find((l) => l.split("|")[0].trim() === label);
  if (!entry) throw new Error(`${id}: no talent label "${label}" (labels: ${attrs.labels.join("; ")})`);
  const key = entry.match(/\{(param\d+)/)?.[1];
  const value = key ? level(attrs.parameters, key) : undefined;
  if (value === undefined) throw new Error(`${id}: label "${label}" has no level ${TALENT_LEVEL} value`);
  return value;
}

const round = (n) => (n === null || n === undefined ? n : Math.round(n * 1e6) / 1e6); // 6 places: Prune is 0.025% per ATK point
const uptime = (duration, cd) => (duration && cd ? round(Math.min(1, duration / cd)) : null);

// Passive buffs that only come from the Burst (#207): their text names it (checked below), so a starved Burst funds
// them for the same share of rotations as its damage (energy.ts). Not here: buffs from the Skill too (Sucrose,
// Escoffier), from the Skill alone (Nilou, Sigewinne, Xinyan, Citlali) or from reactions (Kazuha).
const BURST_PASSIVES = {
  Albedo: "passive2", // "Using Rite of Progeniture: Tectonic Tide increases the Elemental Mastery"
  Dahlia: "passive2", // "the Favonian Favor effect of the Elemental Burst"
  Ineffa: "passive2", // "When using the Elemental Burst"
  Lisa: "passive2", // "Opponents hit by Lightning Rose"
  Lynette: "passive1", // "Within 10s after using Magic Trick: Astonishing Shift"
  Mavuika: "passive2", // "After using her Elemental Burst"
  Nahida: "passive1", // "When unleashing Illusory Heart"
  Rosaria: "passive2", // "Casting Rites of Termination"
  Xianyun: "passive2", // "the Starwicker created by Stars Gather at Dusk"
  Yelan: "passive2", // "So long as an Exquisite Throw is in play" (Depth-Clarion Dice)
};
// Whether a buff from this talent needs the Burst: the Burst itself, or a passive above whose text names it.
function fromBurst(id, from, talents) {
  if (from === "burst") return true;
  if (BURST_PASSIVES[id] !== from) return false;
  const text = talents[from].description.replace(/\s+/g, " ");
  const burst = talents.combat3.name;
  if (!text.includes("Elemental Burst") && !text.includes(burst) && !(id === "Yelan" && text.includes("Exquisite Throw"))) {
    throw new Error(`${id}: ${from} doesn't name the Burst (${burst}): ${text}`);
  }
  return true;
}

// spec.also: more specs for the same buffer, from other talents (Shenhe's Burst RES shred, #177).
// spec.constellation (#106): the values need that constellation (`from: "c6"`); spec.burst: they come from the Burst
// though their text is a constellation's (Faruzan's C6 needs Prayerful Wind's Benefit).
// A Burst's Elemental Infusion for teammates' melee attacks (#481: Candace's Hydro), checked against the Burst text, up
// for the Burst's uptime (damage.ts teammateInfusion).
// The infusion's own talent, duration and CD labels when the buff entry reads another talent (#482: Chongyun's Skill
// field, beside his passives); `burst` only for a Burst's.
function infusionOf(id, spec) {
  if (!spec.infusion) return {};
  const talents = talentsOf(id);
  const talent = spec.infusion.talent ?? spec.talent;
  const text = talents[COMBAT[talent]].description.replace(/\s+/g, " ");
  if (!spec.infusion.re.test(text)) throw new Error(`${id}: infusion pattern ${spec.infusion.re} not found in ${talent}`);
  const attrs = talents[COMBAT[talent]].attributes;
  const up = uptime(tableValue(attrs, spec.infusion.duration ?? spec.duration, id), tableValue(attrs, spec.infusion.cd ?? spec.cd, id));
  return { infusion: { element: spec.infusion.element, uptime: up, ...(talent === "burst" ? { burst: true } : {}) } };
}

function readBuffs(id, spec) {
  if (spec.infusion) return readBuffs(id, { ...spec, infusion: undefined });
  if (spec.also) return [...readBuffs(id, { ...spec, also: undefined }), ...spec.also.flatMap((s) => readBuffs(id, s))];
  if (spec.constellation || spec.burst) {
    const { constellation, burst, ...rest } = spec;
    return readBuffs(id, rest).map((b) => ({ ...b, ...(burst ? { burst: true } : {}), ...(constellation ? { constellation } : {}) }));
  }
  const talents = talentsOf(id);
  if (!talents) throw new Error(`${id}: no talent data in genshin-db`);
  if (spec.talent) {
    const attrs = talents[COMBAT[spec.talent]].attributes;
    const duration = typeof spec.duration === "number" ? spec.duration : spec.duration ? tableValue(attrs, spec.duration, id) : null;
    // cd: a label of this talent, or { talent, label } of another (Valeriy's stacks come back with his Skill, #458).
    const cd = !spec.cd ? null : typeof spec.cd === "string" ? tableValue(attrs, spec.cd, id) : tableValue(talents[COMBAT[spec.cd.talent]].attributes, spec.cd.label, id);
    const fanfare = spec.fanfare && {
      maxFanfare: tableValue(attrs, spec.fanfare.max, id),
      drainFloor: (() => {
        const m = talents[spec.fanfare.drainFloor.from].description.replace(/\s+/g, " ").match(spec.fanfare.drainFloor.re);
        if (!m) throw new Error(`${id}: pattern ${spec.fanfare.drainFloor.re} not found in ${spec.fanfare.drainFloor.from}`);
        return Number(m[1]) / 100;
      })(),
    };
    // `steps.from` (#470): the table value only from that many members on, nothing below (Gorou's Crunch at 3 Geo).
    const fromSteps = (v, value) => ({ count: v.steps.count, ...(v.steps.of ? { of: v.steps.of } : {}), values: [...Array(v.steps.from - 1).fill(0), value] });
    // `plus`: a passive that adds to the table value by the team's count (Illuga's passive 2, #186): every step is
    // the table value plus that step's number, and `value` is the top one, as for a text value's `steps`.
    const plusSteps = (v, base) => {
      const ptext = talents[v.plus.from].description.replace(/\s+/g, " ");
      const m = ptext.match(v.plus.re);
      if (!m) throw new Error(`${id}: pattern ${v.plus.re} not found in ${v.plus.from}: ${ptext}`);
      return { ...v.plus.steps, values: m.slice(1).map((n) => round(base + Number(n) / 100)) };
    };
    const stacks = spec.stacks ? tableValue(attrs, spec.stacks, id) : null;
    // `add`: a passive's number per point of something, times an estimated count, added to the table value (Valeriy's
    // passive 2: ATK % per Impact Momentum spent, #458).
    const added = (v) => {
      if (!v.add) return 0;
      const ptext = talents[v.add.from].description.replace(/\s+/g, " ");
      const m = ptext.match(v.add.re);
      if (!m) throw new Error(`${id}: pattern ${v.add.re} not found in ${v.add.from}: ${ptext}`);
      return (Number(m[1]) / 100) * v.add.times;
    };
    return spec.values.map((v) => {
      const value = round(tableValue(attrs, v.label, id) * (v.times ? tableValue(attrs, v.times, id) : 1) + added(v));
      const steps = v.plus ? plusSteps(v, value) : v.steps?.from ? fromSteps(v, value) : null;
      return {
        kind: v.kind,
        value: steps ? steps.values[steps.values.length - 1] : value,
        ...(steps ? { steps } : {}),
        ...(v.lunar ? { lunar: v.lunar } : {}),
        ...(stacks ? { stacks } : {}),
        ...(fanfare ?? {}),
        ...(v.cap ? { max: tableValue(attrs, v.cap, id) } : {}),
        ...limits(v),
        unit: v.unit,
        source: `${spec.talent} talent "${v.label}"${v.times ? ` x "${v.times}"` : ""}, level ${TALENT_LEVEL}${v.plus ? `, plus ${v.plus.from} by the team` : ""}${v.add ? `, plus ${v.add.from} x ${v.add.times} (${v.add.note})` : ""}`,
        duration,
        cd,
        uptime: uptime(duration, cd),
        ...(fromBurst(id, spec.talent, talents) ? { burst: true } : {}),
      };
    });
  }
  const froms = [spec.from].flat();
  const texts = froms.map((f) => talents[f].description.replace(/\s+/g, " "));
  const tableAttrs = spec.table ? talents[COMBAT[spec.table]].attributes : null;
  const seconds = (d, text) => {
    if (d === undefined) return null;
    if (typeof d === "number") return d;
    if (typeof d === "string") return tableValue(tableAttrs, d, id);
    const m = text.match(d);
    if (!m) throw new Error(`${id}: duration pattern ${d} not found`);
    return Number(m[1]);
  };
  return spec.values.map((v, i) => {
    const text = texts[Math.min(i, texts.length - 1)];
    const from = froms[Math.min(i, froms.length - 1)];
    const m = text.match(v.re);
    if (!m) throw new Error(`${id}: pattern ${v.re} not found in ${from}: ${text}`);
    // A value that steps with the team (Escoffier 5/10/15/55%): every step is kept, and `value` is the top one.
    const steps = v.steps ? { ...v.steps, values: m.slice(1, 5).map((n) => round((Number(n) / (v.percent ? 100 : 1)) * (v.scale ?? 1))) } : null;
    const duration = seconds(spec.duration, text);
    const cd = spec.cd === undefined ? null : typeof spec.cd === "string" ? tableValue(tableAttrs, spec.cd, id) : tableValue(talents[COMBAT[spec.cd.talent]].attributes, spec.cd.label, id);
    const num = (re) => {
      const x = text.match(re);
      if (!x) throw new Error(`${id}: pattern ${re} not found in ${from}`);
      return Number(x[1].replace(/,/g, ""));
    };
    const points = spec.points
      ? { max: num(spec.points.max), own: tableValue(talents[COMBAT[spec.points.own.talent]].attributes, spec.points.own.label, id) }
      : null;
    const excess = spec.excessAtk ? { threshold: num(spec.excessAtk.threshold), max: num(spec.excessAtk.max) / 100 } : null;
    // A perHp value that starts above some HP, with its cap in the text (Nilou's "above 30,000" ... "400%", #256).
    const above = v.hpAbove ? { threshold: num(v.hpAbove), ...(v.maxText ? { max: num(v.maxText) / 100 } : {}) } : null;
    return {
      kind: v.kind,
      value: steps ? steps.values[steps.values.length - 1] : round((Number(m[1].replace(/,/g, "")) / (v.percent ? 100 : 1)) * (v.scale ?? 1)),
      ...(v.every ? { every: num(v.every) } : {}), // at most once per this many seconds (Mizuki's C1)
      ...(points ? { points } : {}),
      ...(excess ? { threshold: excess.threshold, max: excess.max } : {}),
      ...(above ?? {}),
      ...(steps ? { steps } : {}),
      ...(v.max ? { max: v.max } : {}),
      ...(v.perHp ? { perHp: v.perHp } : {}),
      ...limits(v),
      unit: v.unit,
      source: `${from}: "${m[0]}"`,
      duration,
      cd,
      uptime: uptime(duration, cd),
      ...(fromBurst(id, from, talents) ? { burst: true } : {}),
    };
  });
}

// Moonsign: Ascendant Gleam (#63). Every "Moonsign Benediction" passive raises the party's Moonsign by 1 level,
// and Ascendant Gleam is level 2. target "party": a numeric buff for party members (read like the buffs above);
// target "self": an upgrade to that character's own kit, kept as the quoted sentence.
const GLEAM = {
  // In her sub-DPS damage (#159): 20 water balls per Burst instead of 9 (kit-overrides hitRates alternatives).
  Aino: { from: "passive1", target: "self" },
  // Only a wider area ("Gravity Ripple inflicts AoE Hydro DMG over a wider area", #159): nothing on one target, so
  // nothing in her single-target damage.
  Columbina: { from: "combat2", target: "self" },
  Flins: { from: "passive1", target: "self" },
  Illuga: { from: "passive1", target: "party", values: [{ kind: "em", re: /have their Elemental Mastery increased by (\d+)/, unit: "EM" }] },
  Jahoda: { from: "combat2", target: "self" },
  Lauma: {
    from: "passive1",
    target: "party",
    values: [
      { kind: "critRate", re: /Lunar-Bloom DMG CRIT Rate \+(\d+)%/, unit: "Lunar-Bloom CRIT Rate", percent: true, reactions: ["lunar-bloom"] },
      { kind: "critDmg", re: /Lunar-Bloom DMG CRIT Rate \+\d+%, CRIT DMG \+(\d+)%/, unit: "Lunar-Bloom CRIT DMG", percent: true, reactions: ["lunar-bloom"] },
    ],
  },
  Linnea: { from: "passive1", target: "party", values: [{ kind: "resShred", re: /further decreased by (\d+)%/, unit: "more Geo RES", percent: true, elements: ["Geo"] }] },
  Nefer: { from: "passive1", target: "self" },
  Zibai: { from: "combat2", target: "self" },
};

function readGleam(id, spec) {
  const text = talentsOf(id)[spec.from].description.replace(/\s+/g, " ");
  const at = text.indexOf("Ascendant Gleam");
  if (at < 0) throw new Error(`${id}: no "Ascendant Gleam" in ${spec.from}`);
  const after = text.slice(at);
  const quote = after.split(/(?<=\.) /).slice(0, 2).join(" ");
  if (spec.target === "self") return { target: "self", source: `${spec.from}: "${quote}"` };
  return {
    target: "party",
    source: `${spec.from}: "${quote}"`,
    values: spec.values.map((v) => {
      const m = after.match(v.re);
      if (!m) throw new Error(`${id}: pattern ${v.re} not found after Ascendant Gleam in ${spec.from}`);
      return { kind: v.kind, value: Number(m[1]) / (v.percent ? 100 : 1), unit: v.unit, ...limits(v) };
    }),
  };
}

// Hexerei: Secret Rite (#63). With 2+ Hexerei members the party gains Secret Rite, which turns on each Hexerei
// member's "Hexerei: Secret Rite" text (data/kit-overrides.json: Witch's Eve Rite passives and Hexerei Buff tabs).
// target "self": an upgrade to that character's own kit, kept as the quoted text. target "party": numeric buffs
// read like the buffs above, with these extra limits:
//   hexereiOnly: only Hexerei members get it ("nearby Hexerei party members")
//   teamReactions: any member triggering one of these turns it on (Fischl's Oz), not only the carry
//   perDef: the value is per this much of the member's DEF, up to max (Albedo)
//   anyReaction: the carry has to trigger some reaction (Prune)
//   ownAttacks: it builds from the member's own Normal/Charged Attacks, so it does nothing while they're off-field (Mona)
//   uptime: { talent, duration, cd } table labels
//   perBurst: { talent, hits, cd } table labels: flat damage on that many hits each Burst cooldown (Nicole)
//   ofBase: the value raises a base effect by this ratio; base is read from another talent (Durin: 20% shred +75%)
const SECRET_RITE = {
  Albedo: {
    from: "passive4",
    target: "party",
    values: [
      { kind: "dmgBonus", re: /increased by (\d+)% for every 1,000 DEF Albedo has for \d+s\. The maximum increase that can be achieved this way is \d+%\. After generating a Silver/, max: /The maximum increase that can be achieved this way is (\d+)%\. After generating a Silver/, perDef: 1000, unit: "Attack DMG % per 1,000 of Albedo's DEF (Solar Isotoma, everyone)", percent: true },
      { kind: "dmgBonus", re: /Hexerei party members' .*? increased by (\d+)% for every 1,000 DEF/, max: /Hexerei party members' .*? The maximum increase that can be achieved this way is (\d+)%/, perDef: 1000, unit: "Attack DMG % per 1,000 of Albedo's DEF (Silver Isotoma, Hexerei members)", percent: true, hexereiOnly: true },
    ],
  },
  Durin: {
    from: "passive4",
    target: "party",
    // White Flame's RES shred (passive1) raised by Secret Rite. Only after Burning, Overloaded, Pyro Swirl or Pyro Crystallize.
    values: [{ kind: "resShred", re: /\(except for Duration\) by (\d+)%/, ofBase: { from: "passive1", re: /are decreased by (\d+)% for/ }, unit: "more Pyro RES shred (White Flame)", percent: true, elements: ["Pyro"], teamReactions: ["burning", "overloaded", "swirl", "crystallize"] }],
  },
  Fischl: {
    from: "passive4",
    target: "party",
    // Oz is out almost the whole rotation: her Skill and Burst both summon him, and they alternate.
    values: [
      { kind: "atkPct", re: /Overloaded reaction, Fischl and other nearby active party members have their ATK increased by ([\d.]+)%/, unit: "ATK % after Overloaded, while Oz is out", percent: true, teamReactions: ["overloaded"] },
      { kind: "em", re: /Lunar-Charged reaction, Fischl and other nearby active party members have their Elemental Mastery increased by (\d+)/, unit: "EM after Electro-Charged or Lunar-Charged, while Oz is out", teamReactions: ["electrocharged", "lunar-charged"] },
    ],
  },
  Klee: { from: ["passive1", "passive4"], target: "self" },
  Lohen: { from: "passive4", target: "self" },
  // Each Arcane Projection a Hexerei character triggers deals 300% of Nicole's ATK more; her Burst summons
  // up to "Arcane Projection Attack Count" of them per Burst.
  Nicole: {
    from: "passive4",
    target: "party",
    values: [{ kind: "flatDmgFromAtk", re: /Arcane Projections by (\d+)% of Nicole's ATK/, unit: "of Nicole's ATK as flat DMG on each Arcane Projection (Hexerei members)", percent: true, hexereiOnly: true, perBurst: { talent: "burst", hits: "Arcane Projection Attack Count", cd: "CD" } }],
  },
  Mona: {
    from: "passive4",
    target: "party",
    values: [{ kind: "reactionBonus", re: /increases the damage of that Vaporize reaction by (\d+)%/, times: /Max (\d+) stacks/, unit: "Vaporize DMG % (one Vaporize, with stacks from Mona's own attacks)", percent: true, reactions: ["vaporize"], ownAttacks: true }],
  },
  // A Hexerei carry inside Tolling Rally who triggers a reaction raises Prune's own ATK, so her Tolling Rally
  // bonus (0.025% DMG per ATK above 2,000, data above) grows; a Swirl or Stellar Swirl also raises theirs.
  Prune: {
    from: "passive4",
    target: "party",
    values: [
      { kind: "ownAtkPct", re: /Prune's ATK is increased by (\d+)%/, unit: "Prune's ATK %, raising her Tolling Rally bonus", percent: true, hexereiOnly: true, anyReaction: true },
      { kind: "atkPct", re: /triggering character's ATK will additionally be increased by (\d+)%/, unit: "ATK % after the carry's own Swirl or Stellar Swirl", percent: true, hexereiOnly: true, reactions: ["swirl", "stellar-swirl"] },
    ],
  },
  Razor: { from: "passive4", target: "self" },
  Sucrose: {
    from: "passive4",
    target: "party",
    values: [
      { kind: "dmgBonus", re: /Small Wind Spirit, nearby party members' .*? increased by ([\d.]+)%/, unit: "Attack DMG % (Small Wind Spirit, everyone)", percent: true },
      { kind: "dmgBonus", re: /Large Wind Spirit, nearby Hexerei party members' .*? increased by ([\d.]+)%/, unit: "Attack DMG % (Large Wind Spirit, Hexerei members)", percent: true, hexereiOnly: true },
    ],
  },
  Varka: { from: "passive4", target: "self" },
  Venti: {
    from: ["combat1", "passive4"],
    target: "party",
    // The active character's own Swirl turns it on, and only while the Stormeye (Burst) is out.
    values: [{ kind: "dmgBonus", re: /that character's DMG is increased by (\d+)%/, unit: "DMG % for 4s after the carry's own Swirl, while the Stormeye is out", percent: true, reactions: ["swirl"], uptime: { talent: "burst", duration: "Duration", cd: "CD" } }],
  },
};

// The heading on a line of its own; the Witch's Eve Rite intro also names "the Hexerei: Secret Rite effect".
const SECRET_RITE_HEADING = /(?:^|\n)Hexerei: Secret Rite[ \t]*\r?\n/;

// The Secret Rite part of a talent's text: everything after its heading.
function secretRiteText(id, from) {
  const text = talentsOf(id)?.[from]?.description ?? "";
  const m = text.match(SECRET_RITE_HEADING);
  if (!m) throw new Error(`${id}: no "Hexerei: Secret Rite" heading in ${from}`);
  return text.slice(m.index + m[0].length).replace(/\s+/g, " ").trim();
}

function readSecretRite(id, spec) {
  const froms = [spec.from].flat();
  const texts = froms.map((f) => secretRiteText(id, f));
  const source = froms.map((f, i) => `${f}: "${texts[i].split(/(?<=\.) /)[0]}"`).join(" + ");
  if (spec.target === "self") return { target: "self", source };
  const text = texts.join(" ");
  const num = (re, where = text) => {
    const m = where.match(re);
    if (!m) throw new Error(`${id}: pattern ${re} not found in Secret Rite text`);
    return Number(m[1].replace(/,/g, ""));
  };
  return {
    target: "party",
    source,
    values: spec.values.map((v) => {
      const pct = (n) => n / (v.percent ? 100 : 1);
      let value = pct(num(v.re)) * (v.times ? num(v.times) : 1);
      let base;
      if (v.ofBase) {
        base = pct(num(v.ofBase.re, talentsOf(id)[v.ofBase.from].description.replace(/\s+/g, " ")));
        value = base * value; // +75% of a 20% shred = 15% more
      }
      const u = v.uptime && talentsOf(id)[COMBAT[v.uptime.talent]].attributes;
      const pb = v.perBurst && talentsOf(id)[COMBAT[v.perBurst.talent]].attributes;
      return {
        kind: v.kind,
        value: round(value),
        ...(v.max ? { max: pct(num(v.max)) } : {}),
        ...(v.perDef ? { perDef: v.perDef } : {}),
        ...(base !== undefined ? { base } : {}),
        ...limits(v),
        ...(v.hexereiOnly ? { hexereiOnly: true } : {}),
        ...(v.teamReactions ? { teamReactions: v.teamReactions } : {}),
        ...(v.ownAttacks ? { ownAttacks: true } : {}),
        ...(v.anyReaction ? { anyReaction: true } : {}),
        ...(pb ? { perBurst: { hits: tableValue(pb, v.perBurst.hits, id), cd: tableValue(pb, v.perBurst.cd, id) } } : {}),
        unit: v.unit,
        uptime: u ? uptime(tableValue(u, v.uptime.duration, id), tableValue(u, v.uptime.cd, id)) : null,
      };
    }),
  };
}

// Nightsoul Burst (#63). A party with a Natlanese member triggers a Nightsoul Burst when anyone deals Elemental
// DMG, at most once per cooldown that shortens with more Natlanese members (data/kit-overrides.json
// rules.nightsoulBurst). Every effect it triggers is the character's own, so only the carry's counts:
//   target "self", kind atkPct: the carry's ATK % (Mavuika, Varesa), value x stacks up
//   target "self", no kind: an upgrade to the carry's own kit (Mualani, Chasca), scored like Secret Rite
//   inDamage: the upgrade is in the carry's damage model instead (Kinich's Hunter's Experience, #288: CARRIES), so the
//   scorer adds no flat points for it
//   duration / max stacks: how long each stack lasts and how many can be up; no duration = one-off (Chasca's shot)
//   target "own": a support's effect on their own stats or resources; recorded, not scored (sub-DPS damage is
//   Phase 3, resources are the energy check's job)
const NIGHTSOUL_BURST = {
  Chasca: { from: "passive2", target: "self" },
  Citlali: { from: "passive2", target: "own", note: "regains Nightsoul points" },
  Iansan: { from: "passive2", target: "own", note: "Warming Up (her own resource)" },
  // #98: own effects in that member's own (sub-DPS) hits, by kind: em (flat), dmgBonus and defPct (fractions).
  Ifa: { from: "passive2", target: "own", note: "his own EM", kind: "em", re: /Elemental Mastery increases by (\d+)/, flat: true, duration: /for (\d+)s/ },
  Kachina: { from: "passive1", target: "own", note: "her own Geo DMG", kind: "dmgBonus", re: /Geo DMG Bonus increases by (\d+)%/, duration: /for (\d+)s/ },
  Kinich: { from: "passive2", target: "self", duration: /lasts (\d+)s/, max: /Max (\d+) stacks/, inDamage: true },
  Mavuika: { from: "passive1", target: "self", kind: "atkPct", re: /ATK increases by (\d+)% for/, duration: /for (\d+)s/ },
  Mualani: { from: "passive2", target: "self", duration: /lasts for (\d+)s/, max: /Max (\d+) stacks/ },
  Ororon: { from: "passive1", target: "own", note: "gains Nightsoul points" },
  "Traveler (Pyro)": { from: "passive2", target: "own", note: "regains Energy" },
  Varesa: { from: "passive2", target: "self", kind: "atkPct", re: /ATK increases by (\d+)% for/, duration: /for (\d+)s/, max: /Max (\d+) stacks/ },
  Xilonen: { from: "passive2", target: "own", note: "her own DEF", kind: "defPct", re: /DEF is increased by (\d+)%/, duration: /for (\d+)s/ },
};

// The sentence that says what a Nightsoul Burst does for this character.
function nightsoulBurstSentence(id, from) {
  const text = talentsOf(id)?.[from]?.description?.replace(/\s+/g, " ") ?? "";
  const sentences = text.split(/(?<=\.) /);
  const at = sentences.findIndex((s) => /triggers? (a )?Nightsoul Bursts?/.test(s));
  if (at < 0) throw new Error(`${id}: no Nightsoul Burst trigger in ${from}`);
  return sentences.slice(at).join(" ");
}

function readNightsoulBurst(id, spec) {
  const text = nightsoulBurstSentence(id, spec.from);
  const source = `${spec.from}: "${text.split(/(?<=\.) /)[0]}"`;
  const num = (re) => {
    const m = text.match(re);
    if (!m) throw new Error(`${id}: pattern ${re} not found in ${spec.from}: ${text}`);
    return Number(m[1]);
  };
  if (spec.target === "own") {
    // #98: a kind and value make it count in their own hits (score.ts subDpsLines), for `duration` per Nightsoul Burst.
    const own = spec.kind ? { kind: spec.kind, value: spec.flat ? num(spec.re) : num(spec.re) / 100, duration: num(spec.duration) } : {};
    return { target: "own", note: spec.note, ...own, source };
  }
  return {
    target: "self",
    ...(spec.kind ? { kind: spec.kind, value: num(spec.re) / 100 } : {}),
    duration: spec.duration ? num(spec.duration) : null,
    maxStacks: spec.max ? num(spec.max) : 1,
    ...(spec.inDamage ? { inDamage: true } : {}),
    source,
  };
}

// Mavuika's Fighting Spirit (#116). Her Burst text: "Nightsoul points consumed by nearby party members are converted
// to Fighting Spirit", and "When nearby party members' Normal Attacks hit opponents, Mavuika gains 1.5 Fighting Spirit.
// This can trigger once every 0.1s"; she can only Burst with "at least 50%" of the limit. So one rotation gives her own
// Skill's points, plus each Nightsoul teammate's points, plus 1.5 per Normal Attack hit of the carry (src/lib/scoring/
// kit.ts adds them up). Points gained per rotation stand in for points spent: each pool below drains in its Blessing.
// A part reads one number from the kit: a table label (talent, label) or a sentence (from, re: the product of its
// numbers). times: how often per rotation, a number (a judgment, explained per entry) or a sentence in the same text.
// cap: a table label the total can't pass. whole: the points are only spent a full pool at a time (Kinich's Cannon).
const FIGHTING_SPIRIT = {
  limit: { talent: "burst", label: "Fighting Spirit Limit" },
  burstMin: /When Mavuika has at least (\d+)% Fighting Spirit/,
  perNormalHit: /Normal Attacks hit opponents, Mavuika gains ([\d.]+) Fighting Spirit/,
  normalHitEvery: /This can trigger once every ([\d.]+)s/,
  // Her Skill: "Mavuika's Nightsoul points are restored to max value", the "Nightsoul Point Limit". KQM Mavuika quick
  // guide (https://keqingmains.com/q/mavuika-quickguide/, fetched 2026-10-12): "At C1, Mavuika can use her Burst every
  // rotation with just the Nightsoul point consumption from her Skill alone" (C1: +25% Fighting Spirit, so ~80 at C0).
  // The 10 points her Burst gives aren't counted: in Crucible of Death and Life her actions don't consume them.
  own: { parts: [{ talent: "skill", label: "Nightsoul Point Limit" }], note: "her Skill fills her Nightsoul points" },
  teammates: {
    // Her Skill, then 35 per Normal/Plunging hit once 2 Source Samples are converted (Mavuika is Pyro, so it takes one
    // more Pyro/Hydro/Cryo/Electro member; assumed). Her rotation's "N x2" passes the 90 max, where she consumes all.
    Xilonen: {
      parts: [{ from: "combat2", re: /Xilonen will gain (\d+) Nightsoul points/ }, { from: "passive1", re: /she gains (\d+) Nightsoul points when her Normal or Plunging Attacks hit/, times: 2 }],
      cap: { talent: "skill", label: "Nightsoul Point Limit" },
      note: "Skill + 2 Normal Attack hits (her N x2), capped at her max; assumes 2 converted Source Samples",
    },
    // Skill + Burst + 1 Spiritvessel Skull (one opponent) = 51, enough for Opal Fire (50+), which burns them all.
    // Passive 2: 4 per party Nightsoul Burst, once per rotation (one Nightsoul Burst, as for Ororon). Her passive 1 adds
    // 16 after a Melt or Frozen while Itzpapa is out, at most once every 8s: once, and only when the team can Melt or
    // Freeze (Jessie, #126, 2026-10-14). C4's separate 16 (Spiritvessel Skull explosions) is left out: kits are C0.
    Citlali: {
      parts: [
        { from: "combat2", re: /Citlali gains (\d+) Nightsoul points/ },
        { talent: "burst", label: "Ice Storm Nightsoul Point Gain" },
        { talent: "burst", label: "Spiritvessel Skull Nightsoul Point Gain" },
        { from: "passive2", re: /when nearby party members trigger Nightsoul Bursts, Citlali regains (\d+) Nightsoul points/ },
      ],
      withReactions: {
        reactions: ["melt", "freeze"],
        parts: [{ from: "passive1", re: /Citlali will regain (\d+) Nightsoul points/ }],
      },
      note: "Skill + Burst + 1 Skull + passive 2 once (one Nightsoul Burst), + passive 1 once when the team can Melt or Freeze",
    },
    // Skill + Burst. What the Kinetic Energy Scale restores for the active character's movement is left out (no number).
    Iansan: {
      parts: [{ from: "combat2", re: /Iansan will regain (\d+) Nightsoul points/ }, { from: "combat3", re: /Iansan will gain (\d+) Nightsoul points/ }],
      note: "Skill + Burst; the Scale's movement points left out (estimate, #126: no source for the Scale's amount)",
    },
    Kachina: { parts: [{ from: "combat2", re: /Kachina will gain (\d+) Nightsoul points/ }], note: "Skill" },
    Chasca: { parts: [{ from: "combat2", re: /Chasca gains (\d+) Nightsoul points/ }], note: "Skill" },
    // Each Sharky's Surging Bite makes a Puffer, at most 2 per Blessing; her "shark bites x3" are assumed to pick up both.
    Mualani: {
      parts: [{ from: "combat2", re: /Mualani will gain (\d+) Nightsoul points/ }, { from: "passive1", re: /restore (\d+) Nightsoul points when she picks up a Puffer/, times: /Only (\d+) such Puffers/ }],
      note: "Skill + both Puffers",
    },
    Ifa: { parts: [{ from: "combat2", re: /Ifa gains (\d+) Nightsoul points/ }], note: "Skill" },
    // 2 per second for the 10s Blessing, 3 per Loop Shot (his "hold E swings x6"), 4 from one Blind Spot = 42; the
    // Scalespiker Cannon spends them 20 (the max) at a time, so 2 Cannons spend 40. Same count as his CARRIES entry.
    Kinich: {
      parts: [
        { from: "combat2", re: /Blessing lasts (\d+)s and generates (\d+) Nightsoul points every second/ },
        { from: "combat2", re: /generating (\d+) Nightsoul points\. Loop Shot/, times: 6 },
        { from: "combat2", re: /he will generate (\d+) Nightsoul points/ },
      ],
      whole: { talent: "skill", label: "Nightsoul Point Limit" },
      note: "Blessing ticks + 6 Loop Shots + 1 Blind Spot, spent in full Cannons (estimate, #126: per-rotation count unsourced)",
    },
    // One Nightsoul Burst per rotation (every 12-18s with 1-2 other Natlanese members). With another Hydro or Electro
    // member, their hits give 5 more each, every 0.3s, up to 10 times per Skill (#126: Jessie, sourced formula), so
    // the full 50 is taken; his total is capped at his 80 max. Each Hypersense uses 10 of them.
    Ororon: {
      parts: [{ from: "passive1", re: /After a nearby party member triggers Nightsoul Burst, Ororon will gain (\d+) Nightsoul points/ }],
      withTeammateElements: {
        elements: ["Hydro", "Electro"],
        parts: [{ from: "passive1", re: /Ororon will gain (\d+) Nightsoul points, an effect that can occur every [\d.]+s/, times: /for a maximum of (\d+) times/ }],
      },
      capText: { from: "passive1", re: /Ororon can have a maximum of (\d+) Nightsoul points/ },
      note: "one Nightsoul Burst + 10 Hydro/Electro hits from another member (when there is one), capped at his max",
    },
    // Her plunges consume all her points, and filling them to the max (40) enters Fiery Passion. KQM's C0 combo (her
    // CARRIES entry) enters it 3 times per rotation: the 2 ECPs outside it and the closing CP CP.
    Varesa: { parts: [{ talent: "skill", label: "Nightsoul Point Limit", times: 3 }], note: "her max, 3 Fiery Passion entries per rotation (estimate, #126: entries per rotation unsourced)" },
    // Skill (42) + Burst (7 per second for 4s); the Blessing lasts at most 12s and drains.
    "Traveler (Pyro)": {
      parts: [{ from: "combat2", re: /the Traveler gains (\d+) Nightsoul points/ }, { from: "combat3", re: /restores (\d+) Nightsoul points per second for the next (\d+)s/ }],
      note: "Skill + Burst",
    },
  },
};

// Reads a FIGHTING_SPIRIT entry: its Nightsoul points per rotation, with the sentence or label behind each part.
function readNightsoulPoints(id, spec) {
  const talents = talentsOf(id);
  if (!talents) throw new Error(`${id}: no talent data in genshin-db`);
  const label = (p) => tableValue(talents[COMBAT[p.talent]].attributes, p.label, id);
  const textNumber = (p) => {
    const m = talents[p.from].description.replace(/\s+/g, " ").match(p.re);
    if (!m) throw new Error(`${id}: pattern ${p.re} not found in ${p.from}`);
    return { value: Number(m[1]), source: `${p.from}: "${m[0]}"` };
  };
  const { points: base, sources } = readParts(talents, id, spec.parts, label);
  let points = base;
  let fromTeammates;
  if (spec.withTeammateElements) {
    const extra = readParts(talents, id, spec.withTeammateElements.parts, label);
    fromTeammates = { elements: spec.withTeammateElements.elements, points: round(extra.points) };
    sources.push(`with another ${fromTeammates.elements.join("/")} member: ${extra.sources.join("; ")}`);
  }
  let fromReactions;
  if (spec.withReactions) {
    const extra = readParts(talents, id, spec.withReactions.parts, label);
    fromReactions = { reactions: spec.withReactions.reactions, points: round(extra.points) };
    sources.push(`when the team can ${fromReactions.reactions.join(" or ")}: ${extra.sources.join("; ")}`);
  }
  let cap;
  if (spec.capText) {
    const c = textNumber(spec.capText);
    cap = c.value;
    sources.push(`max: ${c.source}`);
  }
  if (spec.cap) {
    points = Math.min(points, label(spec.cap));
    sources.push(`max: ${spec.cap.talent} "${spec.cap.label}"`);
  }
  if (spec.whole) {
    const pool = label(spec.whole);
    points = Math.floor(points / pool) * pool;
    sources.push(`spent ${pool} at a time: ${spec.whole.talent} "${spec.whole.label}"`);
  }
  return { points: round(points), ...(fromTeammates ? { fromTeammates } : {}), ...(fromReactions ? { fromReactions } : {}), ...(cap ? { cap } : {}), note: spec.note, source: sources.join("; ") };
}

// The Nightsoul points a list of parts adds up to, with the sentence or label behind each.
function readParts(talents, id, parts, label) {
  let points = 0;
  const sources = [];
  for (const p of parts) {
    let value, source;
    if (p.label) {
      value = label(p);
      source = `${p.talent} "${p.label}"`;
    } else {
      const text = talents[p.from].description.replace(/\s+/g, " ");
      const m = text.match(p.re);
      if (!m) throw new Error(`${id}: pattern ${p.re} not found in ${p.from}: ${text}`);
      value = m.slice(1).reduce((a, n) => a * Number(n), 1);
      source = `${p.from}: "${m[0]}"`;
    }
    let times = p.times ?? 1;
    if (times instanceof RegExp) {
      const t = talents[p.from].description.replace(/\s+/g, " ").match(times);
      if (!t) throw new Error(`${id}: pattern ${times} not found in ${p.from}`);
      source += ` x "${t[0]}"`;
      times = Number(t[1]);
    } else if (times !== 1) source += ` x${times}`;
    points += value * times;
    sources.push(source);
  }
  return { points, sources };
}

function readFightingSpirit(nightsoulMembers) {
  const talents = talentsOf("Mavuika");
  const burst = talents.combat3.description.replace(/\s+/g, " ");
  const num = (re) => {
    const m = burst.match(re);
    if (!m) throw new Error(`Mavuika: pattern ${re} not found in combat3`);
    return { value: Number(m[1]), text: m[0] };
  };
  const limit = tableValue(talents.combat3.attributes, FIGHTING_SPIRIT.limit.label, "Mavuika");
  const min = num(FIGHTING_SPIRIT.burstMin);
  const perHit = num(FIGHTING_SPIRIT.perNormalHit);
  const every = num(FIGHTING_SPIRIT.normalHitEvery);
  // Every Nightsoul member needs an entry, so a new one can't silently give her none.
  for (const id of nightsoulMembers) {
    if (id !== "Mavuika" && !FIGHTING_SPIRIT.teammates[id]) throw new Error(`${id} is Nightsoul in tags.json but has no FIGHTING_SPIRIT entry`);
  }
  const teammates = {};
  for (const [id, spec] of Object.entries(FIGHTING_SPIRIT.teammates)) teammates[id] = readNightsoulPoints(id, spec);
  return {
    limit,
    burstMin: round((limit * min.value) / 100),
    perNormalHit: perHit.value,
    normalHitEvery: every.value,
    source: `combat3: "${min.text}", "${perHit.text}", "${every.text}"; burst "${FIGHTING_SPIRIT.limit.label}"`,
    own: readNightsoulPoints("Mavuika", FIGHTING_SPIRIT.own),
    teammates,
  };
}

// Stellar Glimmer: Radiance (#63). A Stellar member enters Radiance: Stellar-Conduct inside a Polestar Field
// (made when Stellar-Conduct is triggered) and Radiance: Stellar Swirl for 8s after a Stellar Swirl, so a
// Radiance is on when the team has that reaction. What it does is in each kit:
//   target "self": an upgrade to that character's own kit (Sandrone, Vesna, Wriothesley, Cyno, Mizuki), scored when they carry
//   target "party": buffs that reach the carry (Alyosha, Qiqi, Vodyanitsa), read like SECRET_RITE values; each
//     value's `radiance` is the Radiance it needs, and uptime comes from table labels or a cd sentence
//   target "own": Radiance only changes that support's own damage (sub-DPS damage is Phase 3); recorded, not scored
// `radiance` lists the Radiance states the character can enter.
const SC = "stellar-conduct";
const SS = "stellar-swirl";
const STELLAR = {
  Alyosha: {
    from: "passive3",
    target: "party",
    radiance: [SC],
    values: [{ kind: "reactionBonus", re: /increase Stellar-Conduct reaction DMG dealt by the character when on the field by (\d+)%/, unit: "Stellar-Conduct DMG % for the on-field character (Hunter's Precision)", percent: true, reactions: [SC], radiance: SC, uptime: { talent: "skill", duration: "Hunter's Precision Duration", cd: "CD" } }],
  },
  Beidou: { from: "passive4", target: "own", radiance: [SC], note: "enters Radiance; no effect on others" },
  Cyno: { from: "passive1", target: "self", radiance: [SC] },
  Diona: { from: "passive4", target: "own", radiance: [SC, SS], note: "enters Radiance; no effect on others" },
  Odette: { from: "passive3", target: "own", radiance: [SC, SS], note: "enters Radiance; no effect on others" },
  // Herald of Frost buffs the party's Stellar reactions; passive4 cuts its CD to 15s, its duration is the skill table's.
  Qiqi: {
    from: "passive4",
    target: "party",
    radiance: [SC, SS],
    values: [
      { kind: "reactionBonus", re: /Superconduct and Stellar-Conduct reaction DMG is increased by (\d+)%/, unit: "Stellar-Conduct DMG % while Herald of Frost is out", percent: true, reactions: [SC], radiance: SC, uptime: { talent: "skill", duration: "Duration", cdText: /reduced to (\d+)s/ } },
      { kind: "reactionBonus", re: /Cryo Swirl and Stellar Swirl reaction DMG dealt is increased by (\d+)%/, unit: "Stellar Swirl DMG % while Herald of Frost is out", percent: true, reactions: [SS], radiance: SS, uptime: { talent: "skill", duration: "Duration", cdText: /reduced to (\d+)s/ } },
    ],
  },
  Sandrone: { from: "passive1", target: "self", radiance: [SC, SS] },
  // Passive 3 also converts the party's Superconduct and Cryo Swirl (tags.json `converts`) and raises their Base DMG
  // by up to 7% (converters' Base DMG bonus: #88).
  "Traveler (Cryo)": { from: "passive3", target: "own", radiance: [SC, SS], note: "enters Radiance; Base DMG bonus to the party's Stellar reactions is #88" },
  Vesna: { from: "combat2", target: "self", radiance: [SS] },
  // While Song of Ages Past (her Skill) lasts, Stellar Swirls make Wandering Vortexes, which shred Anemo RES.
  Vodyanitsa: {
    from: "passive1",
    target: "party",
    radiance: [],
    values: [{ kind: "resShred", re: /reduce nearby opponents' Anemo RES by (\d+)%/, unit: "Anemo RES from Wandering Vortex (Stellar Swirl during Song of Ages Past)", percent: true, elements: ["Anemo"], teamReactions: [SS], uptime: { talent: "skill", duration: "Duration", cd: "Skill CD" } }],
  },
  Wriothesley: { from: "passive4", target: "self", radiance: [SC] },
  // Passive 3 also converts the party's Superconduct to Stellar-Conduct (tags.json `converts`) and raises its Base DMG
  // by up to 14% from his EM (LUNAR_CONVERTERS).
  Mitya: { from: "passive3", target: "self", radiance: [SC] },
  // In Radiance, Offensive Directive boosts the active character's Stellar-Conduct hits instead of all Electro hits
  // (#458, third PR).
  Valeriy: { from: "passive3", target: "own", radiance: [SC], note: "enters Radiance; changes Offensive Directive (#458)" },
  "Yae Miko": { from: "passive4", target: "own", radiance: [SC], note: "her own Stellar-Conduct hits" },
  "Yumemizuki Mizuki": { from: "passive4", target: "self", radiance: [SS] },
};

function readStellar(id, spec) {
  const text = talentsOf(id)[spec.from].description.replace(/\s+/g, " ");
  const at = text.search(/Radiance|Wandering Vortex/);
  if (at < 0) throw new Error(`${id}: no Radiance text in ${spec.from}`);
  const start = text.lastIndexOf(". ", at) + 1; // the whole sentence it's in
  const source = `${spec.from}: "${text.slice(start).trim().split(/(?<=\.) /)[0]}"`;
  if (spec.target !== "party") return { target: spec.target, radiance: spec.radiance, ...(spec.note ? { note: spec.note } : {}), source };
  return {
    target: "party",
    radiance: spec.radiance,
    source,
    values: spec.values.map((v) => {
      const m = text.match(v.re);
      if (!m) throw new Error(`${id}: pattern ${v.re} not found in ${spec.from}: ${text}`);
      const attrs = talentsOf(id)[COMBAT[v.uptime.talent]].attributes;
      const cdMatch = v.uptime.cdText && text.match(v.uptime.cdText);
      if (v.uptime.cdText && !cdMatch) throw new Error(`${id}: pattern ${v.uptime.cdText} not found in ${spec.from}`);
      const cd = cdMatch ? Number(cdMatch[1]) : tableValue(attrs, v.uptime.cd, id);
      return {
        kind: v.kind,
        value: round(Number(m[1]) / (v.percent ? 100 : 1)),
        ...limits(v),
        ...(v.teamReactions ? { teamReactions: v.teamReactions } : {}),
        ...(v.radiance ? { radiance: v.radiance } : {}),
        unit: v.unit,
        uptime: uptime(tableValue(attrs, v.uptime.duration, id), cd),
      };
    }),
  };
}

// Sub-DPS hits (#95, part of #94). Each off-field sub-DPS's own damage: every hit source as its multiplier and
// scaling stat (talent level 9, from the talent tables), how often it hits and its cooldown. #96 turns this into
// damage over a rotation. How often a summon hits is mostly not in genshin-db's text ("at intervals"), so those
// rates come from data/kit-overrides.json `hitRates`, sourced from the Genshin Impact Wiki's Gameplay Notes.
//   talent, label: the table row with the multiplier; "A|{p} ATK+{q} DEF" and "×3" are read as such
//   cd: the table label for how often this source comes back (a summon recast, or the field duration when the
//       skill isn't recast before it ends)
//   hits: hits per use: a number, a pattern in the talent text, or "rate" (kit-overrides.json hitRates)
//   every: seconds between hits while it lasts: a pattern in the text, a table label, or "rate"; with duration
//   onCarryNormal: it hits when the active character's Normal Attacks hit (Xingqiu, Yelan, Beidou), at most once per
//       `every`; with `hits` too, that many hits each time (Xingqiu's swords per wave)
//   times: a multiplier from the text (Furina's Salon Members with 4 characters above 50% HP); timesNeedsHealer: only
//       when another healer keeps them there
//   needsReaction: it only fires after the party triggers a reaction (Nahida's Tri-Karma Purification)
//   lunar: the hit is direct Lunar reaction DMG of that reaction (#151; damage.ts's Lunar formula, no DMG Bonus)
//   whenReaction: it only fires while the team triggers that reaction (Ineffa's Overclocking Circuit: thunderclouds)
//   pickOne: only one source of this group fires per use; the scorer picks by the team's reactions (Columbina's
//       Gravity Interference: the Lunar reaction that built the most Gravity)
//   (per character, LUNAR_CONVERTERS below) lunarBaseBonus: { stat, perPoint, max, reactions }: their own Moonsign
//       Benediction's Base DMG bonus to their direct Lunar hits of those reactions
//   passive: { from, re, stat } the multiplier comes from a passive's text instead of the `label` row (`name` then
//       names the source; `label` still keys its hit rate and table values)
//   when: the source only hits under that condition ({ ascendantGleam: true }, like a carry hit's `when`)
//   perRotation: cast once per rotation, so its cd is at least the carry's rotation length (Yae's totems last 14s of
//     it before her Witch's Revelation, #304); an alternative can set it false
//   icd: its elemental application ICD from kit-overrides.json `icd` (#190): "none" or { reset, every }; left out:
//     the standard 2.5s / every 3rd hit
//   A hitRates entry's `alternatives` ([{ when, hits?, every?, duration?, cd?, source }]) are passed through as the
//   source's `alternatives`: the first whose `when` matches the team replaces the default rate. when.topElement: that
//   element has the most party members among Pyro, Hydro, Electro and Cryo, ties going Pyro > Hydro > Electro > Cryo
//   (Jahoda's passive 1, #175); when.radiance: the member's own Stellar family is active (their Witch's Revelation
//   done: Yae's longer totems, #304).
//   addScaling: a passive that adds a share of a stat to this hit's damage, read from its text, e.g.
//       { from: "passive2", re: /increased by (\d+)% of Citlali's Elemental Mastery/, stat: "em" } (#172); `times`: it adds
//       to each of a "×N" row's instances (Lan Yan's Burst, #252)
//   dmgBonusPer: a passive that raises this hit's DMG per point of a stat, read from its text, e.g. Dendro
//       Traveler's 0.15% per EM: { from: "passive2", re: /Razorgrass Blade by ([\d.]+)%/, stat: "em" }; written as
//       `dmgBonusPerStat: { em: 0.0015 }` (DMG Bonus added per point) (#172); `per`: the text's bonus is per that many
//       points, `max`: a pattern for its cap, written as `dmgBonusMax` (Furina's Salon Members, #482); stat "er": Energy
//       Recharge as a ratio (Alyosha, Mona); `over`: only the points past it (Nahida); `panel`: on the character screen,
//       so only without a build (Mona)
//   ownBonus: { from, re, panel } a flat DMG Bonus of their own from a passive (Xingqiu's 20% Hydro, #482)
//   dmgBonusPer's whenReaction: only while the team triggers it (Emilie's against Burning opponents, #482)
//   factorPer: { from, re, stat, per, over, max } more of the original DMG per `per` points past `over`, capped; on direct
//       Lunar hits too (Odette's Stellar Glimmer DMG, #482)
//   critRatePer: { from, re, stat, over, max } CRIT Rate per point of a stat (Nahida's Tri-Karma, #482)
//   shrine: a Burst field's bonus by teammates' elements (Nahida's Shrine of Maya, #482)
//   boost: a passive that raises the DMG of a limited number of this source's hits per use by a share of a stat, capped
//       (Durin's Primordial Fusion, #195): { from, stacks, re, per, stat, max }, regexes into its text; written as
//       `boost: { stacks, perPoint, stat, max }`
// Emilie's passive 2 (#482): "Emilie deals increased DMG to Burning opponents based on her ATK, with every 1,000 ATK
// increasing DMG dealt by 15%. The maximum DMG bonus that can be gained this way is 36%": while the team Burns (estimate:
// up throughout, as Burning's own damage is taken).
const EMILIE_P2 = { from: "passive2", re: /every 1,000 ATK increasing DMG dealt by (\d+)%/, stat: "atk", per: 1000, max: /maximum DMG bonus that can be gained this way is (\d+)%/, whenReaction: "burning" };
const COLUMBINA_LUNACY = { from: "passive1", re: /increasing her CRIT Rate by (\d+)% for/, duration: /CRIT Rate by \d+% for (\d+)s/, max: /stacked up to (\d+) times/, every: "skill: Gravity Interference: Lunar-Charged DMG", reactions: ["lunar-charged", "lunar-bloom", "lunar-crystallize"] };
const BAIZHU_P1 = { from: "passive1", re: /equal to or more than 50%, Baizhu gains (\d+)% Dendro DMG Bonus/ };
const SIGEWINNE_P1 = { from: "passive1", re: /Sigewinne gains an? (\d+)% Hydro DMG Bonus/ };
const GOROU_JUUGA = { from: "passive2", re: /Skill DMG and Crystal Collapse DMG increased by ([\d.]+)% of DEF/, stat: "def" };
const ALYOSHA_P2 = { from: "passive2", re: /by ([\d.]+)% for every 1% of his Energy Recharge/, stat: "er", per: 0.01, max: /Up to a (\d+)% increase/ };
// Mona's passive 2 (#482): "Increases Mona's Hydro DMG Bonus by a degree equivalent to 20% of her Energy Recharge rate";
// on her character screen, so only for a member without a build (`panel`).
const MONA_P2 = { from: "passive2", re: /equivalent to (\d+)% of her Energy Recharge/, stat: "er", panel: true };
// Xingqiu's passive 2 (#482): "Xingqiu gains a 20% Hydro DMG Bonus", on his character screen too.
const XINGQIU_P2 = { from: "passive2", re: /gains a (\d+)% Hydro DMG Bonus/, panel: true };
const LAUMA_P2 = { from: "passive2", re: /Elemental Skill is increased by ([\d.]+)%/, stat: "em", max: /maximum increase obtainable this way is (\d+)%/ };
const YAE_ENHANCED = { from: "passive4", re: /This effect can trigger once every ([\d.]+)s/ };
const QIQI_CD = { from: "passive4", re: /Herald of Frost is reduced to (\d+)s/ };
// Odette's Radiance (#98): after Coda at Dawn's Tolling her Dance Double's moves also deal Stellar-Conduct or Stellar
// Swirl DMG (the row's first or second value), one group each, by the team's Stellar reaction.
// Odette's passive 2 (#482): "For every 100 ATK Odette has over 1,000, her Stellar Glimmer DMG is additionally increased
// by 1.5% of the original DMG. She can deal up to 30% more additional DMG in this way."
const ODETTE_P2 = { from: "passive2", re: /her Stellar Glimmer DMG is additionally increased by ([\d.]+)%/, stat: "atk", per: 100, over: /Odette has over ([\d,]+)/, max: /up to (\d+)% more/ };
const odetteStellar = (move) =>
  ["stellar-conduct", "stellar-swirl"].map((r, pick) => ({
    talent: "skill",
    label: `"${move}" Dance Move Stellar-Conduct/Stellar Swirl DMG`,
    name: `"${move}" Dance Move ${pick ? "Stellar Swirl" : "Stellar-Conduct"} DMG (Radiance)`,
    pick,
    every: "rate",
    duration: "rate",
    cd: "CD",
    lunar: r,
    whenReaction: r,
    pickOne: `odette-${move.toLowerCase()}`,
    when: { radiance: true },
    factorPer: ODETTE_P2,
  }));
// Durin's Primordial Fusion (passive 2, #195), on both dragons.
const DURIN_FUSION = { from: "passive2", stacks: /gains (\d+) stacks of Primordial Fusion/, re: /by ([\d.]+)% of the original DMG for every 100 ATK/, per: 100, stat: "atk", max: /maximum of (\d+)% additional DMG/ };
const SUBDPS = {
  // Supports' own hits (#203): every character gets a damage profile, whatever their role. Their Skill and Burst hits,
  // from the talent tables; recurring hits at rates from the wiki's Gameplay Notes (kit-overrides.json hitRates).
  // Left out: conditional hits (Xilonen's Follow-Up Beat), and Xianyun's Starwicker (it raises teammates' plunges, a
  // buff her kit entry already has).
  Bennett: [
    { talent: "skill", label: "Press DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  "Kaedehara Kazuha": [
    { talent: "skill", label: "Press Skill DMG", hits: 1, cd: "Press CD" },
    { talent: "burst", label: "Slashing DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "DoT", hits: "rate", cd: "CD" },
    { talent: "burst", label: "Additional Elemental DMG", hits: "rate", cd: "CD" },
  ],
  // Passive 2: "Dominus Lapidis' Stone Stele, resonance, and hold DMG is increased by 1.9% of Max HP"; "Planet Befall's
  // DMG is increased by 33% of Max HP". The Hold makes the stele, which resonates on its own until the next Hold.
  Zhongli: [
    { talent: "skill", label: "Hold DMG", hits: 1, cd: "Hold CD", addScaling: [{ from: "passive2", re: /resonance, and hold DMG is increased by ([\d.]+)% of Max HP/, stat: "hp" }] },
    { talent: "skill", label: "Stone Stele/Resonance DMG", hits: "rate", cd: "Hold CD", addScaling: [{ from: "passive2", re: /resonance, and hold DMG is increased by ([\d.]+)% of Max HP/, stat: "hp" }] },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD", addScaling: [{ from: "passive2", re: /Planet Befall's DMG is increased by ([\d.]+)% of Max HP/, stat: "hp" }] },
  ],
  Xianyun: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Driftcloud Wave DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  Xilonen: [
    { talent: "skill", label: "Rush DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  Sucrose: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "DoT", hits: "rate", cd: "CD" },
    { talent: "burst", label: "Additional Elemental DMG", hits: "rate", cd: "CD" },
  ],
  // Quickswap, as KQM's guide plays them (#236): "a quick 3-hit Skill for damage and Elemental Particles every 8
  // seconds" (the Hold's 2 Initial Cutting ticks, then the Storm on release; its CD is the 8s Max Charging CD), and
  // the Burst.
  "Traveler (Anemo)": [
    { talent: "skill", label: "Initial Cutting DMG", hits: "rate", cd: "Max Charging CD" },
    { talent: "skill", label: "Initial Storm DMG", hits: 1, cd: "Max Charging CD" },
    { talent: "burst", label: "Tornado DMG", hits: "rate", cd: "CD" },
    { talent: "burst", label: "Additional Elemental DMG", hits: "rate", cd: "CD" },
  ],
  "Sangonomiya Kokomi": [
    { talent: "skill", label: "Ripple DMG", hits: "rate", cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  "Kuki Shinobu": [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    // Passive 2 (#482): Sanctifying Ring's "DMG dealt is increased by 25% of Elemental Mastery".
    { talent: "skill", label: "Grass Ring of Sanctification DMG", every: /every ([\d.]+)s/, duration: "Duration", cd: "CD", addScaling: [{ from: "passive2", re: /DMG dealt is increased by (\d+)% of Elemental Mastery/, stat: "em" }] },
    { talent: "burst", label: "Single Instance DMG", hits: "rate", cd: "CD" },
  ],
  // Lan Yan off field (#252): her Skill's thrown Feathermoon Rings "deal three instances of Anemo DMG total, even if
  // there is only one opponent" (Genshin Impact Wiki, Lan Yan, fetched 2026-10-18), her Burst's row is "×3", and
  // passive 2 adds 309% / 774% of her EM to each. Left out: the 50% absorbed-element ring hits (passive 1).
  "Lan Yan": [
    { talent: "skill", label: "Feathermoon Ring DMG", hits: 3, cd: "CD", addScaling: [{ from: "passive2", re: /equal to (\d+)% and \d+% of Lan Yan's Elemental Mastery/, stat: "em" }] },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD", addScaling: [{ from: "passive2", re: /and (\d+)% of Lan Yan's Elemental Mastery respectively/, stat: "em", times: 3 }] },
  ],
  // Raiden off field (#252; Eula, national teams): her Skill's hit, then the Eye of Stormy Judgment's coordinated attack
  // "every 0.9s per party" while the on-field character attacks, for its Duration; recast before it ends. Her Burst is
  // her own field time, not counted here.
  "Raiden Shogun": [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Coordinated ATK DMG", every: /one coordinated attack every ([\d.]+)s per party/, duration: "Duration", cd: "CD" },
  ],
  Shenhe: [
    { talent: "skill", label: "Press Skill DMG", hits: 1, cd: "Press CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "DoT", hits: "rate", cd: "CD" },
  ],
  Faruzan: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Pressurized Collapse Vortex DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  // Batch 3. Left out for want of a count: Chevreuse's Secondary Explosive Shells, Yaoyao's Burst radishes (they depend
  // on how many Yuegui are out), Layla's Shooting Stars.
  // Passive 1 (#482): "When their HP is equal to or more than 50%, Baizhu gains 25% Dendro DMG Bonus" (the active
  // character's HP). Estimate: above 50% throughout, as he heals them.
  Baizhu: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD", ownBonus: BAIZHU_P1 },
    { talent: "burst", label: "Spiritvein DMG", hits: "rate", cd: "CD", ownBonus: BAIZHU_P1 },
  ],
  // Her Overcharged Ball (#482): "Chevreuse gains 1 Overcharged Ball every time a nearby character in the party triggers an
  // Overloaded reaction, and can have up to 1": in Overloaded teams her Hold fires it each Skill, in place of Press (KQM
  // quick guide and Sportskeeda's Overloaded guide: trigger Overloaded, then Hold E). Estimate: a Ball ready every Skill.
  Chevreuse: [
    { talent: "skill", label: "Press DMG", hits: 1, cd: "CD", when: { unless: ["overloaded"] } },
    { talent: "skill", label: "Overcharged Ball DMG", hits: 1, cd: "CD", whenReaction: "overloaded" },
    { talent: "burst", label: "Explosive Grenade DMG", hits: 1, cd: "CD" },
  ],
  Diona: [
    { talent: "skill", label: "Icy Paw DMG", hits: /Rapidly fires off (\d+) Icy Paws/, cd: "Press CD" },
    // Her Witch's Revelation (passive 4, #98): three more Icy Paws when the party triggers these reactions, once per
    // 3.5s, within 20s of her Skill (cast on cooldown, so always). Estimate: the team triggers one every 3.5s.
    {
      talent: "skill",
      label: "Icy Paw DMG",
      name: "Choice Treasures Icy Paws (passive 4)",
      hits: { from: "passive4", re: /fire off (\w+) Icy Paws when/ },
      every: { from: "passive4", re: /This effect can occur once every ([\d.]+)s/ },
      duration: { from: "passive4", re: /Within (\d+)s after using/ },
      cd: "Press CD",
      when: { reactions: ["superconduct", "stellar-conduct", "swirl", "stellar-swirl"], radiance: true },
    },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Continuous Field DMG", hits: "rate", cd: "CD" },
  ],
  // Passive 2 (#482): "Inuzaka All-Round Defense: Skill DMG increased by 156% of DEF · Juuga: Forward Unto Victory:
  // Skill DMG and Crystal Collapse DMG increased by 15.6% of DEF".
  Gorou: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD", addScaling: [{ from: "passive2", re: /Inuzaka All-Round Defense: Skill DMG increased by ([\d.]+)% of DEF/, stat: "def" }] },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD", addScaling: [GOROU_JUUGA] },
    { talent: "burst", label: "Crystal Collapse DMG", every: /Generates 1 Crystal Collapse every ([\d.]+)s/, duration: "Duration", cd: "CD", addScaling: [GOROU_JUUGA] },
  ],
  Mona: [
    { talent: "skill", label: "DoT", hits: "rate", cd: "CD", dmgBonusPer: [MONA_P2] },
    { talent: "skill", label: "Explosion DMG", hits: 1, cd: "CD", dmgBonusPer: [MONA_P2] },
    { talent: "burst", label: "Illusory Bubble Explosion DMG", hits: 1, cd: "CD", dmgBonusPer: [MONA_P2] },
  ],
  Nicole: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Arcane Projection DMG", hits: "Arcane Projection Attack Count", cd: "CD" },
  ],
  "Yun Jin": [
    { talent: "skill", label: "Press DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  Yaoyao: [
    { talent: "skill", label: "White Jade Radish DMG", hits: "rate", cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  Layla: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Starlight Slug DMG", hits: "rate", cd: "CD" },
  ],
  Iansan: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  // Batch 4. Left out: Ifa's Tonicshots (his Skill is an on-field mode) and Sedation Mark (no count found), Jean's
  // field entering/exiting hits, Mika's Rimestar Flare (it needs the Flowfrost Arrow to hit several opponents).
  Barbara: [{ talent: "skill", label: "Droplet DMG", hits: "rate", cd: "CD" }],
  Candace: [
    { talent: "skill", label: "Basic DMG", hits: 1, cd: "Press CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Wave Impact DMG", hits: "Wave Instances", cd: "CD" },
    // C6 (#106): "When characters (excluding Candace herself) affected by the Prayer of the Crimson Crown ... deal
    // Elemental DMG to opponents using Normal Attacks, an attack wave will be unleashed that deals AoE Hydro DMG equal
    // to 15% of Candace's Max HP. This effect can trigger once every 2.3s and is considered Elemental Burst DMG": on the
    // carry's Normal Attacks while her Burst lasts (her Burst makes them Hydro for most weapons).
    {
      talent: "burst",
      label: "Wave Impact DMG",
      name: "Prayer of the Crimson Crown wave (C6)",
      passive: { from: "c6", re: /equal to (\d+)% of Candace's Max HP/, stat: "hp" },
      onCarryNormal: true,
      every: { from: "c6", re: /trigger once every ([\d.]+)s/ },
      duration: "Duration",
      cd: "CD",
      when: { constellation: 6 },
    },
  ],
  Charlotte: [
    { talent: "skill", label: "Photo DMG (Press)", hits: 1, cd: "CD" },
    { talent: "skill", label: "\"Snappy Silhouette\" Mark DMG", every: "\"Snappy Silhouette\" Mark Trigger Interval", duration: "\"Snappy Silhouette\" Mark Duration", cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Kamera DMG", hits: "rate", cd: "CD" },
  ],
  Dahlia: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "Skill CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  Dori: [
    { talent: "skill", label: "Troubleshooter Shot DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "After-Sales Service Round DMG", hits: /create (\d+) After-Sales Service Rounds/, cd: "CD" },
    { talent: "burst", label: "Connector DMG", every: /every ([\d.]+)s/, duration: "Duration", cd: "CD" },
  ],
  Ifa: [{ talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" }],
  Illuga: [
    { talent: "skill", label: "Press DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  Jean: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Burst DMG", hits: 1, cd: "CD" },
  ],
  Kirara: [
    { talent: "skill", label: "Tail-Flicking Flying Kick DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Cat Grass Cardamom Explosion DMG", hits: "rate", cd: "CD" },
  ],
  "Kujou Sara": [
    { talent: "skill", label: "Tengu Juurai: Ambush DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Tengu Juurai: Titanbreaker DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Tengu Juurai: Stormcluster DMG", hits: /into (\d+) consecutive bouts of Tengu Juurai: Stormcluster/, cd: "CD" },
  ],
  Mika: [{ talent: "skill", label: "Flowfrost Arrow DMG", hits: 1, cd: "CD" }],
  // Her Witch's Revelation (passive 4, #98) cuts the Skill's CD to 15s; in Radiance: Stellar-Conduct (inside a Polestar
  // Field) her Burst "deals an additional instance of Cryo DMG that is also considered Stellar-Conduct DMG".
  Qiqi: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD", alternatives: [{ when: { radiance: true }, cd: QIQI_CD }] },
    { talent: "skill", label: "Herald of Frost DMG", hits: "rate", cd: "CD", alternatives: [{ when: { radiance: true }, cd: QIQI_CD }] },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Stellar-Conduct DMG", hits: 1, cd: "CD", lunar: "stellar-conduct", when: { reaction: "stellar-conduct", radiance: true } },
    // Her Revelation Herald (#482, kit-overrides.json): "If your current active character hits an opponent with an attack,
    // the Herald of Frost will perform a coordinated attack on the opponent": once per "Herald of Frost Coordinated Attack
    // CD" (2.2s) over the Herald's Duration (estimate: the carry hits in every 2.2s).
    {
      talent: "skill",
      label: "Herald of Frost Coordinated Attack DMG",
      every: "Herald of Frost Coordinated Attack CD",
      duration: "Duration",
      cd: "CD",
      when: { radiance: true },
      alternatives: [{ when: { radiance: true }, cd: QIQI_CD }],
    },
  ],
  Sayu: [
    { talent: "skill", label: "Fuufuu Whirlwind Kick Press DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill Activation DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Muji-Muji Daruma DMG", hits: "rate", cd: "CD" },
  ],
  Thoma: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    // Passive 2 (#482): "DMG dealt by Crimson Ooyoroi's Fiery Collapse is increased by 2.2% of Thoma's Max HP".
    {
      talent: "burst",
      label: "Fiery Collapse DMG",
      onCarryNormal: true,
      every: /Fiery Collapse can be triggered once every ([\d.]+)s/,
      duration: "Scorching Ooyoroi Duration",
      cd: "CD",
      addScaling: [{ from: "passive2", re: /increased by ([\d.]+)% of Thoma's Max HP/, stat: "hp" }],
    },
  ],
  "Traveler (Electro)": [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Falling Thunder DMG", onCarryNormal: true, every: /One instance of Falling Thunder can be generated every ([\d.]+)s/, duration: "Duration", cd: "CD" },
  ],
  Vodyanitsa: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "Skill CD" },
    { talent: "skill", label: "Horn of Spring's Call DMG", every: "Horn of Spring's Call Attack Interval", duration: "Duration", cd: "Skill CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  // Off field Mitya taps for the Steady State core (Game8: off-field support). Its Gradient Beacon hits (EM, Stellar-
  // Conduct reaction DMG) depend on how many beacons the team makes: his carry model (#458) adds them.
  Mitya: [
    { talent: "skill", label: "Tap Skill DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Steady State Core DMG", every: "rate", duration: "rate", cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  // His special Charged Attack (Point-Blank Bombardment) after each Skill (genshin-build.com, from prydwen.gg: "Skill and
  // special Charged Attack"): the Skill's 40 Impact Momentum is enough for it. Its Offensive Directive is a SPEC buff (#458).
  Valeriy: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "normal", label: "Direct-Fire Mortar: Point-Blank Bombardment DMG", hits: 1, cd: { talent: "skill", label: "CD" } },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Thunderburst Shell DMG", hits: "rate", cd: "CD" },
  ],
  Xinyan: [
    { talent: "skill", label: "Swing DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Pyro DoT", hits: "rate", cd: "CD" },
  ],
  Aino: [
    { talent: "skill", label: "Stage 1 DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Stage 2 DMG", hits: 1, cd: "CD" },
    // Passive 2 (#172): "Aino's Elemental Burst DMG is increased by 50% of her Elemental Mastery" (every water ball).
    {
      talent: "burst",
      label: "Water Ball DMG",
      hits: "rate",
      cd: "CD",
      addScaling: [{ from: "passive2", re: /Elemental Burst DMG is increased by (\d+)% of her Elemental Mastery/, stat: "em" }],
    },
  ],
  // Off-field Albedo is mostly his Solar Isotoma (#186); his Burst only where he casts it (ALBEDO_BURST_TEAMS).
  Albedo: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "Duration" },
    { talent: "skill", label: "Transient Blossom DMG", every: /generated once every (\d+)s/, duration: "Duration", cd: "Duration" },
    { talent: "burst", label: "Burst DMG", hits: 1, cd: "CD", when: { carryReactions: ALBEDO_BURST_TEAMS } },
    { talent: "burst", label: "Fatal Blossom DMG", hits: /(\d+) Fatal Blossoms/, cd: "CD", when: { carryReactions: ALBEDO_BURST_TEAMS } },
  ],
  // Passive 2 (#482): "Increases the DMG Alyosha deals with his Elemental Skill and Elemental Burst by 0.35% for every 1%
  // of his Energy Recharge. Up to a 70% increase", on all of these.
  Alyosha: [
    { talent: "skill", label: "Press DMG", hits: 1, cd: "CD", dmgBonusPer: [ALYOSHA_P2] },
    { talent: "burst", label: "Fulgurite Hunting Field DMG", every: /Every (\d+)s, deals/, duration: "Duration", cd: "CD", dmgBonusPer: [ALYOSHA_P2] },
    { talent: "burst", label: "Tugarin DMG", every: /maul them every (\d+)s/, duration: "Duration", cd: "CD", dmgBonusPer: [ALYOSHA_P2] },
  ],
  Amber: [
    { talent: "skill", label: "Explosion DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Total Fiery Rain DMG", hits: 1, cd: "CD" },
  ],
  Beidou: [
    { talent: "skill", label: "Base DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Lightning DMG", onCarryNormal: true, perSecond: /A maximum of (\d+) lightning discharge can be triggered per second/, duration: "Duration", cd: "CD" },
  ],
  Chiori: [
    { talent: "skill", label: "Upward Sweep Attack DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Tamoto DMG", every: "Tamoto Attack Interval", duration: "Tamoto Duration", cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  Chongyun: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: /summons (\d+) giant spirit blades/, cd: "CD" },
  ],
  Citlali: [
    { talent: "skill", label: "Obsidian Tzitzimitl DMG", hits: 1, cd: "CD" },
    // Passive 2 (#172): "Frostfall Storm DMG is increased by 90% of Citlali's Elemental Mastery" during her Skill,
    // "Ice Storm DMG is increased by 1200%" during her Burst: both hits only exist then.
    {
      talent: "skill",
      label: "Frostfall Storm DMG",
      hits: "rate", // limited by her Nightsoul points (kit-overrides.json)
      cd: "CD",
      addScaling: [{ from: "passive2", re: /Frostfall Storm DMG is increased by (\d+)% of Citlali's Elemental Mastery/, stat: "em" }],
    },
    {
      talent: "burst",
      label: "Ice Storm DMG",
      hits: 1,
      cd: "CD",
      addScaling: [{ from: "passive2", re: /Ice Storm DMG is increased by (\d+)% of Citlali's Elemental Mastery/, stat: "em" }],
    },
    { talent: "burst", label: "Spiritvessel Skull DMG", hits: 1, cd: "CD" },
  ],
  // Passive 1 (#482): "When triggering Gravity Interference, Columbina gains the Lunacy effect, increasing her CRIT Rate
  // by 5% for 10s. This effect can be stacked up to 3 times": one per Gravity Interference (every 6s, kit-overrides.json),
  // so 10/6 stacks on average, on all her hits in teams with a Lunar reaction (Gravity Interference needs one).
  Columbina: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD", ownCrit: COLUMBINA_LUNACY },
    { talent: "skill", label: "Gravity Ripple: Continuous DMG", every: "rate", duration: "Gravity Ripple Duration", cd: "CD", ownCrit: COLUMBINA_LUNACY },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD", ownCrit: COLUMBINA_LUNACY },
    // Gravity Interference (#151): one kind per trigger, the Lunar reaction that built the most Gravity. Rate: every
    // 6s at C0 (kit-overrides.json); KeqingMains' Columbina quick guide (accessed 2026-10-12): C2 "decreases the
    // interval between each Gravity Interference attack from 6s to around 4.5s", and the type is "based on the most
    // frequent Lunar Reaction".
    ...["Lunar-Charged", "Lunar-Bloom", "Lunar-Crystallize"].map((r) => ({
      talent: "skill",
      label: `Gravity Interference: ${r} DMG`,
      every: "rate",
      duration: "Gravity Ripple Duration",
      cd: "CD",
      lunar: r.toLowerCase(),
      whenReaction: r.toLowerCase(),
      pickOne: "Gravity Interference",
      ownCrit: COLUMBINA_LUNACY,
    })),
  ],
  Collei: [
    { talent: "skill", label: "Skill DMG", hits: 2, cd: "CD" }, // out and back ("dealing Dendro DMG once again")
    { talent: "burst", label: "Explosion DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Leap DMG", hits: "rate", cd: "CD" },
  ],
  Dehya: [
    { talent: "skill", label: "Indomitable Flame DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Field DMG", every: /This effect can be triggered once every ([\d.]+)s/, duration: "Field Duration", cd: "CD" },
    { talent: "burst", label: "Flame-Mane's Fist DMG", hits: "rate", cd: "CD" },
    { talent: "burst", label: "Incineration Drive DMG", hits: 1, cd: "CD" },
  ],
  Durin: [
    // Two forms (#316): his Burst and dragon follow the state his Skill or Normal Attack puts him in. Purity (White Flame)
    // by default; Darkness (Dark Decay) where his own Vaporize and Melt are the point: passive 1 gives Dark Decay "Durin's
    // Vaporize DMG is increased by 40% and his Melt DMG is increased by 40%" (+75% of that at Secret Rite: passive 4),
    // while White Flame's RES shred needs Burning, Overloaded, Pyro Swirl or Pyro Crystallize, so Darkness only in teams
    // with Vaporize or Melt and none of those (estimate: both kinds of team keep Purity). Genshin Impact Wiki, Durin,
    // fetched 2026-10-22.
    { talent: "skill", label: "Transmutation: Confirmation of Purity DMG", hits: 1, cd: "CD", pickOne: "durin-skill" },
    { talent: "burst", label: "Principle of Purity: As the Light Shifts DMG", hits: 1, cd: "CD", pickOne: "durin-burst" },
    // Passive 2 (#195): each Burst gives 10 Primordial Fusion stacks; a dragon hit uses one for "3% of the original DMG
    // for every 100 ATK", up to 75%: 10 of the ~18 hits per Burst.
    {
      talent: "burst",
      label: "Dragon of White Flame DMG",
      every: "rate",
      duration: "Dragon of White Flame Duration",
      cd: "CD",
      pickOne: "durin-dragon",
      boost: DURIN_FUSION,
    },
    ...[
      { talent: "skill", label: "Transmutation: Denial of Darkness DMG", hits: 1, cd: "CD", pickOne: "durin-skill" },
      { talent: "burst", label: "Principle of Darkness: As the Stars Smolder DMG", hits: 1, cd: "CD", pickOne: "durin-burst" },
      // Single target, every 1.25s (kit-overrides.json hitRates); Primordial Fusion boosts it too (passive 2).
      { talent: "burst", label: "Dragon of Dark Decay DMG", every: "rate", duration: "Dragon of Dark Decay Duration", cd: "CD", pickOne: "durin-dragon", boost: DURIN_FUSION },
      // C1 (#450), Principle of Darkness: "Durin gains 20 stacks of Cycle of Enlightenment lasting 20s. When Durin deals
      // Elemental Burst DMG, 2 stacks of Cycle of Enlightenment will be consumed to increase the DMG dealt by 150% of
      // Durin's ATK": 10 of his Burst DMG hits per Burst (the dragon's attacks are Burst DMG), as its own hits.
      {
        talent: "burst",
        label: "Dragon of Dark Decay DMG",
        name: "Cycle of Enlightenment (C1, Darkness)",
        passive: { from: "c1", re: /2 stacks of Cycle of Enlightenment will be consumed to increase the DMG dealt by (\d+)% of Durin's ATK/, stat: "atk" },
        hits: 10,
        cd: "CD",
        constellation: 1,
      },
    ].map(({ constellation, ...src }) => ({
      ...src,
      when: { reactions: ["vaporize", "melt"], unless: ["burning", "overloaded", "swirl", "crystallize"], ...(constellation ? { constellation } : {}) },
      reactionBonus: [
        { from: "passive1", re: /Vaporize DMG is increased by (\d+)%/, reactions: ["vaporize", "melt"] },
        { from: "passive1", re: /Vaporize DMG is increased by (\d+)%/, times: { from: "passive4", re: /\(except for Duration\) by (\d+)%/ }, reactions: ["vaporize", "melt"], when: { secretRite: true } },
      ],
    })),
  ],
  // Burning teams (#482): "When nearby opponents are affected by Burning, they will give off Scents at intervals, and 1
  // Scent can be created this way every 2s. [...] The Lumidouce Case will level up after gathering 2 of them" and fire 2
  // Puffs. Passive 1: "Each time it collects 2 Scents, the Level 2 Lumidouce Case will consume Scents and release Cleardew
  // Cologne that deals AoE Dendro DMG equal to 600% of Emilie's ATK" ("not considered Elemental Skill DMG"). Estimate,
  // with Burning from the cast and one opponent: Scents at 2s and 4s level the Case up, so 4s at Level 1 and the rest of
  // her 14s Skill CD at Level 2 (a new Case starts at Level 1); Scents at 6/8s and 10/12s release 2 Colognes per cast.
  Emilie: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "Skill CD", dmgBonusPer: [EMILIE_P2] },
    { talent: "skill", label: "Level 1 Lumidouce Case Attack DMG", every: "rate", duration: "Lumidouce Case Duration", cd: "Skill CD", dmgBonusPer: [EMILIE_P2] },
    { talent: "skill", label: "Level 2 Lumidouce Case Attack DMG", every: "rate", duration: "rate", cd: "Skill CD", whenReaction: "burning", dmgBonusPer: [EMILIE_P2] },
    {
      talent: "skill",
      label: "Cleardew Cologne",
      name: "Cleardew Cologne (passive 1)",
      passive: { from: "passive1", re: /equal to (\d+)% of Emilie's ATK/, stat: "atk" },
      hits: 2,
      cd: "Skill CD",
      asPassive: true,
      whenReaction: "burning",
      dmgBonusPer: [EMILIE_P2],
    },
    { talent: "skill", label: "Spiritbreath Thorn DMG", every: "Spiritbreath Thorn Interval", duration: "Lumidouce Case Duration", cd: "Skill CD", dmgBonusPer: [EMILIE_P2] },
    // Dew falls every 0.3s, but one opponent can be targeted only every 0.7s: that's the single-target rate.
    { talent: "burst", label: "Level 3 Lumidouce Case Attack DMG", every: /1 opponent can become the target every ([\d.]+) seconds/, duration: "Level 3 Lumidouce Case Duration", cd: "CD", dmgBonusPer: [EMILIE_P2] },
  ],
  Escoffier: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "Press CD" },
    { talent: "skill", label: "Frosty Parfait DMG", every: "rate", duration: "Cold Storage Mode Duration", cd: "Press CD" },
    { talent: "skill", label: "Surging Blade DMG", every: "Surging Blade CD Interval", duration: "Cold Storage Mode Duration", cd: "Press CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    // C6 (#106): "When your party's active character's Normal, Charged, or Plunging Attacks hit opponents, Cooking Mek:
    // Cold Storage Mode will fire off another Special-Grade Frosty Parfait, dealing 500% of Escoffier's ATK as AoE Cryo
    // DMG. This DMG is considered Elemental Skill DMG ... once every 0.5s, and this effect can be triggered 6 times
    // within the duration of one Cooking Mek: Cold Storage Mode": all 6 per Skill (estimate: the carry attacks often
    // enough; read as Normal Attacks, like Xingqiu's swords).
    {
      talent: "skill",
      label: "Frosty Parfait DMG",
      name: "Special-Grade Frosty Parfait (C6)",
      passive: { from: "c6", re: /dealing (\d+)% of Escoffier's ATK/, stat: "atk" },
      hits: { from: "c6", re: /can be triggered (\d+) times within the duration/ },
      onCarryNormal: true,
      cd: "Press CD",
      when: { constellation: 6 },
    },
  ],
  Fischl: [
    { talent: "skill", label: "Summoning DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Oz's ATK DMG", every: "rate", duration: "rate", cd: "CD" },
    { talent: "burst", label: "Falling Thunder DMG", hits: 1, cd: "CD" },
    // Passive 2 (#482): "If your current active character triggers an Electro-related Elemental Reaction when Oz is on
    // the field, the opponent shall be stricken with Thundering Retribution that deals Electro DMG equal to 80% of
    // Fischl's ATK": one per reacting carry hit while Oz is out (kit-overrides.json hitRates: 20s of 25s), at most once
    // every 0.5s, Spread excluded (Jessie, 2026-12-11, in-game text), when the carry's combo reaction is Electro-related. Not Skill DMG. Left out: Electro Swirl and Electro Crystallize (which
    // element is swirled isn't modeled) and reactions other than the carry's main one (estimate).
    {
      talent: "skill",
      label: "Thundering Retribution",
      name: "Thundering Retribution (passive 2)",
      passive: { from: "passive2", re: /equal to (\d+)% of Fischl's ATK/, stat: "atk" },
      every: "rate",
      duration: "rate",
      cd: "CD",
      asPassive: true,
      perCarryReaction: ["aggravate", "quicken", "overloaded", "electrocharged", "superconduct", "hyperbloom", "lunar-charged", "stellar-conduct"],
    },
  ],
  Furina: [
    { talent: "skill", label: "Ousia Bubble DMG", hits: 1, cd: "CD" },
    ...["Gentilhomme Usher DMG", "Surintendante Chevalmarin DMG", "Mademoiselle Crabaletta DMG"].map((label) => ({
      talent: "skill",
      label,
      every: "rate",
      duration: "Duration",
      cd: "CD",
      times: /(\d+)% of their original DMG/, // the 4-character value of "110%/120%/130%/140%"
      // Only members above 50% HP count, and the Salon drains them to 50%: without another healer they stay there
      // after the first rotation, so the bonus needs a healer (#130), like her Fanfare ceiling.
      timesNeedsHealer: true,
      // Passive 2 (#482): "Every 1,000 points of Furina's Max HP can [...] increase Salon Members' DMG dealt by 0.7%, up
      // to a maximum of 28%."
      dmgBonusPer: [{ from: "passive2", re: /increase Salon Members' DMG dealt by ([\d.]+)%/, stat: "hp", per: 1000, max: /Salon Members' DMG dealt by [\d.]+%, up to a maximum of (\d+)%/ }],
    })),
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  Ineffa: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Birgitta Discharge DMG", every: "rate", duration: "Birgitta Duration", cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    // Overclocking Circuit (#151): with thunderclouds nearby, each Discharge adds an attack "considered Lunar-Charged
    // DMG" (passive 1), so it shares the Discharge's rate.
    {
      talent: "skill",
      label: "Birgitta Discharge DMG",
      name: "Overclocking Circuit (passive 1)",
      passive: { from: "passive1", re: /equal to (\d+)% of Ineffa's ATK/, stat: "atk" },
      every: "rate",
      duration: "Birgitta Duration",
      cd: "CD",
      lunar: "lunar-charged",
      whenReaction: "lunar-charged",
    },
  ],
  Jahoda: [
    { talent: "skill", label: "Filled Treasure Flask DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    // The robots only deal damage at Ascendant Gleam (KQM), so the source carries that condition (#100).
    { talent: "burst", label: "Purrsonal Coordinated Assistance Robot DMG", hits: "rate", cd: "CD", when: { ascendantGleam: true } },
  ],
  Kachina: [
    // Passive 2 (#482): "Turbo Twirly's DMG is increased by 20% of Kachina's DEF".
    { talent: "skill", label: "Turbo Twirly Independent DMG", every: "rate", duration: "rate", cd: "CD", addScaling: [{ from: "passive2", re: /increased by (\d+)% of Kachina's DEF/, stat: "def" }] },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  Kaeya: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: "rate", cd: "CD" },
  ],
  // Passive 2 (#482): "DMG dealt by her Elemental Skill is increased by 0.04%. The maximum increase obtainable this way is
  // 32%", per point of EM: on her Skill's regular hits (direct Lunar hits take no DMG Bonus).
  Lauma: [
    { talent: "skill", label: "Press DMG", hits: 1, cd: "CD", dmgBonusPer: [LAUMA_P2] },
    { talent: "skill", label: "Frostgrove Sanctuary Attack DMG", every: "rate", duration: "Frostgrove Sanctuary Duration", cd: "CD", dmgBonusPer: [LAUMA_P2] },
    // Her Hold (#430): "Lauma consumes all Verdant Dew and intones a Hymn of Eternal Rest, dealing one regular instance of
    // AoE Dendro DMG and another instance of AoE Dendro DMG that is considered Lunar-Bloom DMG" (wiki Lauma, fetched
    // 2026-10-31), the second at "2-Hit Hold DMG" of EM per Verdant Dew, "a maximum of 3 Verdant Dew" a cast. The party
    // gets 1 Dew every 2.5s after a Lunar-Bloom (wiki Lunar-Bloom), so a team that keeps triggering it has 3 by her 12s
    // cooldown (worked out here). The regular hit (1-Hit Hold DMG) replaces Press DMG then; Press stays (estimate).
    {
      talent: "skill",
      label: "2-Hit Hold DMG",
      hits: 1,
      times: /a maximum of (\d+) Verdant Dew can be consumed/,
      cd: "CD",
      lunar: "lunar-bloom",
      whenReaction: "lunar-bloom",
    },
  ],
  Linnea: [
    { talent: "skill", label: "Lumi Pound-Pound Pummeler DMG", every: "rate", duration: "Lumi Duration", cd: "CD" },
    // With Moondrifts nearby, Lumi "will also deal AoE Geo DMG to nearby enemies, which will be considered
    // Lunar-Crystallize Reaction DMG" (Skill text): her Heavy Overdrive Hammer (wiki, rate in kit-overrides.json; #186).
    {
      talent: "skill",
      label: "Lumi Heavy Overdrive Hammer DMG",
      every: "rate",
      duration: "Lumi Duration",
      cd: "CD",
      lunar: "lunar-crystallize",
      whenReaction: "lunar-crystallize",
    },
  ],
  Lisa: [
    { talent: "skill", label: "Stack 3 Conductive Hold DMG", hits: 1, cd: "Holding CD" },
    { talent: "burst", label: "Discharge DMG", hits: "rate", cd: "CD" },
  ],
  // Passive 2 (#482): "After the Bogglecat Box [...] performs Elemental Conversion, Lynette's Elemental Burst will deal
  // 15% more DMG": on the Vivid Shots, which only fire after it. Left out: the Box's own hits after its conversion (when
  // it converts isn't modeled).
  Lynette: [
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Bogglecat Box DMG", hits: "rate", cd: "CD" },
    { talent: "burst", label: "Vivid Shot DMG", hits: "rate", cd: "CD", ownBonus: { from: "passive2", re: /Elemental Burst will deal (\d+)% more DMG/ } }, // once it absorbs Hydro/Pyro/Cryo/Electro
  ],
  Nahida: [
    { talent: "skill", label: "Hold DMG", hits: 1, cd: "Seed of Skandha Duration" },
    {
      talent: "skill",
      label: "Tri-Karma Purification DMG",
      every: "Tri-Karma Purification Trigger Interval",
      duration: "Seed of Skandha Duration",
      cd: "Hold CD",
      needsReaction: /(After you trigger Elemental Reactions on opponents)/,
      // Passive 2 (#482): "Each point of Nahida's Elemental Mastery beyond 200 will grant 0.1% Bonus DMG and 0.03% CRIT
      // Rate to Tri-Karma Purification [...] A maximum of 80% Bonus DMG and 24% CRIT Rate".
      dmgBonusPer: [{ from: "passive2", re: /beyond 200 will grant ([\d.]+)% Bonus DMG/, stat: "em", over: 200, max: /maximum of (\d+)% Bonus DMG/ }],
      critRatePer: { from: "passive2", re: /Bonus DMG and ([\d.]+)% CRIT Rate/, stat: "em", over: 200, max: /Bonus DMG and (\d+)% CRIT Rate can be granted/ },
      // Her Burst's Shrine of Maya (#482), by Pyro and Electro teammates (1 or 2+): more Tri-Karma DMG, a shorter interval.
      // Its 15s field outlasts its 13.5s CD, so it is up whenever her Burst is (the rotations her Energy funds).
      shrine: { talent: "burst", elements: ["Pyro"], labels: ["Pyro: DMG Bonus|1 Character", "Pyro: DMG Bonus|2 Characters"], intervalElements: ["Electro"], intervalLabels: ["Electro: Trigger Interval Decrease|1 Character", "Electro: Trigger Interval Decrease|2 Characters"] },
    },
  ],
  Nilou: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Luminous Illusion/Water Wheel DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Lingering Aeon DMG", hits: 1, cd: "CD" },
  ],
  Odette: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: '"Plume" Dance Move DMG', every: "rate", duration: "Solo Dance Double Duration", cd: "CD" },
    { talent: "skill", label: '"Wing" Dance Move DMG', every: "rate", duration: "Solo Dance Double Duration", cd: "CD" },
    { talent: "skill", label: "Coda at Dawn's Tolling Stellar-Conduct/Stellar Swirl DMG", hits: 1, cd: "Coda at Dawn's Tolling CD", factorPer: ODETTE_P2 },
    ...odetteStellar("Plume"),
    ...odetteStellar("Wing"),
    { talent: "burst", label: "Slash DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Final Slash DMG", hits: 1, cd: "CD" },
  ],
  Ororon: [
    { talent: "skill", label: "Spirit Orb DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Ritual DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Soundwave Collision DMG", hits: "rate", cd: "CD" },
  ],
  Prune: [
    { talent: "skill", label: "Ring-A-Ding-Ding! Hexhunter Chime DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Witchlure Bell DMG", hits: "rate", cd: "CD" },
    // Passive 1 (#482): during her Burst, a Witchlure Bell hit that "triggers Swirl or Stellar Swirl" also summons "a
    // Banehunter Oathhammer that will deal 150% of Prune's ATK", "considered Elemental Burst DMG". Estimate: every Bell
    // hit swirls in Swirl and Stellar Swirl teams (6 per Burst, as the Bell). Left out: its converted element (it is
    // read as her Anemo).
    {
      talent: "burst",
      label: "Witchlure Bell DMG",
      name: "Banehunter Oathhammer (passive 1)",
      passive: { from: "passive1", re: /deal (\d+)% of Prune's ATK/, stat: "atk" },
      hits: "rate",
      cd: "CD",
      when: { reactions: ["swirl", "stellar-swirl"] },
    },
  ],
  Rosaria: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Ice Lance DoT", hits: "rate", cd: "CD" },
  ],
  // Passive 1 (#482): "Semi-Strict Bedrest" for 18s after her Skill, "Sigewinne gains an 8% Hydro DMG Bonus". Estimate:
  // her Burst lands within those 18s (Skill then Burst). Left out: Convalescence's flat DMG on off-field teammates' Skills.
  Sigewinne: [
    { talent: "skill", label: "Bolstering Bubblebalm DMG", hits: /After bouncing (\d+) times/, cd: "CD", ownBonus: SIGEWINNE_P1 },
    { talent: "burst", label: "Skill DMG", every: "rate", duration: "Duration", cd: "CD", ownBonus: SIGEWINNE_P1 },
  ],
  // Passive 2 Verdant Luxury (#172): "Every point of Elemental Mastery ... increases the DMG dealt by Razorgrass Blade
  // by 0.15% and the DMG dealt by Surgent Manifestation by 0.1%" (Skill and Burst).
  "Traveler (Dendro)": [
    {
      talent: "skill",
      label: "Skill DMG",
      hits: 1,
      cd: "CD",
      dmgBonusPer: [{ from: "passive2", re: /DMG dealt by Razorgrass Blade by ([\d.]+)%/, stat: "em" }],
    },
    {
      talent: "burst",
      label: "Lea Lotus Lamp Attack DMG",
      hits: "rate",
      cd: "CD",
      dmgBonusPer: [{ from: "passive2", re: /DMG dealt by Surgent Manifestation by ([\d.]+)%/, stat: "em" }],
    },
  ],
  "Traveler (Pyro)": [
    { talent: "skill", label: "Blazing Threshold", every: "rate", duration: "rate", cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
  ],
  "Traveler (Geo)": [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "DMG Per Shockwave", hits: "rate", cd: "CD" },
  ],
  // Off-field: the Frostpierce Star's ice crystals and the Burst's javelin strikes (not the 2 extra strikes at 8
  // Frostglow, which on-field Stellar-Conduct play builds). Under Radiance: Stellar-Conduct the crystals follow the
  // Traveler's own attacks instead, which is on-field play (#136).
  "Traveler (Cryo)": [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "skill", label: "Ice Crystal DMG", every: "rate", duration: "Frostpierce Star Duration", cd: "CD" },
    { talent: "burst", label: "Ice Javelin DMG", hits: "No. of Strikes in Attack", cd: "CD" },
  ],
  Venti: [
    { talent: "skill", label: "Press DMG", hits: 1, cd: "Press CD" },
    // Secret Rite (passive 4, #98): "for 4s after a nearby active character triggers a Swirl reaction ... Venti's Stormeye
    // deals 135% of its original DMG". Estimate: a carry who Swirls does so often enough to keep it up all Burst long.
    {
      talent: "burst",
      label: "DoT",
      hits: "rate",
      cd: "CD",
      factor: { from: "passive4", re: /Venti's Stormeye deals (\d+)% of its original DMG/, when: { secretRite: true, carryReactions: ["swirl", "stellar-swirl"] } },
    },
    // The element his Stormeye absorbs (#482), as Kazuha's: kit-overrides.json hitRates, 14 ticks (estimate).
    { talent: "burst", label: "Additional Elemental DMG", hits: "rate", cd: "CD" },
  ],
  Xiangling: [
    { talent: "skill", label: "Flame DMG", hits: "rate", cd: "CD" },
    { talent: "burst", label: "1-Hit Swing DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "2-Hit Swing DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "3-Hit Swing DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Pyronado DMG", hits: "rate", cd: "CD" },
  ],
  Xingqiu: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD", ownBonus: XINGQIU_P2 },
    { talent: "burst", label: "Sword Rain DMG", onCarryNormal: true, every: "rate", hits: "rate", duration: "Duration", cd: "CD", ownBonus: XINGQIU_P2 },
  ],
  // Off-field Yae is her three Sesshou Sakura (#304). KQM's quick guide (https://keqingmains.com/q/yae-quickguide/,
  // fetched 2026-10-21): "Most of the time, Yae only uses her Elemental Skill and ignores her Burst", "Despite looking
  // powerful, Yae's Burst is often a DPS loss", and in Alhaitham's team "Yae should skip her Burst entirely": her Burst
  // (Skill DMG + 3 Tenko Thunderbolts, every 22s, about a third of her damage) is left out. With her Witch's Revelation
  // (Edict of Cleansing, passive 4) "the duration of each Skill turret is permanently increased from 14 to 24s, allowing
  // full uptime in most of Yae's teams without having to refresh her Skill", and "Yae's Burst no longer consumes her
  // Skill totems": three totems always up, 8 strikes each per 24s (hitRates `alternatives`, when her Witch's Revelation
  // is done). Without it, 5 per 14s (the wiki) and no Burst (Jessie, 2026-10-21: "she almost never uses her burst").
  // Passive 2 Enlightened Blessing: "Every
  // point of Elemental Mastery Yae Miko possesses will increase Sesshou Sakura DMG by 0.15%". Left out: passive 1's
  // extra 40% ATK strike on recasting her Skill with 3 totems out (~3 per rotation, ~+3%, estimate) and passive 4's
  // Superconduct/Stellar-Conduct-enhanced strikes (kit.json stellar).
  "Yae Miko": [
    {
      talent: "skill",
      label: "Sesshou Sakura DMG: Level 3",
      hits: "rate",
      times: /A maximum of (\d+) Sesshou Sakura/,
      cd: "Duration",
      perRotation: true, // before her Witch's Revelation: cast once per rotation, up for 14s of it
      dmgBonusPer: [{ from: "passive2", re: /increase Sesshou Sakura DMG by ([\d.]+)%/, stat: "em" }],
    },
    // Her Witch's Revelation (passive 4, #98): after a party Superconduct or Stellar-Conduct, her next strike deals 80% of
    // her ATK more, once per 2.5s; in Radiance: Stellar-Conduct each such strike adds 200% of her ATK as Stellar-Conduct
    // DMG. Her totems are then always up (24s), so one every 2.5s. Estimate: the team triggers one between strikes.
    {
      talent: "skill",
      label: "Sesshou Sakura DMG: Level 3",
      name: "Edict of Cleansing enhanced strike (passive 4)",
      passive: { from: "passive4", re: /DMG dealt is increased at (\d+)% of Yae Miko's ATK/, stat: "atk" },
      every: YAE_ENHANCED,
      duration: "Duration",
      cd: "Duration",
      dmgBonusPer: [{ from: "passive2", re: /increase Sesshou Sakura DMG by ([\d.]+)%/, stat: "em" }],
      when: { reactions: ["superconduct", "stellar-conduct"], radiance: true },
    },
    {
      talent: "skill",
      label: "Sesshou Sakura DMG: Level 3",
      name: "Edict of Cleansing Stellar-Conduct strike (Radiance)",
      passive: { from: "passive4", re: /additional instance of Electro DMG at (\d+)% of Yae Miko's ATK/, stat: "atk" },
      every: YAE_ENHANCED,
      duration: "Duration",
      cd: "Duration",
      lunar: "stellar-conduct",
      when: { reaction: "stellar-conduct", radiance: true },
    },
  ],
  Yelan: [
    { talent: "skill", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Skill DMG", hits: 1, cd: "CD" },
    { talent: "burst", label: "Exquisite Throw DMG", onCarryNormal: true, every: /Can occur once every (second)/, duration: "Duration", cd: "CD" },
    // C6 (#106): after her Burst "all of Yelan's Normal Attacks will be special Breakthrough Barbs ... dealing 156% of a
    // normal Breakthrough Barb's DMG. The Mastermind state lasts 20s and will be cleared after Yelan fires 5 arrows": 5
    // per Burst. Estimate: she fires them on a swap-in each rotation (their field time is left out); KQM counts them as
    // Charged Attack DMG, read here by her Normal Attack talent.
    {
      talent: "normal",
      label: "Breakthrough Barb DMG",
      name: "Mastermind Breakthrough Barbs (C6)",
      ofText: { from: "c6", re: /dealing (\d+)% of a normal Breakthrough Barb's DMG/ },
      hits: { from: "c6", re: /cleared after Yelan fires (\d+) arrows/ },
      cd: { talent: "burst", label: "CD" },
      burstFunded: true,
      when: { constellation: 6 },
    },
  ],
};

// A table row's multiplier per stat, at TALENT_LEVEL: "{p1:P} ATK+{p2:P} DEF" -> { atk, def }, "{p:F2P} Max HP" -> { hp },
// "{p1:P}+{p2:P}" (two hits) -> their sum, "... ×3" -> three times, "({a} ATK+{b} EM)×2" -> both twice.
// "{a}/{b}" lists alternatives (Low/High Plunge, Raiden's Initial/per-stack Resolve): `pick` chooses one (default
// the first); a stat word only after the last alternative ("{a}/{b} Max HP") applies to all of them.
const STAT_WORDS = [
  [/^Max HP/, "hp"],
  [/^DEF/, "def"],
  [/^Elemental Mastery/, "em"],
  [/^ATK/, "atk"],
];
// `term`: one hit of a row that sums two ("{a}+{b}": Varka's dual-wielded claymores, #233), by its place in the row.
function scalingOf(attrs, label, id, pick = 0, term = undefined) {
  const entry = attrs.labels.find((l) => l.split("|")[0].trim() === label);
  if (!entry) throw new Error(`${id}: no talent label "${label}" (labels: ${attrs.labels.join("; ")})`);
  const format = entry.slice(entry.indexOf("|") + 1).replace(/[()]/g, "");
  const alts = format.split(/(?<=\}[^{}]*)\/(?=[^{}]*\{)/);
  if (pick >= alts.length) throw new Error(`${id}: label "${label}" has no alternative ${pick}`);
  let alt = alts[pick];
  const shared = alts[alts.length - 1].slice(alts[alts.length - 1].lastIndexOf("}") + 1).replace(/\s*[×x]\s*\d+\s*$/, "");
  if (!alt.slice(alt.lastIndexOf("}") + 1).replace(/\s*[×x]\s*\d+\s*$/, "").trim()) alt = alt.replace(/(\s*[×x]\s*\d+\s*)?$/, shared + "$1");
  const times = Number(alt.match(/[×x]\s*(\d+)\s*$/)?.[1] ?? 1);
  alt = alt.replace(/\s*[×x]\s*\d+\s*$/, "");
  const out = {};
  // "{a}+{b}" with no stat words between them are hits of the same stat; a stat word after a value names its stat.
  let terms = [...alt.matchAll(/\{(param\d+):[^}]*\}\s*([^{+]*)/g)];
  if (term !== undefined) {
    if (term >= terms.length) throw new Error(`${id}: label "${label}" has no term ${term}`);
    terms = [terms[term]];
  }
  let pending = [];
  for (const [, key, words] of terms) {
    const value = attrs.parameters[key]?.[TALENT_LEVEL - 1];
    if (value === undefined) throw new Error(`${id}: label "${label}" has no level ${TALENT_LEVEL} value for ${key}`);
    pending.push(value);
    const w = words.trim();
    if (!w && terms[terms.length - 1][1] !== key) continue; // a bare term: its stat comes later (or ATK)
    const stat = STAT_WORDS.find(([re]) => re.test(w))?.[1] ?? "atk";
    out[stat] = round((out[stat] ?? 0) + pending.reduce((a, b) => a + b, 0) * times);
    pending = [];
  }
  return out;
}

function readSubDps(id, specs) {
  const talents = talentsOf(id);
  const rates = OVERRIDES.hitRates?.[id] ?? {};
  const icds = OVERRIDES.icd?.[id] ?? {}; // elemental application ICD per source (#190)
  const missing = [];
  const sources = [];
  for (const s of specs) {
    const attrs = talents[COMBAT[s.talent]].attributes;
    const text = talents[COMBAT[s.talent]].description.replace(/\s+/g, " ");
    const rate = rates[`${s.talent}: ${s.label}`];
    const needsRate = [s.hits, s.every, s.duration].includes("rate");
    if (needsRate && !rate) throw new Error(`${id}: "${s.label}" needs a kit-overrides.json hitRates entry`);
    if (needsRate && rate.missing) {
      missing.push(`${s.label}: ${rate.missing}`);
      continue;
    }
    const fromText = (re) => {
      const m = text.match(re);
      if (!m) throw new Error(`${id}: pattern ${re} not found in ${s.talent}: ${text}`);
      return m[1] === "second" ? 1 : Number(m[1]);
    };
    const fromTextRaw = (re) => {
      if (!re.test(text)) throw new Error(`${id}: pattern ${re} not found in ${s.talent}: ${text}`);
      return true;
    };
    // A number from a passive's text (#98: { from: "passive4", re }): digits, or a number word ("three Icy Paws").
    const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    const passiveNumber = (p) => {
      const ptext = talents[p.from]?.description.replace(/\s+/g, " ") ?? "";
      const m = ptext.match(p.re);
      if (!m) throw new Error(`${id}: pattern ${p.re} not found in ${p.from}: ${ptext}`);
      return WORDS[m[1].toLowerCase()] ?? Number(m[1]);
    };
    const value = (v, rateKey) =>
      v === undefined ? undefined : v === "rate" ? rate[rateKey] : typeof v === "number" ? v : typeof v === "string" ? tableValue(attrs, v, id) : v.from ? passiveNumber(v) : fromText(v);
    const every = s.perSecond ? 1 / fromText(s.perSecond) : value(s.every, "every");
    // A passive's number (#172): "...by 90% of Citlali's Elemental Mastery" -> 0.9.
    const passiveValue = (p) => {
      const ptext = talents[p.from]?.description.replace(/\s+/g, " ") ?? "";
      const m = ptext.match(p.re);
      if (!m) throw new Error(`${id}: pattern ${p.re} not found in ${p.from}: ${ptext}`);
      return Number(m[1]) / 100;
    };
    // `passive`: the whole hit is a passive's (Ineffa's Overclocking Circuit); `addScaling` adds to a talent hit's.
    const scaling = s.passive ? { [s.passive.stat]: passiveValue(s.passive) } : scalingOf(attrs, s.label, id, s.pick);
    // ofText: a share of the row from a text (Yelan's C6 barbs at 156% of a Breakthrough Barb's, #106).
    if (s.ofText) for (const k of Object.keys(scaling)) scaling[k] = round(scaling[k] * passiveValue(s.ofText));
    for (const p of s.addScaling ?? []) scaling[p.stat] = round((scaling[p.stat] ?? 0) + passiveValue(p) * (p.times ?? 1));
    // `per`: the text's bonus is per that many points (Furina's 0.7% per 1,000 Max HP); `max`: its cap, from the text (#482).
    const dmgBonusPerStat = s.dmgBonusPer ? Object.fromEntries(s.dmgBonusPer.map((p) => [p.stat, round(passiveValue(p) / (p.per ?? 1))])) : undefined;
    // `panel` (#482): a bonus the character screen shows (Mona's, Xingqiu's), in an imported build's stats already.
    const panel = (s.dmgBonusPer ?? []).some((p) => p.panel) || s.ownBonus?.panel;
    const ownBonus = s.ownBonus ? round(passiveValue(s.ownBonus)) : undefined; // a flat DMG Bonus of their own (Xingqiu)
    const dmgBonusWhen = (s.dmgBonusPer ?? []).find((p) => p.whenReaction)?.whenReaction; // against Burning only (Emilie)
    // factorPer (#482): more of the original DMG per point of a stat past `over`, capped (Odette's Stellar Glimmer DMG).
    const fp = s.factorPer;
    const passiveNum = (from, re) => {
      const ptext = talents[from]?.description.replace(/\s+/g, " ") ?? "";
      const m = ptext.match(re);
      if (!m) throw new Error(`${id}: pattern ${re} not found in ${from}: ${ptext}`);
      return Number(m[1].replace(/,/g, ""));
    };
    const factorPer = fp && {
      stat: fp.stat,
      perPoint: round(passiveValue(fp) / fp.per),
      over: fp.over ? passiveNum(fp.from, fp.over) : 0,
      max: passiveValue({ from: fp.from, re: fp.max }),
    };
    // ownCrit (#482): a CRIT Rate of their own from a stacking passive, averaged: value x min(max, duration / every),
    // in teams with one of `reactions` (Columbina's Lunacy, one stack per Gravity Interference).
    const oc = s.ownCrit;
    const ownCrit = oc && {
      value: round(passiveValue(oc) * Math.min(passiveNum(oc.from, oc.max), passiveNum(oc.from, oc.duration) / rates[oc.every].every)),
      reactions: oc.reactions,
    };
    const caps = (s.dmgBonusPer ?? []).filter((p) => p.max).map((p) => passiveValue({ from: p.from, re: p.max }));
    const dmgBonusMax = caps.length ? Math.min(...caps) : undefined;
    const overs = Object.fromEntries((s.dmgBonusPer ?? []).filter((p) => p.over).map((p) => [p.stat, p.over])); // "beyond 200" (Nahida)
    // critRatePer (#482): CRIT Rate per point of a stat past `over`, capped (Nahida's 0.03% per EM beyond 200, up to 24%).
    const critRatePer = s.critRatePer && {
      stat: s.critRatePer.stat,
      perPoint: round(passiveValue(s.critRatePer) / (s.critRatePer.per ?? 1)),
      over: s.critRatePer.over ?? 0,
      max: passiveValue({ from: s.critRatePer.from, re: s.critRatePer.max }),
    };
    // shrine (#482): a Burst field's bonus by teammates of some elements, 1 or 2+: DMG Bonus, and seconds off `every`.
    const shrine = s.shrine && (() => {
      const at = talents[COMBAT[s.shrine.talent]].attributes;
      // The whole label, "Pyro: DMG Bonus|1 Character": tableValue keys on the part before "|", the same for both rows.
      const row = (label) => {
        const entry = at.labels.find((l) => l.replace(/\s*\{.*$/, "") === label);
        const key = entry?.match(/\{(param\d+)/)?.[1];
        const v = key && level(at.parameters, key);
        if (v === undefined || v === null) throw new Error(`${id}: no level ${TALENT_LEVEL} value for "${label}"`);
        return round(v);
      };
      return {
        talent: s.shrine.talent,
        elements: s.shrine.elements,
        dmgBonus: s.shrine.labels.map(row),
        intervalElements: s.shrine.intervalElements,
        intervalDecrease: s.shrine.intervalLabels.map(row),
      };
    })();
    const boost = s.boost && {
      stacks: passiveValue({ from: s.boost.from, re: s.boost.stacks }) * 100,
      perPoint: round(passiveValue(s.boost) / s.boost.per),
      stat: s.boost.stat,
      max: passiveValue({ from: s.boost.from, re: s.boost.max }),
    };
    sources.push({
      talent: s.asPassive ? "passive" : s.talent, // asPassive: a passive's hit, not the talent's DMG (#482)
      label: s.name ?? s.label,
      scaling,
      ...(dmgBonusPerStat ? { dmgBonusPerStat } : {}),
      ...(dmgBonusMax !== undefined ? { dmgBonusMax } : {}),
      ...(ownBonus !== undefined ? { ownBonus } : {}),
      ...(dmgBonusWhen ? { dmgBonusWhen } : {}),
      ...(factorPer ? { factorPer } : {}),
      ...(panel ? { panelBonus: true } : {}),
      ...(Object.keys(overs).length ? { statOver: overs } : {}),
      ...(critRatePer ? { critRatePer } : {}),
      ...(ownCrit ? { ownCrit } : {}),
      ...(shrine ? { shrine } : {}),
      ...(boost ? { boost } : {}),
      ...(s.hits !== undefined ? { hits: value(s.hits, "hits") } : {}),
      ...(every !== undefined ? { every, duration: value(s.duration, "duration") } : {}),
      ...(s.onCarryNormal ? { onCarryNormal: true } : {}),
      ...(s.needsReaction && fromTextRaw(s.needsReaction) ? { needsReaction: true } : {}),
      ...(s.when ? { when: s.when } : {}),
      ...(s.times ? { times: fromText(s.times) / (fromText(s.times) > 10 ? 100 : 1) } : {}),
      ...(s.timesNeedsHealer ? { timesNeedsHealer: true } : {}),
      ...(s.lunar ? { lunar: s.lunar } : {}),
      ...(s.whenReaction ? { whenReaction: s.whenReaction } : {}),
      ...(s.perCarryReaction ? { perCarryReaction: s.perCarryReaction } : {}),
      ...(s.pickOne ? { pickOne: s.pickOne } : {}),
      ...(s.reactionBonus
        ? { reactionBonus: s.reactionBonus.map((b) => ({ value: round(passiveValue(b) * (b.times ? passiveValue(b.times) : 1)), reactions: b.reactions, ...(b.when ? { when: b.when } : {}) })) }
        : {}),
      ...(s.perRotation ? { perRotation: true } : {}),
      ...(s.burstFunded ? { burstFunded: true } : {}),
      ...(s.factor ? { factor: { value: round(passiveValue(s.factor) - 1), when: s.factor.when } } : {}),
      // cd: a row of this talent's table, or { talent, label } of another's (Yelan's C6: her Burst's CD, #106).
      cd: typeof s.cd === "object" ? tableValue(talents[COMBAT[s.cd.talent]].attributes, s.cd.label, id) : tableValue(attrs, s.cd, id),
      ...(needsRate ? { rateSource: rate.source } : {}),
      ...(icds[`${s.talent}: ${s.label}`] ? { icd: icds[`${s.talent}: ${s.label}`] } : {}),
      ...(needsRate && rate.alternatives ? { alternatives: rate.alternatives.map(({ source, ...alt }) => ({ ...alt, rateSource: source })) } : {}),
      // A spec's own alternatives (#98: Qiqi's 15s Skill CD with her Witch's Revelation), numbers from passive text.
      ...(s.alternatives
        ? { alternatives: s.alternatives.map(({ when, cd }) => ({ when, cd: value(cd), rateSource: `${cd.from}: ${cd.re}` })) }
        : {}),
    });
  }
  return { sources, ...(missing.length ? { missing } : {}) };
}

// Carry damage (#101, part of #94): what one rotation of each main DPS deals, so #96 can measure sub-DPS damage
// against the carry's own instead of a generic benchmark. First the 16 carries `npm run compare` measures; the rest
// are listed as missing until later PRs. Read at talent level 9 and C0.
//   hits: the rotation's hits, matched to the rotation tags in data/tags.json:
//     table: normal | skill | burst (which talent table), label (+ pick for "a/b" rows), count per rotation,
//     type: normal | charged | plunge | skill | burst (the DMG type, for buffs), instances (separate hits in one row,
//     for buffs added per hit; default 1), count "rate" (kit-overrides.json hitRates, keyed "carry: <label>"),
//     reacting (how many of `count` trigger the combo's amplifying reaction, where the source says; else from the
//     hit's kit-overrides.json carryIcd entry, icdReacting #226; damage.ts uses its flat estimate for hits with
//     neither), lunar (the hit is direct Lunar reaction DMG of that reaction, #135),
//     when (the hit only lands with { reaction } active and/or at { ascendantGleam: true } / { secretRite: true },
//     or with { members: [ids] }, one of them a teammate), perCrit (the hit lands when another crits: count x the
//     carry's CRIT Rate, Yanfei's passive 2)
//     collision (a plunge's collision hit: no flat team bonus, as Xianyun's is for the shockwave only),
//     ofRow ({ table, label }: the hit deals that row's share of its own row, as Razor's Soul Companion; with `as`, its
//     own label), ofText ({ from, re }: the same from a talent's text, "60% of their original Cryo DMG": Wriothesley's
//     Radiance, #123)
//   combo: the default combo in KQM notation, the one `hits` model and the rotation tags in data/tags.json follow
//   combos (#114): other sourced combos, for the teams they fit. damage.ts takes the first whose `when` matches the
//   team being scored, else the default. Each has combo, hits (the whole rotation, in the format above), buffs (only
//   when they differ from the default's) and when: a list of alternatives, each { reaction (one of the team's active
//   reactions; amplifying ones then multiply this combo's hits), members (a list of id lists: a teammate from each),
//   elements (exact number of teammates of that element), radiance (their own Stellar family is active: Witch's
//   Revelation done, #124) }. Picking a combo by whether its Energy needs are met
//   waits on particle energy (#37).
//   buffs: the carry's own buffs during those hits:
//     atkFromHp (Hu Tao), atkPct, dmgBonus (types), factor (types; a table value, or from + re: a % of the DMG),
//     addPerStack (+ATK multiplier per stack per hit instance: Raiden's Resolve, Mavuika's Fighting Spirit),
//     dmgBonusFromEr (Raiden), masque (Arlecchino), flatAtk (+ATK multiplier x stacks per hit, capped, while one of
//     `reactions` is active: Clorinde), emFromAtk (EM from a share of ATK, capped: Flins), lunarBaseBonus (their
//     Moonsign Benediction's Base DMG bonus to their Lunar reaction per point of a stat, capped: it also applies to
//     their own direct Lunar hits, #135), lunarReactionBonus (Reaction DMG Bonus to their direct hits of that Lunar
//     reaction: Flins), baseDmgMultiplier (labels: Nefer's Veil of Falsehood), emBonus. A buff's `when` ({ reaction,
//     ascendantGleam, secretRite, noHealer }) gates it like a hit's.
//   A hit's `nightsoulBursts` (#288): one per party Nightsoul Burst in the rotation, on that many of the hits with
//   that label at most (Kinich's Hunter's Experience on his next Cannon); damage.ts counts them. Give it count 0.
//   A hit's `additive` marks a Reaction Additive Base DMG Bonus to a Lunar hit (Zibai's passive 1, #146).
//   missing: parts of the rotation not modeled yet, so the damage is too low (none left since #135)
// The rotation lasts as long as a sourced length (data/kit-overrides.json `rotations`, #103: a default, plus lengths
// for teams that fit a combo-style `when`), else the carry's Elemental Burst cooldown (Jessie's earlier choice).
// Team-conditional effects (reactions, Nightsoul Bursts, Moonsign, teammates' elements) are left to the scorer, except
// hits that only exist with them (`when`).
const N = "normal", CH = "charged", PL = "plunge", SK = "skill", BU = "burst";
// Navia's hits in "Q 2[E N3D N2]" (#203): 2 Gunbrella shots, 1 Surging Blade, the 2 Normal Attack strings, her Burst
// and its Cannon Fire Support (every 0.75s for 12s, wiki). Her combos differ only in the Shardshots' buffs.
// Passive 2 (#482): "For each Pyro/Electro/Cryo/Hydro party member, Navia gains 20% increased ATK. This effect can stack
// up to 2 times." Her kit said the scorer did it, but nothing did.
const NAVIA_P2 = { kind: "statByMembers", from: "passive2", re: /Navia gains (\d+)% increased ATK/, stat: "atkPct", elements: ["Pyro", "Electro", "Cryo", "Hydro"], max: /stack up to (\d+) times/ };
const naviaHits = [
  { table: "skill", label: "Rosula Shardshot Base DMG", count: 2, type: SK },
  { table: "skill", label: "Surging Blade DMG", count: 1, type: SK },
  { table: "normal", label: "1-Hit DMG", count: 4, type: N },
  { table: "normal", label: "2-Hit DMG", count: 4, type: N },
  { table: "normal", label: "3-Hit DMG", count: 2, type: N },
  { table: "burst", label: "Skill DMG", count: 1, type: BU },
  { table: "burst", label: "Cannon Fire Support DMG", count: 16, type: BU },
];
// Mavuika's combos (#114) differ only in their Flamestrider Charged Attacks: E, Q (Sunfell Slice), then Cyclic/Final.
// These are her Melt and Vaporize combos, and Sunfell Slice reacts in them (#121, web research 2026-10-13: KQM's
// Mavuika quick guide has the Burst hit melt/vaporize, about a third of her damage), so `reacting: 1`.
const mavuikaHits = ({ cyclic, cyclicReacting, final = 0, finalReacting }) => [
  { table: "skill", label: "Skill DMG", count: 1, type: SK },
  { table: "burst", label: "Skill DMG", count: 1, reacting: 1, type: BU, fightingSpirit: "sunfell" },
  { table: "skill", label: "Flamestrider Charged Attack Cyclic DMG", count: cyclic, reacting: cyclicReacting, type: CH, fightingSpirit: "ca" },
  ...(final ? [{ table: "skill", label: "Flamestrider Charged Attack Final DMG", count: final, reacting: finalReacting, type: CH, fightingSpirit: "ca" }] : []),
];
// Arlecchino's combos (#119): her Skill (Spike, then the Cleave when she claims the Directive), `ca` Charged Attacks,
// strings[n] Normal Attack n-Hits (the 4-Hit row is two hits) and her Burst.
const arlecchinoHits = ({ ca, strings }) => [
  { table: "skill", label: "Spike DMG", count: 1, type: SK },
  { table: "skill", label: "Cleave DMG", count: 1, type: SK },
  { table: "normal", label: "Charged Attack DMG", count: ca, type: CH },
  ...Object.entries(strings).map(([n, count]) => ({ table: "normal", label: `${n}-Hit DMG`, count, type: N, ...(n === "4" ? { instances: 2 } : {}) })),
];
// Varka's attacks in Sturm und Drang (#233): what his passives' 140%/220% and Azure Fang's Oath reach (not his tap Skill).
const VARKA_STURM = [
  "Sturm und Drang 1-Hit DMG", "Sturm und Drang 2-Hit DMG", "Sturm und Drang 2-Hit DMG (Anemo)", "Sturm und Drang 3-Hit DMG",
  "Sturm und Drang 3-Hit DMG (Anemo)", "Sturm und Drang 4-Hit DMG", "Sturm und Drang 4-Hit DMG (Anemo)", "Sturm und Drang Charged Attack DMG",
  "Sturm und Drang Charged Attack DMG (Anemo)", "Four Winds' Ascension DMG", "Four Winds' Ascension DMG (Anemo)",
  "Four Winds' Ascension DMG (Secret Rite)", "Four Winds' Ascension DMG (Anemo, Secret Rite)",
];
const CARRIES = {
  "Hu Tao": {
    // E, N2C x7, Q every other rotation. KeqingMains quick guide (fetched 2026-10-12): N2C is "optimal for most Hu Tao
    // teams", "around 7N2CJ" at C0; Burst "every other rotation", since building Energy for it each rotation costs
    // damage. Blood Blossom ticks every 4s for 8s ("Blood Blossom Duration").
    combo: "E 7[N2CJ] (Q)",
    hits: [
      { table: "normal", label: "1-Hit DMG", count: 7, type: N },
      { table: "normal", label: "2-Hit DMG", count: 7, type: N },
      { table: "normal", label: "Charged Attack", count: 7, type: CH },
      { table: "skill", label: "Blood Blossom DMG", count: 2, type: SK },
      { table: "burst", label: "Skill DMG", count: 0.5, type: BU },
    ],
    buffs: [
      { kind: "atkFromHp", table: "skill", label: "ATK Increase", cap: /cannot exceed (\d+)% of Hu Tao's Base ATK/ },
      // Passive 2: +33% Pyro DMG at 50% HP or less. KeqingMains' Hu Tao quick guide (fetched 2026-10-18): "Hu Tao should
      // be kept at below 50% HP to maximize her damage, making it tricky to use healers with her", and "she can still deal
      // a large amount of damage without this Passive active": off with a teammate who heals her (#2; Bennett's Burst
      // heals below 70% HP, so it counts).
      {
        kind: "dmgBonus",
        from: "passive2",
        re: /Pyro DMG Bonus is increased by (\d+)%/,
        types: [N, CH, PL, SK, BU],
        when: { noHealer: true },
      },
    ],
    combos: [
      {
        // #119. KQM's Hu Tao quick guide (https://keqingmains.com/q/hu-tao-quickguide/, fetched 2026-10-20): "At
        // Constellation 0, N1CJ is Hu Tao's best combo to use in Freeze/Melt teams and VV Vape teams with Thoma and
        // without C6 Xingqiu"; N1C: "players should aim for 7 or 8" (midpoint 7.5). Freeze/Melt is its Vapemelt
        // archetype ("Hu Tao, a Hydro unit, and two Cryo units"), still amplified by Vaporize here; its VV Vape team is
        // Hu Tao, Xingqiu, Sucrose, Thoma (Anemo: the two its teammate list names for Swirling Pyro, Sucrose and
        // Kazuha). Skill and Burst as in the default.
        combo: "E 7.5[N1CJ] (Q)",
        when: [
          { reaction: "vaporize", elements: { Cryo: 2 } },
          { reaction: "vaporize", members: [["Thoma"], ["Sucrose", "Kaedehara Kazuha"]] },
        ],
        hits: [
          { table: "normal", label: "1-Hit DMG", count: 7.5, type: N },
          { table: "normal", label: "Charged Attack", count: 7.5, type: CH },
          { table: "skill", label: "Blood Blossom DMG", count: 2, type: SK },
          { table: "burst", label: "Skill DMG", count: 0.5, type: BU },
        ],
      },
    ],
  },
  "Raiden Shogun": {
    // E, Q, 3[N3C] N1C in Musou Isshin (its Normal/Charged Attacks count as Elemental Burst DMG): one of KeqingMains'
    // quick guide combos (fetched 2026-10-12). The Eye's coordinated attacks: one every 0.9s while she attacks during
    // Musou Isshin's 7s. Resolve: 60, the max (KQM: "quite common to reach maximum Resolve stacks").
    combo: "E Q 3[N3C] N1C",
    hits: [
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "skill", label: "Coordinated ATK DMG", count: 7, type: SK },
      { table: "burst", label: "Musou no Hitotachi Base DMG", count: 1, type: BU, resolve: "initial" },
      { table: "burst", label: "1-Hit DMG", count: 4, type: BU, resolve: "isshin" },
      { table: "burst", label: "2-Hit DMG", count: 3, type: BU, resolve: "isshin" },
      { table: "burst", label: "3-Hit DMG", count: 3, type: BU, resolve: "isshin" },
      { table: "burst", label: "Charged Attack DMG", count: 4, type: BU, resolve: "isshin", instances: 2 },
    ],
    buffs: [
      { kind: "addPerStack", table: "burst", label: "Resolve Bonus", pick: 0, stacks: /maximum number of Resolve stacks is (\d+)/, hits: "initial" },
      { kind: "addPerStack", table: "burst", label: "Resolve Bonus", pick: 1, stacks: /maximum number of Resolve stacks is (\d+)/, hits: "isshin" },
      { kind: "dmgBonusPerEnergy", table: "skill", label: "Elemental Burst DMG Bonus", types: [BU] }, // x her own Energy Cost
      { kind: "dmgBonusFromEr", from: "passive2", re: /([\d.]+)% Electro DMG Bonus/ }, // per 1% ER over 100%
    ],
    combos: [
      {
        // #119. KQM's Raiden quick guide (keqingmains.com/q/raiden-quickguide/, fetched 2026-10-21), Xianyun: "Xianyun
        // enables Raiden to use Plunging Attacks"; "Raiden's most notable Plunging Attack combos consist of "6[JP]" and
        // "3[N1CJP] N1C"" (Jessie, 2026-10-21: the first). Her plunges "are considered Elemental Burst damage", so
        // Xianyun's plunge bonus "does not buff" them. 6 plunge impacts (the shockwave),
        // read as high plunges with Xianyun's raised jump (estimate), and each plunge's collision hit ("Plunge DMG";
        // Jessie, 2026-10-21: all of them connect, estimate). Skill, Eye and initial slash as the default.
        combo: "E Q 6[JP], with Xianyun",
        when: [{ members: [["Xianyun"]] }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "skill", label: "Coordinated ATK DMG", count: 7, type: SK },
          { table: "burst", label: "Musou no Hitotachi Base DMG", count: 1, type: BU, resolve: "initial" },
          { table: "burst", label: "Low/High Plunge DMG", pick: 1, count: 6, type: BU, resolve: "isshin" },
          { table: "burst", label: "Plunge DMG", count: 6, type: BU, resolve: "isshin", collision: true },
        ],
      },
    ],
  },
  Xiao: {
    // E, E, Q, plunge x10 (high plunges), each with its collision hit ("Plunge DMG"; Jessie, 2026-10-21: all of them
    // connect, estimate). Bane of All Evil's bonus; his passive 1 ramps 5% -> 25% over 15s (avg 15%).
    combo: "E E Q 10[JhP]",
    hits: [
      { table: "skill", label: "Skill DMG", count: 2, type: SK },
      { table: "normal", label: "Low/High Plunge DMG", pick: 1, count: 10, type: PL },
      { table: "normal", label: "Plunge DMG", count: 10, type: PL, collision: true }, // each plunge's collision hit
    ],
    buffs: [
      { kind: "dmgBonus", table: "burst", label: "Normal/Charged/Plunging Attack DMG Bonus", types: [N, CH, PL] },
      { kind: "dmgBonus", value: 0.15, types: [N, CH, PL, SK, BU], note: "passive 1: 5% + 5% per 3s up to 25% over the 15s Burst, about 15% on average" },
      // Passive 2 (#482): "Using Lemniscatic Wind Cycling increases the DMG of subsequent uses of Lemniscatic Wind
      // Cycling by 15%": in E E, the second Skill has 1 stack, so half his Skill hits.
      { kind: "dmgBonus", from: "passive2", re: /Lemniscatic Wind Cycling by (\d+)%/, share: 0.5, types: [SK], note: "passive 2: +15% on his second Skill" },
    ],
    combos: [
      {
        // #119. KQM's Xiao quick guide (https://keqingmains.com/q/xiao-quickguide/, fetched 2026-10-20), JP (Plunge
        // Spam): "It can also be the best combo in teams where ramping buffs expire early, like with Xianyun or
        // Furina. The optimal combo of this type consists of 11 High Plunges and 2 Low Plunges."
        combo: "E E Q 11[JhP] 2[JlP]",
        when: [{ members: [["Xianyun", "Furina"]] }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 2, type: SK },
          { table: "normal", label: "Low/High Plunge DMG", pick: 1, count: 11, type: PL },
          { table: "normal", label: "Low/High Plunge DMG", pick: 0, count: 2, type: PL },
          { table: "normal", label: "Plunge DMG", count: 13, type: PL, collision: true }, // one per plunge
        ],
      },
    ],
  },
  Wriothesley: {
    // KeqingMains' strongest C0 combo outside Stellar-Conduct teams (pasted by Jessie 2026-10-12): "E 5–6[N3C(J)]"
    // in Chilling Penalty, "Replace the final N3C with Q every other rotation". Took 5 chains (the low end), so
    // 5 N3C plus half a Burst (and its Surging Blade) per rotation.
    radianceInDamage: true, // his Radiance's Stellar-Conduct hits are in his Stellar-Conduct combo (#123)
    combo: "E 5[N3C] (Q)",
    hits: [
      ...["1-Hit DMG", "2-Hit DMG", "3-Hit DMG"].map((label) => ({ table: "normal", label, count: 5, type: N })),
      { table: "normal", label: "Charged Attack DMG", count: 5, type: CH },
      { table: "burst", label: "Skill DMG", count: 0.5, type: BU },
      { table: "burst", label: "Surging Blade DMG", count: 0.5, type: BU },
    ],
    buffs: [
      { kind: "factor", table: "skill", label: "Enhanced Repelling Fist DMG", types: [N] },
      // Rebuke: Vaulting Fist, at most once every 5s: 2 of the 5 Charged Attacks in Chilling Penalty's 10s.
      { kind: "dmgBonus", from: "passive1", re: /will deal (\d+)% increased DMG/, types: [CH], hitsCap: 2 },
      { kind: "atkPct", from: "passive2", re: /increase Wriothesley's ATK by (\d+)%/, times: /Max (\d+) stacks/ }, // full stacks
    ],
    combos: [
      {
        // KQM (pasted by Jessie 2026-10-12): in Stellar-Conduct teams the default combo is "E 3[N5CD] N2" from the
        // second rotation on (the first is E N5 2[N5CD]); it lines up his HP use for 3 Luster: Vaulting Fists while
        // keeping his HP above 50% (Chilling Penalty's condition). The 4-Hit row is 2 hits. No Burst: the combo has
        // none (the non-Stellar one has Q every other rotation). His Radiance (kit-overrides.json passive4) replaces
        // passive 1: Luster: Vaulting Fist has no 50% DMG bonus, so that buff is left out.
        // #123. KQM Wriothesley quick guide, Talents (https://keqingmains.com/q/wriothesley-quickguide/#Talents, pasted by
        // Jessie 2026-10-22): in Radiance "Wriothesley's N3 and N5 during his Skill state also deal Cryo Stellar-Conduct
        // instead of regular Cryo damage, and all of his attacks gain a 30% Stellar-Conduct DMG Bonus. These
        // Stellar-Conduct attacks make up the majority of his damage. Note that they do not apply Cryo and cannot trigger
        // reactions." So the 3rd and 5th hits and Luster are those hits at 60%, 80% and 100% (passive4), none reacting;
        // they still count as Normal / Charged Attacks for buffs (estimate). In his damage, so no flat Stellar points
        // (radianceInDamage). #403: passive4 calls them "considered Stellar-Conduct DMG" (wiki, Wriothesley, fetched
        // 2026-11-09), so they take the direct Stellar formula (wiki, Damage § Direct, same day: Base Reaction
        // Coefficient "1 to 2, for Stellar-Conduct", EM and Reaction Bonus terms, RES and CRIT, no DMG Bonus or DEF):
        // lunar "stellar-conduct", his +30% "increased Stellar-Conduct DMG" as a Reaction Bonus, and Chilling Penalty's
        // Enhanced Repelling Fist multiplier on N3 and N5 as a Base DMG Multiplier (their "original Cryo DMG").
        combo: "E 3[N5CD] N2",
        // His Radiance needs his Witch's Revelation (#124): `radiance`, his own Stellar family active.
        when: [{ reaction: "stellar-conduct", radiance: true }],
        hits: [
          ...["1-Hit DMG", "2-Hit DMG"].map((label) => ({ table: "normal", label, count: 4, type: N })),
          { table: "normal", label: "3-Hit DMG", as: "3-Hit Stellar-Conduct DMG", ofText: { from: "passive4", re: /deal (\d+)% and \d+% of their original Cryo DMG/ }, count: 3, reacting: 0, type: N, lunar: "stellar-conduct" },
          { table: "normal", label: "4-Hit DMG", count: 3, type: N, instances: 2 },
          { table: "normal", label: "5-Hit DMG", as: "5-Hit Stellar-Conduct DMG", ofText: { from: "passive4", re: /deal \d+% and (\d+)% of their original Cryo DMG/ }, count: 3, reacting: 0, type: N, lunar: "stellar-conduct" },
          { table: "normal", label: "Charged Attack DMG", as: "Luster: Vaulting Fist DMG", ofText: { from: "passive4", re: /Vaulting Fist will deal (\d+)% of its original/ }, count: 3, reacting: 0, type: CH, lunar: "stellar-conduct" },
        ],
        buffs: [
          { kind: "factor", table: "skill", label: "Enhanced Repelling Fist DMG", types: [N] },
          { kind: "atkPct", from: "passive2", re: /increase Wriothesley's ATK by (\d+)%/, times: /Max (\d+) stacks/ },
          { kind: "lunarReactionBonus", from: "passive4", re: /deals (\d+)% increased Stellar-Conduct DMG/, reaction: "stellar-conduct" },
          { kind: "baseDmgMultiplier", table: "skill", label: "Enhanced Repelling Fist DMG", labels: ["3-Hit Stellar-Conduct DMG", "5-Hit Stellar-Conduct DMG"] },
        ],
      },
    ],
  },
  // #458 (PR 2). No KQM guide (keqingmains.com/mitya 404, 2026-11-14). genshin-build.com's build page (from prydwen.gg's
  // guide, https://genshin-build.com/characters/mitya/build, updated 2026-11-05, fetched 2026-11-28): "The standard
  // rotation (Single Field Time Combo) is hE CA Q CA N2 CA", and "The final Charged Attack will typically only fire 1-2
  // Beacons rather than the usual 4-5". Read as 4.5, 4.5 and 1.5 beacons (midpoints). The Hold Skill makes the
  // Overloaded core: each Gradient Detonation is one ATK hit, plus one hit per beacon it spends at 403.2% EM, which
  // "is considered Stellar-Conduct reaction DMG" (Normal Attack text), so those take the direct Stellar formula
  // (lunar "stellar-conduct", none reacting) and still count as Charged Attacks for buffs (as Wriothesley's, #403).
  // Beacons: 3 from his Burst ("Gradient Beacons Generated"); the rest from passive 1's Overloaded core, "After
  // nearby party members trigger Stellar-Conduct reactions, instead obtain 1 Gradient Beacon every 1.5s for 6s",
  // so without Stellar-Conduct only the Burst's 3 are there (estimate: all spent by the first two Charged Attacks).
  // His A4's +5% CRIT Rate per beacon made (4 stacks, 15s) is at full stacks: he makes one every 1.5s (estimate).
  Mitya: {
    // His Radiance (passive 3) names no upgrade of its own; his Stellar-Conduct kit is the beacon hits below, so no flat
    // Stellar points on top.
    radianceInDamage: true,
    combo: "hE CA Q CA N2 CA",
    hits: [
      { table: "skill", label: "Hold Skill DMG", count: 1, type: SK },
      { table: "normal", label: "Gradient Detonation DMG", count: 3, type: CH },
      { table: "normal", label: "Gradient Detonation Stellar-Conduct DMG", count: 3, reacting: 0, type: CH, lunar: "stellar-conduct" },
      { table: "normal", label: "Gradient Detonation Stellar-Conduct DMG", count: 7.5, reacting: 0, type: CH, lunar: "stellar-conduct", when: { reaction: "stellar-conduct" } },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
      { table: "normal", label: "1-Hit DMG", count: 1, type: N },
      { table: "normal", label: "2-Hit DMG", count: 1, type: N },
    ],
    buffs: [
      { kind: "lunarBaseBonus", from: "passive3", re: /Every point of Elemental Mastery he has increases Base Stellar-Conduct DMG by ([\d.]+)%/, per: 1, stat: "em", max: /maximum Base DMG increase that can be gained this way is (\d+)%/ },
      {
        kind: "critRate",
        from: "passive2",
        re: /Mitya's CRIT Rate increases by (\d+)%/,
        times: /stack up to (\d+) times/,
        labels: ["Hold Skill DMG", "Gradient Detonation DMG", "Gradient Detonation Stellar-Conduct DMG", "Skill DMG", "1-Hit DMG", "2-Hit DMG"],
      },
    ],
  },
  // #235. KeqingMains' Mizuki quick guide (https://keqingmains.com/q/mizuki-quickguide/, fetched 2026-10-18): "(Q) E /
  // E(Q)", "no notable combo beyond 'float around'"; sample rotations "Mizuki E (Q)", Burst "every other rotation" (its
  // ER table). Wiki Aisa Utamakura Pilgrimage notes: "Mizuki can deal 7 instances of damage over 5 seconds, and up to 13
  // instances over 10 seconds with her Passive Talent 1 unlocked" (two 2.5s extensions for a Swirl or Stellar Swirl),
  // read as her periodic hits after the Skill's own hit. Passive 4 (Witch's Revelation, kit-overrides.json): after she
  // triggers Swirl or Stellar Swirl, her next periodic hit gains 1,000% of her EM, "once every 2.5s": 4 in 10s (worked
  // out here); in Radiance: Stellar Swirl each also deals "an additional instance of Anemo DMG at 1,000% of her
  // Elemental Mastery" that "is considered Stellar Swirl reaction DMG" (direct Stellar Swirl, coefficient 1: wiki Damage
  // § Direct). Passive 2: EM +100 while teammates hit with Pyro/Hydro/Cryo/Electro (any Swirl team). Left out: the
  // Burst's Munen Shockwaves (snack pick-ups, no sourced count).
  "Yumemizuki Mizuki": {
    radianceInDamage: true, // her Radiance hits are in her damage: no flat Stellar points for them (#235)
    combo: "E (Q)",
    hits: [
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "skill", label: "Continuous Attack DMG", count: 7, type: SK },
      { table: "burst", label: "Skill DMG", count: 0.5, type: BU },
    ],
    buffs: [],
    combos: [
      {
        combo: "E (Q), Stellar Swirl, Witch's Revelation",
        when: [{ reaction: "stellar-swirl", radiance: true }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "skill", label: "Continuous Attack DMG", count: 13, type: SK },
          { from: "passive4", re: /will be increased by ([\d,]+)% of her Elemental Mastery/, stat: "em", count: 4, type: SK, addOn: true },
          { from: "passive4", re: /additional instance of Anemo DMG at ([\d,]+)% of her Elemental Mastery/, stat: "em", count: 4, type: SK, lunar: "stellar-swirl" },
          { table: "burst", label: "Skill DMG", count: 0.5, type: BU },
        ],
        buffs: [
          { kind: "emBonus", from: "passive2", re: /her Elemental Mastery will increase by (\d+)/ },
          { kind: "lunarReactionBonus", table: "skill", label: "Elemental Mastery-Based Stellar Swirl DMG Increase", perEm: 100, reaction: "stellar-swirl" },
        ],
      },
      {
        combo: "E (Q), Swirl, Witch's Revelation",
        when: [{ reaction: "swirl", radiance: true }, { reaction: "stellar-swirl", radiance: true }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "skill", label: "Continuous Attack DMG", count: 13, type: SK },
          { from: "passive4", re: /will be increased by ([\d,]+)% of her Elemental Mastery/, stat: "em", count: 4, type: SK, addOn: true },
          { table: "burst", label: "Skill DMG", count: 0.5, type: BU },
        ],
        buffs: [{ kind: "emBonus", from: "passive2", re: /her Elemental Mastery will increase by (\d+)/ }],
      },
      {
        combo: "E (Q), Swirl",
        when: [{ reaction: "swirl" }, { reaction: "stellar-swirl" }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "skill", label: "Continuous Attack DMG", count: 13, type: SK },
          { table: "burst", label: "Skill DMG", count: 0.5, type: BU },
        ],
        buffs: [{ kind: "emBonus", from: "passive2", re: /her Elemental Mastery will increase by (\d+)/ }],
      },
    ],
  },
  // #235. No KQM guide (404, 2026-10-18). GameWith's Vesna guide (https://gamewith.net/genshin-impact/article/show/76472,
  // fetched 2026-10-18): "Elemental Skill -> [ Normal Attack (x1) -> Charged Attack ] -> Special Skill (x2) -> Elemental
  // Burst -> Special Skill -> [ Normal Attack (x1) -> Charged Attack ] -> Special Skill (x2)", then swap out. The wiki (The
  // Art of Victory) agrees on the five Windborne Swords: levels go "from Lv. 1, up to Lv. 3 max", and she leaves Armed for
  // Action "after she has used Windborne Sword at the highest level 3 times": Lv. 1, Lv. 2, Lv. 3 x3. Each Normal and
  // Charged Attack also summons a wind pinion. With Stellar Swirl in the team (Radiance), "DMG dealt by the Spirit Blades
  // become Anemo DMG that is considered Stellar Swirl reaction DMG": their Stellar Swirl rows, direct (wiki Damage §
  // Direct). Rotation: 18.48s, measured in a HoYoLAB test (kit-overrides.json rotations). Left out:
  // nothing since #482 (passive 2 is in her Radiance combo).
  Vesna: {
    radianceInDamage: true, // her Radiance: Stellar Swirl Spirit Blades are in her damage (#235)
    combo: "E N1C 2sE Q sE N1C 2sE",
    hits: [
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "normal", label: "1-Hit DMG", count: 2, type: N },
      { table: "normal", label: "Charged Attack DMG", count: 2, type: CH },
      { table: "skill", label: "Wind Pinion DMG", count: 4, type: SK },
      { table: "skill", label: "Windborne Sword Lv. 1 DMG", count: 1, type: SK },
      { table: "skill", label: "Windborne Sword Lv. 2 DMG", count: 1, type: SK },
      { table: "skill", label: "Windborne Sword Lv. 2 Spirit Blade DMG", count: 1, type: SK },
      { table: "skill", label: "Windborne Sword Lv. 3 Spirit Blade DMG", count: 3, type: SK, instances: 4 },
      { table: "skill", label: "Windborne Sword Lv. 3 Spirit Blade Final Hit DMG", count: 3, type: SK },
      { table: "burst", label: "Spirit Blade DMG", count: 1, type: BU },
    ],
    buffs: [],
    combos: [
      {
        combo: "E N1C 2sE Q sE N1C 2sE, Radiance: Stellar Swirl",
        when: [{ reaction: "stellar-swirl" }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "normal", label: "1-Hit DMG", count: 2, type: N },
          { table: "normal", label: "Charged Attack DMG", count: 2, type: CH },
          { table: "skill", label: "Wind Pinion DMG", count: 4, type: SK },
          { table: "skill", label: "Windborne Sword Lv. 1 DMG", count: 1, type: SK },
          { table: "skill", label: "Windborne Sword Lv. 2 DMG", count: 1, type: SK },
          { table: "skill", label: "Windborne Sword Lv. 2 Spirit Blade Stellar Swirl DMG", count: 1, type: SK, lunar: "stellar-swirl" },
          { table: "skill", label: "Windborne Sword Lv. 3 Spirit Blade Stellar Swirl DMG", count: 3, type: SK, instances: 4, lunar: "stellar-swirl" },
          { table: "skill", label: "Windborne Sword Lv. 3 Spirit Blade Final Hit Stellar Swirl DMG", count: 3, type: SK, lunar: "stellar-swirl" },
          { table: "burst", label: "Spirit Blade Stellar Swirl DMG", count: 1, type: BU, lunar: "stellar-swirl" },
        ],
        buffs: [
          { kind: "lunarBaseBonus", from: "passive3", re: /Every 100 ATK she has increases the Base Stellar Swirl DMG by ([\d.]+)%/, per: 100, stat: "atk", max: /maximum DMG increase that can be gained this way is (\d+)%/ },
          // Passive 2 (#482), in Radiance: "For every Cryo or Anemo character in her current party, Vesna's ATK increases by
          // 6%; and For every character of all other Elemental Types in her current party, Vesna's Elemental Mastery
          // increases by 25 instead". No "other": she counts herself (Anemo) (estimate: a reading of the text, unsourced).
          { kind: "statByMembers", from: "passive2", re: /Vesna's ATK increases by (\d+)%/, stat: "atkPct", elements: ["Cryo", "Anemo"], self: true },
          { kind: "statByMembers", from: "passive2", re: /Elemental Mastery increases by (\d+) instead/, stat: "em", elements: ["Pyro", "Hydro", "Electro", "Dendro", "Geo"], self: true },
        ],
      },
    ],
  },
  Wanderer: {
    // KeqingMains' Wanderer calcs (#223), linked as "Calcs Here" from the full guide (https://keqingmains.com/wanderer/;
    // sheet 1e2e5ITnHVbT8tyJBqgfO89BWbPX5HcDxMdUm98ECZ0M, Calculator tab, fetched 2026-10-18): a 20s rotation of Burst,
    // E, CA, 5[N1 N2 CA], N1 N2 (his N2C chain, "Repeat until the end of Wanderer's airtime"): 6 N1, 6 N2, 6 Charged
    // Attacks per Windfavored state. The guide: Burst "every other rotation" at C0, so half a Burst. Left out: the 4 wind
    // arrows of a Descent (passive 2, "Gale x4" in the sheet: chance-based, and the wiki gives no attack type). Passive 1
    // (#482): his Skill's Windfavored state takes a buff from each element it touches, "up to 2 different kinds": with a
    // Pyro teammate "ATK increases by 30%" (in KQM's sheet), with a Cryo one "CRIT Rate increases by 20%". Estimate: his
    // Skill touches each teammate's element (they apply it before his Skill), and Pyro and Cryo are his two picks when
    // both are there (Hydro's longer airtime and Electro's Energy left out).
    combo: "E C 5[N2C] N2 (Q)",
    hits: [
      { table: "normal", label: "1-Hit DMG", count: 6, type: N },
      { table: "normal", label: "2-Hit DMG", count: 6, type: N },
      { table: "normal", label: "Charged Attack DMG", count: 6, type: CH },
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "burst", label: "Skill DMG", count: 0.5, type: BU, instances: 5 },
    ],
    buffs: [
      // Windfavored: "Kuugo: Fushoudan DMG" / "Kuugo: Toufukai DMG" are a % of Normal / Charged Attack DMG.
      { kind: "factor", table: "skill", label: "Kuugo: Fushoudan DMG", types: [N] },
      { kind: "factor", table: "skill", label: "Kuugo: Toufukai DMG", types: [CH] },
      { kind: "statByMembers", from: "passive1", re: /Pyro: ATK increases by (\d+)%/, stat: "atkPct", elements: ["Pyro"], max: 1 },
      { kind: "statByMembers", from: "passive1", re: /Cryo: CRIT Rate increases by (\d+)%/, stat: "critRate", elements: ["Cryo"], max: 1 },
    ],
  },
  Varesa: {
    // KeqingMains' "most basic and consistent full combo at C0" (pasted by Jessie 2026-10-12):
    // ECP (sQ) ECP ECP (sQ) ECP ECP (sQ) CP CP. E = Skill (Rush), C = the Charged Attack it unlocks, P = plunge,
    // sQ = the short Burst Volcano Kablam (30 Energy, Plunging Attack DMG, only right after a Fiery Passion plunge).
    // Each ECP outside Fiery Passion fills her Nightsoul points and enters it (an extra Skill charge), so 3 ECPs are
    // in Fiery Passion and 2 are not; the closing CP CP have no Skill (no passive 1) and enter it for the next
    // rotation. KQM: ideally 2 sQ per rotation (Jessie), not all 3 (Energy, #37). No full Burst. KQM's other C0
    // combos (ECP ECP (sQ) ECP ECP (sQ) (CP CP); CP CP ECP while her Skill is on cooldown) depend on her Energy and
    // cooldowns, not on the team, so there's nothing to pick by team yet (#114; by Energy: #37).
    hits: [
      { table: "skill", label: "Fiery Passion Rush DMG", count: 3, type: SK },
      { table: "normal", label: "Fiery Passion Charged Attack DMG", count: 3, type: CH },
      { table: "normal", label: "Fiery Passion Low/High Plunge DMG", pick: 1, count: 3, type: PL },
      { from: "passive1", re: /Fiery Passion state, this ground impact DMG is increased by (\d+)% of her ATK/, count: 3, type: PL },
      { table: "skill", label: "Rush DMG", count: 2, type: SK },
      { table: "normal", label: "Charged Attack DMG", count: 4, type: CH },
      { table: "normal", label: "Low/High Plunge DMG", pick: 1, count: 4, type: PL },
      { from: "passive1", re: /Plunging Attack, the shockwave DMG dealt when she hits the ground is increased by (\d+)% of her ATK/, count: 2, type: PL },
      { table: "burst", label: "Volcano Kablam DMG", count: 2, type: PL },
    ],
    buffs: [],
  },
  Mavuika: {
    // E (hold: Flamestrider), Q (Sunfell Slice), C8F on the Flamestrider: KQM's simplest combo, for teams with no
    // Vaporize or Melt (kit-overrides.json hitRates). Combos for Melt and Vaporize teams below (#114).
    // Buffs marked fightingSpirit are read at the limit here; the scorer scales them by the team's Fighting Spirit.
    combo: "E Q C8F",
    hits: [
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "burst", label: "Skill DMG", count: 1, type: BU, fightingSpirit: "sunfell" },
      { table: "skill", label: "Flamestrider Charged Attack Cyclic DMG", count: "rate", type: CH, fightingSpirit: "ca" },
      { table: "skill", label: "Flamestrider Charged Attack Final DMG", count: "rate", type: CH, fightingSpirit: "ca" },
    ],
    buffs: [
      { kind: "addPerStack", table: "burst", label: "Sunfell Slice DMG Bonus", stacks: "Fighting Spirit Limit", hits: "sunfell", fightingSpirit: true },
      { kind: "addPerStack", table: "burst", label: "Flamestrider Charged Attack DMG Bonus", stacks: "Fighting Spirit Limit", hits: "ca", fightingSpirit: true },
      // Passive 2: the active character (her too) deals up to 40% more DMG at 200 Fighting Spirit after her Burst.
      { kind: "dmgBonus", from: "passive2", re: /maximum increase obtainable this way is (\d+)%/, types: [SK, BU, N, CH, PL], fightingSpirit: true },
    ],
    // KQM's on-field combos after E (pasted by Jessie 2026-10-12). C = Flamestrider Cyclic Charged Attack, F = Final
    // Charged Attack, D = dash cancel, J = jump cancel. Each keeps E and Q (Sunfell Slice) and the buffs above. Where
    // KQM says how many Charged Attacks react, `reacting` says so; other hits use damage.ts's flat estimate.
    combos: [
      {
        // "Q 4[C2D] C": "Vaporize teams with Yelan plus Pyro Traveler or Kachina". 9 Cyclic.
        combo: "E Q 4[C2D] C",
        when: [{ reaction: "vaporize", members: [["Yelan"], ["Traveler (Pyro)", "Kachina"]] }],
        hits: mavuikaHits({ cyclic: 9 }),
      },
      {
        // "Q C3F D C3F": "the highest-DPS Melt combo with Citlali or Rosaria as the solo Cryo unit, allowing 2 Cyclic
        // Charged Attack Melts and 2 Final Charged Attack Melts". 6 Cyclic (2 melt), 2 Final (both melt).
        combo: "E Q C3F D C3F",
        when: [{ reaction: "melt", members: [["Citlali", "Rosaria"]], elements: { Cryo: 1 } }],
        hits: mavuikaHits({ cyclic: 6, cyclicReacting: 2, final: 2, finalReacting: 2 }),
      },
      {
        // "Q C2D C3D C4": "the most consistent, 5 non-reacting and 5 reacting Cyclic Charged Attacks"; needs good Hydro
        // (Furina, Xingqiu, Yelan; or C6 Kaeya, past this C0 model) or double Cryo (Citlali/Rosaria plus Diona or
        // Layla). The notation has 9 Cyclic, KQM's count 10: took their half-reacting share, 4.5 of 9.
        combo: "E Q C2D C3D C4",
        when: [
          { reaction: "vaporize", members: [["Furina", "Xingqiu", "Yelan"]] },
          { reaction: "melt", members: [["Citlali", "Rosaria"], ["Diona", "Layla"]] },
        ],
        hits: mavuikaHits({ cyclic: 9, cyclicReacting: 4.5 }),
      },
      {
        // "Q J C8" and "Q C4J C4": "simpler Melt combos" (8 Cyclic either way), for Melt teams the ones above don't
        // fit. KQM gives no count of the hits that melt.
        combo: "E Q J C8",
        when: [{ reaction: "melt" }],
        hits: mavuikaHits({ cyclic: 8 }),
      },
    ],
  },
  Zibai: {
    // KeqingMains quick guide (fetched 2026-10-12), C0: "E 4[N4E]; if Q is available, replace any N4 with N1 Q". The
    // rotation is her Burst's CD, so Q once: E 3[N4E] N1 Q E. Lunar-Crystallize DMG (#135): the 2nd hit of Spirit
    // Steed's Stride and of her Burst, and at Ascendant Gleam an extra hit on each N4 (Skill text: "considered
    // Lunar-Crystallize Reaction DMG"). Passive 1 ("The DMG dealt by the 2nd hit of Spirit Steed's Stride is increased
    // by 60% of Zibai's DEF") on the first Stride is a Reaction Additive Base DMG Bonus to that Lunar hit (Jessie, #146;
    // KeqingMains' Zibai quick guide: "considered Additive Base DMG Bonus as part of the Lunar-Crystallize damage
    // formula"; the wiki's Lunar-Crystallize page doesn't list it): the wiki's direct Lunar formula adds it after the
    // coefficient, Base DMG bonus and EM bonus (Damage § Direct).
    hits: [
      { table: "skill", label: "Lunar Phase Shift 1-Hit DMG", count: 4, type: N },
      ...[2, 3, 4].map((n) => ({ table: "skill", label: `Lunar Phase Shift ${n}-Hit DMG`, count: 3, type: N })),
      { table: "skill", label: "Lunar Phase Shift 4-Hit Additional DMG", count: 3, type: N, lunar: "lunar-crystallize", when: { ascendantGleam: true } },
      // 4 Strides need the team's Lunar-Crystallize at Ascendant Gleam (#248): KeqingMains' Zibai quick guide (fetched
      // 2026-10-18): "It allows her to gain 35 Phase Shift Radiance between each special Skill use", and "If this effect
      // cannot be triggered, the use of her special Skill will be severely delayed". Without it, ~2 (estimate): the wiki's
      // 10 Radiance a second in Lunar Phase Shift and 5 per Normal Attack hit (once per 0.5s) over KQM's ~11s combo give
      // ~175 Radiance, 2 Strides at 70; with the 35 between Strides, ~280, her 4. Moondrift Harmony refreshing passive 1
      // isn't counted (no sourced rate).
      ...[{}, { when: { reaction: "lunar-crystallize", ascendantGleam: true } }].flatMap((w) => [
        { table: "skill", label: "Spirit Steed's Stride 1-Hit DMG", count: 2, type: SK, ...w },
        { table: "skill", label: "Spirit Steed's Stride 2-Hit DMG", count: 2, type: SK, lunar: "lunar-crystallize", ...w },
      ]),
      { from: "passive1", re: /increased by (\d+)% of Zibai's DEF/, stat: "def", count: 1, type: SK, lunar: "lunar-crystallize", additive: true }, // the first Stride, within 4s of the Skill
      // C2 (#450), at Ascendant Gleam: "Ascension Talent The Selenic Adeptus Descends is enhanced: the DMG dealt by the 2nd
      // hit of Spirit Steed's Stride is further increased by 550% of Zibai's DEF": on the same Stride as passive 1.
      { from: "c2", re: /further increased by (\d+)% of Zibai's DEF/, stat: "def", count: 1, type: SK, lunar: "lunar-crystallize", additive: true, when: { constellation: 2, ascendantGleam: true } },
      { table: "burst", label: "Skill 1-Hit DMG", count: 1, type: BU },
      { table: "burst", label: "Skill 2-Hit DMG", count: 1, type: BU, lunar: "lunar-crystallize" },
    ],
    buffs: [
      { kind: "lunarBaseBonus", from: "passive3", re: /every 100 DEF that Zibai has increasing Lunar-Crystallize's Base DMG by ([\d.]+)%/, per: 100, stat: "def", max: /maximum of (\d+)%/ },
      // Passive 2 (#482): "Other Geo party members increase Zibai's DEF by 15% each. Hydro party members increase her
      // Elemental Mastery by 60 each."
      { kind: "statByMembers", from: "passive2", re: /increase Zibai's DEF by (\d+)% each/, stat: "defPct", elements: ["Geo"] },
      { kind: "statByMembers", from: "passive2", re: /increase her Elemental Mastery by (\d+) each/, stat: "em", elements: ["Hydro"] },
    ],
  },
  Skirk: {
    // E (Seven-Phase Flash), N5 x3 with its Normal Attacks, Q (Havoc: Extinction: no Void Rifts assumed).
    hits: [
      ...["1-Hit DMG", "2-Hit DMG", "3-Hit DMG", "4-Hit DMG", "5-Hit DMG"].map((label) => ({ table: "skill", label, count: 3, type: N })),
    ],
    buffs: [
      { kind: "dmgBonus", table: "burst", label: "0/1/2/3 Void Rift Absorption DMG Bonus", pick: 0, types: [N], hitsCap: /canceled when it has triggered (\d+) times/ },
      // Passive 2, Death's Crossing (#482): a stack for each Hydro teammate whose Hydro attacks hit and each other Cryo
      // teammate whose Cryo attacks hit, up to 3; "Each "Death's Crossing" stack increases the Normal Attack DMG dealt by
      // Skirk in Seven-Phase Flash mode to 110%/120%/170% of its original DMG" (her Havoc: Ruin part: her combo's Burst
      // isn't in her hits). Estimate: every Hydro or Cryo teammate attacks in her rotation.
      { kind: "factorByMembers", from: "passive2", re: /Seven-Phase Flash\*?\*? mode to (\d+)%\/(\d+)%\/(\d+)% of its original DMG/, elements: ["Hydro", "Cryo"], types: [N] },
    ],
  },
  Nefer: {
    // E, Phantasm Performance x3, E, Phantasm Performance x3, Q: KeqingMains quick guide (fetched 2026-10-12), "E 3[CD]
    // E CD CQ CD", "6 special Charged Attacks in a full rotation". Lunar-Bloom DMG (#135): the shades' 3 hits ("DMG
    // dealt by the shades is considered Lunar-Bloom DMG"); her own 2 hits and her Burst are Dendro DMG. Phantasm
    // Performance needs Verdant Dew, which only Lunar-Bloom reactions give, so without one it drops out.
    hits: [
      { table: "skill", label: "Skill DMG", count: 2, type: SK },
      ...["1-Hit DMG (Nefer)", "2-Hit DMG (Nefer)"].map((p) => ({ table: "skill", label: `Phantasm Performance ${p}`, count: 6, type: CH, when: { reaction: "lunar-bloom" } })),
      ...["1-Hit DMG (Shades)", "2-Hit DMG (Shades)", "3-Hit DMG (Shades)"].map((p) => ({ table: "skill", label: `Phantasm Performance ${p}`, count: 6, type: CH, lunar: "lunar-bloom", when: { reaction: "lunar-bloom" } })),
      { table: "burst", label: "1-Hit DMG", count: 1, type: BU },
      { table: "burst", label: "2-Hit DMG", count: 1, type: BU },
    ],
    buffs: [
      { kind: "lunarBaseBonus", from: "passive3", re: /every point of Elemental Mastery that Nefer has increasing Lunar-Bloom's Base DMG by ([\d.]+)%/, per: 1, stat: "em", max: /maximum of (\d+)%/ },
      // Veil of Falsehood (#148), estimate: 3 stacks for every Phantasm Performance. Passive 1 at Ascendant Gleam: her
      // Charged Attacks absorb the Seeds of Deceit that Lunar-Bloom makes, 1 stack per seed; at 3 stacks EM +100 for
      // 8s. Wiki tooltip: "Each stack of Veil of Falsehood increases the DMG dealt by Nefer's Phantasm Performance by
      // 8%. The initial maximum number of stacks is 3". KeqingMains quick guide (fetched 2026-10-12): an "8% Base DMG
      // Multiplier to Nefer's special Charged Attacks"; ideally 3 stacks from her first one, so +24% and 100 EM
      // "throughout her field time". Needs Lunar-Bloom (the seeds) and Ascendant Gleam.
      {
        kind: "baseDmgMultiplier",
        value: 0.08 * 3,
        labels: ["1-Hit DMG (Nefer)", "2-Hit DMG (Nefer)", "1-Hit DMG (Shades)", "2-Hit DMG (Shades)", "3-Hit DMG (Shades)"].map((p) => `Phantasm Performance ${p}`),
        when: { reaction: "lunar-bloom", ascendantGleam: true },
      },
      { kind: "emBonus", from: "passive1", re: /Elemental Mastery will be increased by (\d+)/, when: { reaction: "lunar-bloom", ascendantGleam: true } },
    ],
  },
  Clorinde: {
    // E (Night Vigil), 6[N3E], Q: KeqingMains' basic combo from 0% Bond of Life (pasted by Jessie 2026-10-12: "E to
    // activate her special Skill state, then N3E until her special Skill state ends. The average player can execute
    // E 6[N3E]"). Each shot adds 35% Bond of Life, so all 18 start under 100%: they pierce for the second "Swift Hunt
    // DMG" value. The Impale the Night after them is at 100%+ (Pact: the third value, x3) and counts as Normal Attack
    // DMG. One Surging Blade: its 10s interval is longer than Night Vigil's 7.5s. The Burst is 5 hits.
    // From 100%+ Bond of Life (after her Burst; #125), KQM: "EE 5[N3E] N3": the first E is a Pact, then 5 N3E and an N3,
    // so the same 18 shots and 6 Pacts. Each Pact's heal (110% of her Bond of Life) clears it, so every N3 after starts
    // from 0% either way: one hit list for both starts. KQM's "a final E is possible" (a 7th Pact) is left out.
    hits: [
      { table: "skill", label: "Swift Hunt DMG", pick: 1, count: 18, type: N },
      { table: "skill", label: "Impale the Night DMG", pick: 2, count: 6, type: N, instances: 3 },
      { table: "skill", label: "Surging Blade DMG", count: 1, type: SK },
      { table: "burst", label: "Skill DMG", count: 1, type: BU, instances: 5 },
    ],
    // Passive 1: after an Electro-related reaction, +20% ATK per stack (3) on Normal Attacks and the Burst, up to 1,800.
    // Electro Swirl and Electro Crystallize count too (Jessie, 2026-10-28, #382: no source says either way); in her teams
    // the swirled or crystallized aura is taken as Electro, hers.
    buffs: [
      {
        kind: "flatAtk",
        from: "passive1",
        re: /increased by (\d+)% of Clorinde's ATK/,
        stacks: /Max (\d+) stacks/,
        cap: /achievable this way for the above attacks is ([\d,]+)/,
        types: [N, BU],
        reactions: ["overloaded", "superconduct", "electrocharged", "quicken", "aggravate", "hyperbloom", "lunar-charged", "stellar-conduct", "swirl", "crystallize"],
      },
      // Passive 2: at 100%+ Bond of Life, +10% CRIT Rate for 15s whenever it rises or falls, 2 stacks. Each N3's third
      // shot takes it to 105% and the Pact after lowers it: two triggers every N3E, so both stacks are up on every hit
      // (the steady state: the last rotation's Pacts and Burst are within 15s of her next E).
      {
        kind: "critRate",
        from: "passive2",
        re: /CRIT Rate will increase by (\d+)%/,
        times: /Max (\d+) stacks/,
        labels: ["Swift Hunt DMG", "Impale the Night DMG", "Surging Blade DMG", "Skill DMG"],
      },
    ],
  },
  Flins: {
    // KeqingMains quick guide (fetched 2026-10-12), C0: "E N1 E sQ 2[N4D] N2 E sQ N4D (N5)" (N5 left out). E enters
    // Manifest Flame (its Normal Attacks are the Skill table's rows), each later E is Northland Spearstorm, sQ is
    // Thunderous Symphony (30 Energy); "it is not recommended to use Flins's normal Burst". Thunderous Symphony is
    // Lunar-Charged DMG (#135), with one more Lunar-Charged hit at Ascendant Gleam "if there are thunderclouds nearby"
    // (only Lunar-Charged reactions make them). Normal Attacks and Northland Spearstorm are plain Electro DMG.
    hits: [
      { table: "skill", label: "1-Hit DMG", count: 5, type: N },
      { table: "skill", label: "2-Hit DMG", count: 4, type: N },
      { table: "skill", label: "3-Hit DMG", count: 3, type: N },
      { table: "skill", label: "4-Hit DMG", count: 3, type: N, instances: 2 },
      { table: "skill", label: "Northland Spearstorm DMG", count: 2, type: SK },
      // C2 (#450): "For the next 6s after using the special Elemental Skill Northland Spearstorm, when Flins's next Normal
      // Attack hits an opponent, it will deal an additional 50% of Flins's ATK as AoE Electro DMG. This DMG is considered
      // Lunar-Charged DMG": one per Spearstorm, each followed by a Normal Attack in his combo.
      { from: "c2", re: /additional (\d+)% of Flins's ATK as AoE Electro DMG/, stat: "atk", count: 2, type: N, lunar: "lunar-charged", reacting: 0, when: { constellation: 2 } },
      { table: "burst", label: "Thunderous Symphony DMG", count: 2, type: BU, lunar: "lunar-charged" },
      { table: "burst", label: "Thunderous Symphony Additional DMG", count: 2, type: BU, lunar: "lunar-charged", when: { ascendantGleam: true, reaction: "lunar-charged" } },
    ],
    buffs: [
      { kind: "emFromAtk", from: "passive2", re: /increased by (\d+)% of his ATK/, max: /maximum increase obtainable this way is (\d+)/ },
      { kind: "lunarBaseBonus", from: "passive3", re: /every 100 ATK that Flins has increasing Lunar-Charged's Base DMG by ([\d.]+)%/, per: 100, stat: "atk", max: /maximum of (\d+)%/ },
      // Passive 1 (#147): "Ascendant Gleam: Lunar-Charged reactions triggered by Flins will deal an additional 20% DMG".
      // KeqingMains quick guide (fetched 2026-10-12): "It benefits both Lunar-Charged reaction damage and direct
      // Lunar-Charged damage (from his Burst)". The wiki lists it as Reaction DMG Bonus (Damage § Reaction DMG Bonus
      // Multiplier), added to the EM bonus.
      { kind: "lunarReactionBonus", from: "passive1", re: /deal an additional (\d+)% DMG/, reaction: "lunar-charged", when: { ascendantGleam: true } },
    ],
  },
  Arlecchino: {
    // #119. KQM's Arlecchino quick guide (https://keqingmains.com/q/arlecchino-quickguide/, fetched 2026-10-20): "N3D
    // Arlecchino's most recommended combo for general use"; its Bennett flex, Geo and Overloaded sample rotations end
    // "Arlecchino C 5[N3D] N3" (N1C or N3C first in some). E, CA (absorbs the Blood-Debt Directive: Bond of Life up to
    // 145% of Max HP), 6 N3 strings. No Burst (Jessie, 2026-10-21): the guide's sample rotations don't cast it, its one hit is "not
    // particularly noteworthy", it is "best reserved as an emergency heal", and "it is still ideal to avoid using her
    // Burst" (it also clears her surplus Bond of Life); only C6 makes it "well worth using offensively". Team combos
    // below; her main reaction is none, so they stay unamplified.
    combo: "E C 5[N3D] N3",
    hits: arlecchinoHits({ ca: 1, strings: { 1: 6, 2: 6, 3: 6 } }),
    // Masque of the Red Death: each Normal Attack hit adds ATK x the row's ratio x her Bond of Life %, and uses 7.5% of it.
    buffs: [{ kind: "masque", table: "normal", label: "Masque of the Red Death Increase", start: { from: "combat2", re: /within 35s after using her Elemental Skill is (\d+)% of her Max HP/ }, use: { from: "combat1", re: /This will consume ([\d.]+)% of said current Bond of Life/ } }],
    // The same guide's sample rotations by team (#119), first match wins. Members only: no reaction, so none amplify.
    combos: [
      {
        // Forward Melt with Escoffier, Layla or Nicole: "Arlecchino C 2[N6] N3" (Citlali/Nicole/Sucrose,
        // Citlali/Bennett/Escoffier or Layla, Escoffier/Bennett/Venti).
        combo: "E C 2[N6] N3",
        when: [{ members: [["Citlali", "Escoffier"], ["Escoffier", "Layla", "Nicole"]] }],
        hits: arlecchinoHits({ ca: 1, strings: { 1: 3, 2: 3, 3: 3, 4: 2, 5: 2, 6: 2 } }),
      },
      {
        // Forward Melt with Citlali: "Arlecchino C 2[N5D] N5" (Citlali/Bennett/Xilonen, Sucrose or Kazuha).
        combo: "E C 2[N5D] N5",
        when: [{ members: [["Citlali"]] }],
        hits: arlecchinoHits({ ca: 1, strings: { 1: 3, 2: 3, 3: 3, 4: 3, 5: 3 } }),
      },
      {
        // Furina, Yelan, Xilonen: "Arlecchino 7[N2C] N2" ("This team allows Arlecchino to use N2C to achieve more Vape
        // hits than her usual combo"); the first Charged Attack claims the Directive.
        combo: "E 7[N2C] N2",
        when: [{ members: [["Furina"], ["Yelan"]] }],
        hits: arlecchinoHits({ ca: 7, strings: { 1: 8, 2: 8 } }),
      },
      {
        // Yelan, Bennett, Lan Yan: "Arlecchino 5[N3C] N1".
        combo: "E 5[N3C] N1",
        when: [{ members: [["Yelan"], ["Lan Yan"]] }],
        hits: arlecchinoHits({ ca: 5, strings: { 1: 6, 2: 5, 3: 5 } }),
      },
      {
        // Mona with Bennett or Nicole: "Arlecchino C N3 > Mona N1 E > Arlecchino 4[N3D] N1".
        combo: "E C N3 4[N3D] N1",
        when: [{ members: [["Mona"]] }],
        hits: arlecchinoHits({ ca: 1, strings: { 1: 6, 2: 5, 3: 5 } }),
      },
      {
        // Columbina, Ineffa, Xilonen: "Arlecchino C 6[N3D] N3".
        combo: "E C 6[N3D] N3",
        when: [{ members: [["Columbina"], ["Ineffa"]] }],
        hits: arlecchinoHits({ ca: 1, strings: { 1: 7, 2: 7, 3: 7 } }),
      },
    ],
  },
  Kinich: {
    // E, hold E swings x6 (Loop Shots), Q. Nightsoul points: 2 per second for 10s, 3 per Loop Shot, 4 from a Blind
    // Spot = 42, so 2 Scalespiker Cannons (20 points each, "Nightsoul Point Limit"). Worked out from his kit, for teams
    // without Burning or Burgeon: KQM gives no count for them.
    combo: "E 6N 2E Q (kit estimate)",
    hits: [
      { table: "skill", label: "Loop Shot DMG", count: 6, type: SK },
      { table: "skill", label: "Scalespiker Cannon DMG", count: 2, type: SK },
      // Passive 2, Hunter's Experience (#288): "After a nearby party member triggers a Nightsoul Burst, Kinich will gain 1
      // stack of Hunter's Experience that lasts 15s. Max 2 stacks", consumed by his next Scalespiker Cannon, "each stack
      // consumed increasing the DMG dealt by this Cannon shot by 320% of Kinich's ATK". A Cannon's own DMG, so addOn.
      { from: "passive2", re: /increasing the DMG dealt by this Cannon shot by (\d+)% of Kinich's ATK/, count: 0, type: SK, addOn: true, nightsoulBursts: "Scalespiker Cannon DMG" },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
      { table: "burst", label: "Dragon Breath DMG", count: "rate", type: BU },
    ],
    buffs: [],
    combos: [
      {
        // KeqingMains Kinich quick guide (pasted by Jessie 2026-10-20): "shE N2E Q E 3[N2E]" (shE = Short Hold Skill)
        // "utilizes Kinich's A1 Passive to gain Nightsoul points during his Burst animation in order to immediately fire
        // an extra Scalespiker Cannon", and should "only be done when his Burst is available". His A1 gives 7 points
        // when a Desolation target takes Burning or Burgeon DMG, so the 5 Cannons need one of them (#286); every
        // KQM sample rotation for him is a Burning team. 8 Loop Shots, 5 Cannons, 1 Burst.
        combo: "shE N2E Q E 3[N2E]",
        when: [{ reaction: "burning" }, { reaction: "burgeon" }],
        hits: [
          { table: "skill", label: "Loop Shot DMG", count: 8, type: SK },
          { table: "skill", label: "Scalespiker Cannon DMG", count: 5, type: SK },
          { from: "passive2", re: /increasing the DMG dealt by this Cannon shot by (\d+)% of Kinich's ATK/, count: 0, type: SK, addOn: true, nightsoulBursts: "Scalespiker Cannon DMG" },
          { table: "burst", label: "Skill DMG", count: 1, type: BU },
          { table: "burst", label: "Dragon Breath DMG", count: "rate", type: BU },
        ],
      },
    ],
  },
  Neuvillette: {
    // #119. KQM's full Neuvillette guide (https://keqingmains.com/neuvillette/, fetched 2026-10-20), Combos: "4
    // Charged Attacks: Neuvillette's default combo. Recommended for nearly all scenarios, especially in teams where
    // Neuvillette deals the vast majority of the damage, such as Furina teams. Usually a variation of E > Team > C E
    // C Q > Team > 2[C]". Jessie (2026-10-21): 4 Charged Attacks for every team without its own combo (the quick
    // guide's 3-CA "Q > Team > C E C > Team > C E" is no longer used). Q, E x2, 4 Equitable Judgments at the wiki's 8
    // hits each (As Water Seeks Equilibrium: "a maximum of 8 times per use", once per 0.4s over its 3s): 32. Rotation
    // lengths: kit-overrides.json rotations (KQM's ER calculator, 4-CA rotations).
    combo: "E C E C Q 2[C]",
    hits: [
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
      { table: "burst", label: "Waterfall DMG", count: 2, type: BU }, // "2 waterfalls will descend"
      { table: "skill", label: "Skill DMG", count: 2, type: SK },
      { table: "normal", label: "Charged Attack: Equitable Judgment", count: 32, type: CH },
    ],
    buffs: [
      // Passive 1: a stack per kind of reaction the party triggers from the list (they "exist independently"), max 3:
      // Equitable Judgment deals 110%/125%/160%. The scorer counts the team's active reactions in that list.
      {
        kind: "factorByReactions",
        from: "passive1",
        re: /deal (\d+)%\/(\d+)%\/(\d+)% of its original DMG/,
        types: [CH],
        reactions: ["vaporize", "freeze", "electrocharged", "lunar-charged", "bloom", "lunar-bloom", "swirl", "crystallize", "lunar-crystallize"],
      },
      // Passive 2: 0.6% Hydro DMG per 1% HP over 30%, max 30%. Equitable Judgment drains him while he is above 50% HP
      // and Droplets heal him only as it starts (KQM: "he will gradually lose this Hydro DMG Bonus over the course of
      // the attack"), so read at 50% HP: 12%.
      { kind: "dmgBonusFromHp", from: "passive2", per: /gain ([\d.]+)% Hydro DMG Bonus/, above: /greater than (\d+)% of Max HP/, max: /maximum bonus of (\d+)%/, hp: 0.5, types: [N, CH, PL, SK, BU] },
    ],
  },
  "Kamisato Ayaka": {
    // #119. Traveler.gg's Ayaka guide (traveler.gg/kamisato-ayaka-full-character-guide-builds-teams/, 2026-02-22,
    // found by web search for non-KQM sources, Jessie 2026-10-21), team rotations: "Ayaka EDQ 2(N2C N2CD)E" (Furina,
    // Escoffier, Shenhe), "Ayaka EDQ N2C > ... > Ayaka N2C N2CD N2CED" (Shenhe, Kokomi), "Ayaka EDQ 2(N2C) > ... > Ayaka
    // D 2(N2C) E" (Escoffier, Shenhe, Ganyu): 2 Skills, her Burst, 4 N2C; KQM's guide: she uses her Skill twice per
    // rotation. Passive 1: +30% Normal/Charged DMG after the Skill; passive 2: +18% Cryo DMG after the dash.
    combo: "EDQ 2(N2C N2CD) E",
    hits: [
      { table: "skill", label: "Skill DMG", count: 2, type: SK },
      { table: "burst", label: "Cutting DMG", count: "rate", type: BU },
      { table: "burst", label: "Bloom DMG", count: 1, type: BU },
      { table: "normal", label: "1-Hit DMG", count: 4, type: N },
      { table: "normal", label: "2-Hit DMG", count: 4, type: N },
      { table: "normal", label: "Charged Attack DMG", count: 4, type: CH },
    ],
    buffs: [
      { kind: "dmgBonus", from: "passive1", re: /deal (\d+)% increased DMG for/, types: [N, CH] },
      { kind: "dmgBonus", from: "passive2", re: /Gains (\d+)% Cryo DMG Bonus/, types: [N, CH, SK, BU] },
    ],
    combos: [
      {
        // #119. KQM's Ayaka quick guide (https://keqingmains.com/q/ayaka-quickguide/, fetched 2026-10-20): "N3C Ayaka
        // should incorporate a third Normal Attack when paired with characters who have on-attack effects, like Yelan or
        // Xingqiu"; its Furina, Escoffier, Yelan sample rotation: "Ayaka ED N1 Q N3CD 2[N2C] > Yelan N1 E N1 > Ayaka
        // ED N1C". Two Skills, 5 N1, 3 N2, 1 N3, 4 Charged Attacks. Yelan teams only (no Xingqiu sample).
        combo: "ED N1 Q N3CD 2[N2C] ED N1C",
        when: [{ members: [["Yelan"]] }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 2, type: SK },
          { table: "burst", label: "Cutting DMG", count: "rate", type: BU },
          { table: "burst", label: "Bloom DMG", count: 1, type: BU },
          { table: "normal", label: "1-Hit DMG", count: 5, type: N },
          { table: "normal", label: "2-Hit DMG", count: 3, type: N },
          { table: "normal", label: "3-Hit DMG", count: 1, type: N },
          { table: "normal", label: "Charged Attack DMG", count: 4, type: CH },
        ],
      },
    ],
  },
  Alhaitham: {
    // KeqingMains' "Shorter Continuous" rotation (fetched 2026-10-12): "Q + E + N3D N3D N3CD + N3CD N3CD", 18-20s.
    // Q with 3 Mirrors: "3-Mirror Attack Instances". Projections fire on his attacks with 3 Mirrors.
    hits: [
      { table: "skill", label: "Rush Attack DMG", count: 1, type: SK },
      { table: "burst", label: "Single-Instance DMG", count: { table: "burst", label: "3-Mirror Attack Instances" }, type: BU },
      ...["1-Hit DMG", "2-Hit DMG", "3-Hit DMG"].map((label) => ({ table: "normal", label, count: 5, type: N, ...(label === "3-Hit DMG" ? { instances: 2 } : {}) })),
      { table: "normal", label: "Charged Attack DMG", count: 3, type: CH, instances: 2 }, // "{a}+{b}": two hits
      { table: "skill", label: "3-Mirror Projection Attack DMG", count: "rate", type: SK, instances: 3 }, // one hit per Mirror
    ],
    // Passive 2: +0.1% Projection and Burst DMG per EM, up to 100%.
    buffs: [{ kind: "dmgBonusPerEm", from: "passive2", re: /by ([\d.]+)%\. The DMG of both/, max: /maximum of (\d+)% this way/, types: [SK, BU], labels: ["3-Mirror Projection Attack DMG", "Single-Instance DMG"] }],
  },
  // #203 / #137: the main DPS outside the compare, from their KQM quick guides (fetched 2026-10-16).
  Klee: {
    // KQM's Normal Attack Spam, "her easiest combo": "N1 sEQ N3 E 5[N3]"; "This combo gets 5 additional Charged
    // Attacks easily": the Boom-Boom Strikes her third Normal Attack unleashes at Secret Rite (passive 1's Hexerei
    // text), so they need it (#241). Jumpy Dumpty "bounces thrice" per throw, one throw: the guide's sE is cancelled by
    // the Burst before it is released ("her cooldown is not triggered until her Skill is fully released ... cancel her
    // Skill using her Burst"; "Klee generally only uses her Skill once in a rotation"). Sparks 'n' Splash: 6 waves of 4
    // sparks (wiki). Her mines (#225): "the bomb splits into 8 mines, which will set off if an enemy comes into its
    // small range", and "Sucrose's, Kazuha's, Anemo Traveler's, and Jean's suction abilities will suck in these mines"
    // (KQM's Klee guide, keqingmains.com/klee, fetched 2026-10-28: with suction, "6 Jumpy Dumpty bounces, 16 mine
    // explosions" for two throws). So all 8 with one of them; without, how many reach one opponent isn't sourced.
    combo: "N1 sEQ N3 E 5[N3]",
    hits: [
      { table: "normal", label: "1-Hit DMG", count: 7, type: N },
      { table: "normal", label: "2-Hit DMG", count: 6, type: N },
      { table: "normal", label: "3-Hit DMG", count: 6, type: N },
      { table: "normal", label: "Charged Attack DMG", count: 5, type: CH, when: { secretRite: true } },
      { table: "skill", label: "Jumpy Dumpty DMG", count: 3, type: SK },
      { table: "skill", label: "Mine DMG", count: 8, type: SK, when: { members: ["Sucrose", "Kaedehara Kazuha", "Traveler (Anemo)", "Jean"] } },
      { table: "burst", label: "Sparks 'n' Splash DMG", count: "rate", type: BU },
    ],
    // Passive 1 (kit-overrides.json's updated text): a Spark Charged Attack, Boom-Boom Strike, deals 50% more; all 5 are.
    // Passive 4 at Secret Rite: 3 Boom Badges (her Normal Attack, Skill and Burst all land within 20s of the Strikes in
    // this combo) make them deal 150% of their DMG.
    buffs: [
      { kind: "dmgBonus", from: "passive1", re: /Boom-Boom Strike, dealing (\d+)% increased DMG/, types: [CH] },
      { kind: "factor", from: "passive4", re: /Boom-Boom Strike deals [\d.]+%\/[\d.]+%\/([\d.]+)% of its original DMG/, types: [CH], when: { secretRite: true } },
    ],
  },
  Tighnari: {
    // KQM: "E Q 3CS" (Charged Shots: Wreath Arrows; "Upon hit, the Wreath Arrow will create 4 Clusterbloom Arrows").
    // His Burst fires 6 Tanglevine Shafts and a secondary wave (genshin-db: "fire 6 Tanglevine Shafts"; one each).
    // Hits that apply Dendro (and so Spread, #221), from KQM's Tighnari evidence page
    // (library.keqingmains.com/evidence/characters/dendro/tighnari, linked by Jessie 2026-10-20): "CA Lv.1 and CA Lv.2
    // Wreath Arrow have no ICD, CA Lv.2 Clusterbloom Arrow have 2.5s/4 Hits ICD"; "E has no ICD and Q Tanglevine Shaft
    // and Secondary Tanglevine Shaft DMG have normal ICD" (2.5s/3 hits). On one opponent: every Wreath Arrow and the
    // Skill; 1 in 4 Clusterbloom Arrows (each Wreath Arrow's 4 land well inside 2.5s); the 1st and 4th of each 6 shafts.
    combo: "E Q 3CS",
    hits: [
      { table: "skill", label: "Skill DMG", count: 1, reacting: 1, type: SK },
      { table: "burst", label: "Tanglevine Shaft DMG", count: 6, reacting: 2, type: BU },
      { table: "burst", label: "Secondary Tanglevine Shaft DMG", count: 6, reacting: 2, type: BU },
      { table: "normal", label: "Wreath Arrow DMG", count: 3, reacting: 3, type: CH },
      { table: "normal", label: "Clusterbloom Arrow DMG", count: 12, reacting: 3, type: CH },
    ],
    buffs: [
      // Passive 1: +50 EM for 4s after each Wreath Arrow: up through his Charged Shots.
      { kind: "emBonus", from: "passive1", re: /Elemental Mastery is increased by (\d+)/ },
      // Passive 2: +0.06% Charged Attack and Burst DMG per EM, up to 60%.
      { kind: "dmgBonusPerEm", from: "passive2", re: /are increased by ([\d.]+)%/, max: /maximum DMG Bonus obtainable this way is (\d+)%/, types: [CH, BU], labels: ["Wreath Arrow DMG", "Clusterbloom Arrow DMG", "Tanglevine Shaft DMG", "Secondary Tanglevine Shaft DMG"] },
    ],
  },
  Lyney: {
    // #230. DotGG's Lyney quick guide (dotgg.gg/genshin-impact-lyney-quick-character-guide/, 2024-05-01), "General
    // Rotation": "Healer doing healing & other supports > Lyney's Charged ATK x4 > Elemental Burst > Elemental Skill >
    // Repeat" (traveler.gg gives the same); KQM's quick guide: "at least 3–4 Charged Shots per combo". So 4 Prop Arrows
    // (Charge Level 2), Q, E. Each Prop Arrow summons a Grin-Malkin Hat; "Only 1 Hat can exist at any given time" and
    // "Creating a Grin-Malkin Hat while another one already exists on the field will destroy it [and] cause it to fire
    // a Pyrotechnic Strike immediately" (wiki Card Force Translocation, Gameplay Notes): arrows 2-4 and the Burst's Hat
    // each fire the previous one (4), and his Skill explodes the Burst's Hat "equal to that of a Pyrotechnic Strike"
    // ("considered Charged Attack DMG"): 5 strikes, all read as Charged Attack DMG (the replaced ones' type: estimate).
    // Passive 1's +80% ATK: the 4 arrow Hats (KQM: the Burst's Hat "cannot benefit from Lyney's A1"). Prop Surplus:
    // 1 per arrow fired above 60% HP (KQM: "fire up to five Charged Shots from above 60% Max HP") + 1 from the Burst = 5,
    // the max, spent by the Skill. Left out: Spiritbreath Thorn (Pneuma, enemy-dependent). Rotation: his Burst cooldown.
    combo: "4[CS] Q E",
    hits: [
      { table: "normal", label: "Prop Arrow DMG", count: 4, type: CH },
      { table: "normal", label: "Pyrotechnic Strike DMG", count: 5, type: CH },
      { from: "passive1", re: /increase DMG dealt by (\d+)% of his ATK/, count: 4, type: CH, addOn: true },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
      { table: "burst", label: "Explosive Firework DMG", count: 1, type: BU },
      { table: "skill", label: "Skill DMG", count: 1, type: SK, tag: "propSurplus" },
    ],
    buffs: [
      { kind: "addPerStack", table: "skill", label: "Skill DMG Bonus", stacks: 5, hits: "propSurplus" },
      // Passive 2 against "opponents affected by Pyro" (his own Pyro): KQM, "Lyney will not gain the buff if he triggers
      // Vaporize or Melt", so not with them active (estimate: off for the whole rotation then).
      { kind: "dmgBonusByMembers", from: "passive2", base: /Increases the DMG dealt by (\d+)%/, per: /additional (\d+)%/, max: /up to (\d+)% increased DMG/, elements: ["Pyro"], unless: ["vaporize", "melt"] },
    ],
  },
  Ningguang: {
    // #232. KQM's Ningguang quick guide (keqingmains.com/q/ningguang-quickguide/, fetched 2026-10-21), "15s Rotation
    // Teams" ("These teams execute 15-16s rotations"; Xilonen, Yae, Fischl, Chiori, Bennett samples): "Ningguang N1 ED
    // N1C Q C N2C". Her combo, "N2C (N1W N1C)", is "Ningguang's best combo in most scenarios". Counted on one opponent:
    // 4 Normal Attacks; 3 Charged Attacks; Star Jades, one per Normal Attack hit ("Upon hit, this grants Ningguang 1
    // Star Jade"), all fired by the next Charged Attack: 2 + 0 + 2 = 4; the Jade Screen's hit; Starshatter cast with the
    // Screen up (6 gems + 6 from the Screen), 10 of them hitting one opponent (the gem weight in KQM's Multi-Optimization
    // Ningguang config, keqingmains.com/misc/multi-optimization/; it assumes C6, the Burst is the same: estimate).
    // Passive 2: dashing through the Screen ("ED") gives 12% Geo DMG for 10s, read as on all her hits (estimate).
    combo: "N1 ED N1C Q C N2C",
    hits: [
      { table: "normal", label: "Normal Attack DMG", count: 4, type: N },
      { table: "normal", label: "Charged Attack DMG", count: 3, type: CH },
      { table: "normal", label: "DMG per Star Jade", count: 4, type: CH },
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "burst", label: "DMG Per Gem", count: 10, type: BU },
    ],
    buffs: [{ kind: "dmgBonus", from: "passive2", re: /gain a (\d+)% Geo DMG Bonus/, types: [N, CH, SK, BU] }],
  },
  Sethos: {
    // #232. KQM's Sethos quick guide (keqingmains.com/q/sethos-quickguide/, fetched 2026-10-21), Normal Attack DPS
    // ("Higher overall DPS over a sustained rotation" than his Charged Shot playstyle): "E Q 5[N2 (D/J)] N2 E", "15s
    // rotations". In his Burst's Twilight Meditation his Normal Attacks are Dusk Bolts, "considered Charged Attack DMG",
    // each "with DMG increased based on Sethos's Elemental Mastery" (the Burst's Dusk Bolt DMG Increase row): the wiki's
    // Advanced Properties list 1-Hit, 2-Hit A and 2-Hit B as Dusk Bolts, so 6 N2 strings are 18 bolts. Passive 2's
    // bonus is for Shadowpiercing Shots only, which he doesn't fire in this playstyle.
    combo: "E Q 5[N2 (D/J)] N2 E",
    hits: [
      { table: "normal", label: "1-Hit DMG", count: 6, type: CH },
      { table: "normal", label: "2-Hit DMG", count: 6, instances: 2, type: CH },
      // Each bolt's EM part, on the hits above: crit and DMG Bonus, no Aggravate of its own (Cyno's passive 2 pattern).
      { table: "burst", label: "Dusk Bolt DMG Increase", count: 18, type: CH, addOn: true },
      { table: "skill", label: "Skill DMG", count: 2, type: SK },
    ],
    buffs: [],
  },
  Yoimiya: {
    // KQM: "her entire Normal Attack string repeated 3 times" in Niwabi Fire-Dance (E), the highest-damage combo in
    // most teams; her Burst "should only be used when it is available (typically every 2 or 3 rotations)": 0.4.
    combo: "E 3[N5]",
    hits: [
      ...["1-Hit DMG", "2-Hit DMG", "3-Hit DMG", "4-Hit DMG", "5-Hit DMG"].map((label) => ({ table: "normal", label, count: 3, type: N, ...(label === "1-Hit DMG" || label === "4-Hit DMG" ? { instances: 2 } : {}) })),
      { table: "burst", label: "Skill DMG", count: 0.4, type: BU },
      // Aurous Blaze (#482): teammates' hits on the marked opponent "trigger an explosion", "One Aurous Blaze explosion can
      // be triggered every 2s", for its 10s Duration: 5 per Burst (estimate: a teammate's off-field hit in every 2s, as
      // her teams' Yelan, Xingqiu, Fischl or Zhongli give), at her 0.4 Bursts per rotation.
      { table: "burst", label: "Aurous Blaze Explosion DMG", count: 2, type: BU },
    ],
    buffs: [
      { kind: "factor", table: "skill", label: "Blazing Arrow DMG", types: [N] },
      // Passive 1: +2% Pyro DMG per Normal Attack hit, up to 10 stacks: ~8.5 stacks on average over the 3 strings.
      { kind: "dmgBonus", value: 0.17, types: [N, BU], note: "passive1: 2% per hit, 10 stacks max, ~8.5 averaged over E 3[N5]" },
    ],
  },
  Ganyu: {
    // KQM quick guide, Freeze (Citlali): "Ganyu E > ... > Ganyu C¹ EQ 4[C]": 2 Skills, 1 Burst, 5 Frostflake Arrows.
    // Trail of the Qilin deals its Skill DMG twice (KQM library: the dash "dealing AoE Cryo DMG"; the lotus "Blooms
    // profusely when destroyed ... dealing AoE Cryo DMG"). Her Burst's Ice Shards on one opponent (#225): KQM's Ganyu
    // guide (keqingmains.com/ganyu/, fetched 2026-10-21), "In single-target scenarios, it only targets the enemy once
    // every five Ice Shards, resulting in 10 instances of Cryo damage (assuming no random Ice Shards hit)": 10 of 50.
    combo: "E C EQ 4[C]",
    hits: [
      { table: "skill", label: "Skill DMG", count: 4, type: SK },
      { table: "normal", label: "Frostflake Arrow DMG", count: 5, type: CH },
      { table: "normal", label: "Frostflake Arrow Bloom DMG", count: 5, type: CH },
      { table: "burst", label: "Ice Shard DMG", count: 10, type: BU },
    ],
    buffs: [
      // Passive 1: +20% CRIT Rate for the Frostflake Arrows (and blooms) after the first: 4 of 5.
      { kind: "critRate", from: "passive1", re: /increased by (\d+)% for/, share: 4 / 5, labels: ["Frostflake Arrow DMG", "Frostflake Arrow Bloom DMG"] },
      // Passive 2: +20% Cryo DMG inside Celestial Shower: the 4 Charged Attacks after the Burst.
      { kind: "dmgBonus", from: "passive2", re: /grants a (\d+)% Cryo DMG Bonus/, share: 4 / 5, types: [CH] },
    ],
    combos: [
      {
        // #228. KQM quick guide, Melt (Bennett, Jean, Zhongli): "Ganyu E(Q) > Zhongli hE > Bennett Q > Jean EQ > Ganyu
        // 4[C]": one Skill (2 hits), her Burst, 4 Frostflake Arrows, all in Celestial Shower. Its other Melt samples
        // (5[C] with Xilonen, 6[C] with Dehya) skip her Burst. Which arrows Melt: the flat estimate (#226).
        combo: "E Q 4[C]",
        when: [{ reaction: "melt" }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 2, type: SK },
          { table: "normal", label: "Frostflake Arrow DMG", count: 4, type: CH },
          { table: "normal", label: "Frostflake Arrow Bloom DMG", count: 4, type: CH },
          { table: "burst", label: "Ice Shard DMG", count: 10, type: BU }, // 10 of 50 on one opponent (KQM, above)
        ],
        buffs: [
          { kind: "critRate", from: "passive1", re: /increased by (\d+)% for/, share: 3 / 4, labels: ["Frostflake Arrow DMG", "Frostflake Arrow Bloom DMG"] },
          { kind: "dmgBonus", from: "passive2", re: /grants a (\d+)% Cryo DMG Bonus/, types: [CH] },
        ],
      },
    ],
  },
  "Kamisato Ayato": {
    // KQM quick guide, "Default combo (reactions)": "Q > Team > E N15 > Team > E N15"; "15 consecutive Shunsuiken
    // attacks at C0" per Skill: 5 of each of the 3 Shunsuiken hits per Skill. One Water Illusion per Skill (it
    // explodes near opponents or when its duration ends). His Burst's Bloomwater Blades: of the 35 (wiki), 20 hit one
    // opponent in KQM's Ayato calcs (#225; "Ayato Mastersheet" from https://keqingmains.com/ayato/, "Weapon Calcs -
    // Unbuffed" sheet 1bDvtLPH4DzakGYufAyfgm9UvgE4K-4C-a4xmMNWFL3o, Template tab, fetched 2026-10-18: "Bloomwater Blade
    // DMG" x 20 instances in its two-Skill rotation).
    combo: "Q E N15 E N15",
    hits: [
      ...["Shunsuiken 1-Hit DMG", "Shunsuiken 2-Hit DMG", "Shunsuiken 3-Hit DMG"].map((label) => ({ table: "skill", label, count: 10, type: N, tag: "namisen" })),
      { table: "skill", label: "Water Illusion DMG", count: 2, type: SK },
      { table: "burst", label: "Bloomwater Blade DMG", count: 20, type: BU },
    ],
    buffs: [
      // Namisen: Max HP x the row per stack on each Shunsuiken hit. Passive 1 starts him at 2; each hit adds one, up
      // to 4: 2, 3, then 4 for the other 13 of 15 hits, 3.8 on average.
      { kind: "addPerStack", table: "skill", label: "Namisen DMG Bonus", stacks: 3.8, stat: "hp", hits: "namisen" },
      // Burst: Normal Attack DMG Bonus in its field (18s): both Skills fall inside (Skill CD 12s, 6s state).
      { kind: "dmgBonus", table: "burst", label: "Normal Attack DMG Bonus", types: [N] },
    ],
  },
  Navia: {
    // KQM quick guide: "Navia Q > cycle through teammates' abilities > Navia 2[E [combo]]", combo N3D N2 ("the
    // default recommended combo"). Cannon Fire Support every 0.75s (wiki) for 12s: 16. Surging Blade: one per
    // rotation, its 7s interval is longer than the time between her two Skills. Passive 1: +40% Normal Attack DMG
    // for 4s after each Skill (Geo infusion). Without Crystallize she has no Crystal Shrapnel: 5 Rosula Shardshots,
    // 120% (wiki table, 5 hits). Passive 2's ATK per Pyro/Electro/Cryo/Hydro member: NAVIA_P2 (#482).
    combo: "Q 2[E N3D N2]",
    hits: naviaHits,
    buffs: [
      { kind: "dmgBonus", from: "passive1", re: /will be increased by (\d+)%/, types: [N] },
      { kind: "baseDmgMultiplier", value: 0.2, labels: ["Rosula Shardshot Base DMG"] },
      NAVIA_P2,
    ],
    combos: [
      {
        // KQM: "Her second Skill and all later rotations should have 6 Crystal Shrapnel stacks": 11 Shardshots (wiki:
        // "When all 11 Rosula Shardshots strike, 200%", point blank on one opponent), and the 3 stacks past 3 add 15%
        // DMG each (also to the Surging Blade, wiki).
        combo: "Q 2[E N3D N2]",
        when: [{ reaction: "crystallize" }],
        hits: naviaHits,
        buffs: [
          { kind: "dmgBonus", from: "passive1", re: /will be increased by (\d+)%/, types: [N] },
          { kind: "baseDmgMultiplier", value: 1, labels: ["Rosula Shardshot Base DMG"] },
          { kind: "dmgBonus", value: 0.45, types: [SK], note: "combat2: 15% per Crystal Shrapnel past 3, at 6" },
          NAVIA_P2,
        ],
      },
    ],
  },
  Yanfei: {
    // KQM quick guide: opener "N1 Q N1C N1 E C", then "3[N3C]". Her Burst and Skill grant the most Scarlet Seals,
    // and each Normal Attack adds one (3 max): every Charged Attack consumes 3. Passive 1: +5% Pyro DMG per Seal
    // consumed for 6s: +15% on the 4 Charged Attacks after the first. Passive 2 (#225): "When Yanfei's Charged Attack
    // deals a CRIT Hit to opponents, she will deal an additional instance of AoE Pyro DMG equal to 80% of her ATK. This
    // DMG counts as Charged Attack DMG": one per Charged Attack, at her CRIT Rate.
    combo: "N1 Q N1C N1 E C 3[N3C]",
    hits: [
      { table: "normal", label: "1-Hit DMG", count: 6, type: N },
      { table: "normal", label: "2-Hit DMG", count: 3, type: N },
      { table: "normal", label: "3-Hit DMG", count: 3, type: N },
      { table: "normal", label: "Charged Attack", pick: 3, count: 5, type: CH },
      { from: "passive2", re: /AoE Pyro DMG equal to (\d+)% of her ATK/, count: 5, type: CH, perCrit: true },
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
    ],
    buffs: [
      { kind: "dmgBonus", from: "passive1", re: /increase Yanfei's Pyro DMG Bonus by (\d+)%/, times: 3, share: 4 / 5, types: [CH] },
      { kind: "dmgBonus", table: "burst", label: "Charged Attack DMG Bonus", types: [CH] },
    ],
    // #119. KQM quick guide (fetched 2026-10-28), Normal Attack combos after the same opener: "3[N3C] Standard combo
    // that ensures a Hydro aura ... when using either non-C6 Xingqiu or non-C2 Yelan"; "4[N2C] Highest-damage normal
    // combo ... Generally requires a high amount of off-field Hydro" (so with C6 Xingqiu or C2 Yelan); Reaction DPS
    // "5[N2C] This combo allows for the most possible Overloaded procs"; Plunge Combos (Xianyun) "E 8[JhPD] The
    // preferred combo if Furina is the sole Hydro unit" (high plunges and their collision hits, as Xiao's; no Burst).
    combos: [
      {
        combo: "E 8[JhPD], with Xianyun",
        when: [{ members: [["Xianyun"], ["Furina"]], elements: { Hydro: 1 } }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "normal", label: "Low/High Plunge DMG", pick: 1, count: 8, type: PL },
          { table: "normal", label: "Plunge DMG", count: 8, type: PL, collision: true },
        ],
        buffs: [],
      },
      {
        combo: "N1 Q N1C N1 E C 4[N2C]",
        when: [{ memberConstellations: { Xingqiu: 6, Yelan: 2 } }],
        hits: [
          { table: "normal", label: "1-Hit DMG", count: 7, type: N },
          { table: "normal", label: "2-Hit DMG", count: 4, type: N },
          { table: "normal", label: "Charged Attack", pick: 3, count: 6, type: CH },
          { from: "passive2", re: /AoE Pyro DMG equal to (\d+)% of her ATK/, count: 6, type: CH, perCrit: true },
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "burst", label: "Skill DMG", count: 1, type: BU },
        ],
        buffs: [
          { kind: "dmgBonus", from: "passive1", re: /increase Yanfei's Pyro DMG Bonus by (\d+)%/, times: 3, share: 5 / 6, types: [CH] },
          { kind: "dmgBonus", table: "burst", label: "Charged Attack DMG Bonus", types: [CH] },
        ],
      },
      {
        combo: "N1 Q N1C N1 E C 5[N2C]",
        when: [{ reaction: "overloaded" }],
        hits: [
          { table: "normal", label: "1-Hit DMG", count: 8, type: N },
          { table: "normal", label: "2-Hit DMG", count: 5, type: N },
          { table: "normal", label: "Charged Attack", pick: 3, count: 7, type: CH },
          { from: "passive2", re: /AoE Pyro DMG equal to (\d+)% of her ATK/, count: 7, type: CH, perCrit: true },
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "burst", label: "Skill DMG", count: 1, type: BU },
        ],
        buffs: [
          { kind: "dmgBonus", from: "passive1", re: /increase Yanfei's Pyro DMG Bonus by (\d+)%/, times: 3, share: 6 / 7, types: [CH] },
          { kind: "dmgBonus", table: "burst", label: "Charged Attack DMG Bonus", types: [CH] },
        ],
      },
    ],
  },
  Cyno: {
    // KQM quick guide, non-Thundering Fury: "E (N1) Q N2E 3[N5 N2E]" ((N1) optional, left out): his Skill before the
    // Burst, then 4 Mortuary Rites; KQM: ideal combos use the Skill "during 3 Endseer stance windows", so 3 Judications
    // (passive 1: +35% on that Mortuary Rite, "3 Duststalker Bolts" each: 9). Burst Normal Attacks: N2 + 3 N5 + 3 N2,
    // 29 hit instances (3- and 4-Hit hit twice).
    combo: "E Q N2E 3[N5 N2E]",
    hits: [
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "skill", label: "Mortuary Rite DMG", count: 4, type: SK },
      { table: "burst", label: "1-Hit DMG", count: 7, type: N },
      { table: "burst", label: "2-Hit DMG", count: 7, type: N },
      { table: "burst", label: "3-Hit DMG", count: 3, instances: 2, type: N },
      { table: "burst", label: "4-Hit DMG", count: 3, instances: 2, type: N },
      { table: "burst", label: "5-Hit DMG", count: 3, type: N },
      { from: "passive1", re: /Duststalker Bolts that deal (\d+)% of Cyno's ATK/, count: 9, type: SK },
      // Passive 2: DMG from his EM on those same hits, so no Aggravate or teammates' flat DMG of its own (addOn).
      { from: "passive2", re: /Normal Attack DMG is increased by (\d+)% of his Elemental Mastery/, stat: "em", count: 29, type: N, addOn: true },
      { from: "passive2", re: /Duststalker Bolt DMG .*? increased by (\d+)% of his Elemental Mastery/, stat: "em", count: 9, type: SK, addOn: true },
    ],
    buffs: [
      { kind: "emBonus", table: "burst", label: "Elemental Mastery Bonus" },
      // Judication's +35% on 3 of the 4 Mortuary Rites, averaged; no flat DMG lands on them, so as a multiplier.
      { kind: "baseDmgMultiplier", value: 0.35 * 3 / 4, labels: ["Mortuary Rite DMG"] },
    ],
    combos: [
      {
        // #119. KQM quick guide (fetched 2026-10-28), 4pc Thundering Fury: "Cyno should aim to use his Skill during each
        // Endseer stance and between each Endseer stance", "E (N1) Q E 6[N4E] This is the preferred combo for C0 Cyno on
        // 4pc TF" ((N1) left out); its alternative "has 6 Skill uses (instead of 7 as above)": 7 Mortuary Rites after the
        // first Skill. Still 3 Endseer windows, so 3 Judications (9 bolts). Normal Attacks: 6 N4, 36 hit instances.
        combo: "E Q E 6[N4E]",
        when: [{ sets: ["Thundering Fury"] }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "skill", label: "Mortuary Rite DMG", count: 7, type: SK },
          { table: "burst", label: "1-Hit DMG", count: 6, type: N },
          { table: "burst", label: "2-Hit DMG", count: 6, type: N },
          { table: "burst", label: "3-Hit DMG", count: 6, instances: 2, type: N },
          { table: "burst", label: "4-Hit DMG", count: 6, instances: 2, type: N },
          { from: "passive1", re: /Duststalker Bolts that deal (\d+)% of Cyno's ATK/, count: 9, type: SK },
          { from: "passive2", re: /Normal Attack DMG is increased by (\d+)% of his Elemental Mastery/, stat: "em", count: 36, type: N, addOn: true },
          { from: "passive2", re: /Duststalker Bolt DMG .*? increased by (\d+)% of his Elemental Mastery/, stat: "em", count: 9, type: SK, addOn: true },
        ],
        buffs: [
          { kind: "emBonus", table: "burst", label: "Elemental Mastery Bonus" },
          { kind: "baseDmgMultiplier", value: 0.35 * 3 / 7, labels: ["Mortuary Rite DMG"] },
        ],
      },
    ],
  },
  Mualani: {
    // KQM quick guide: "3[3-stacked bite]", "She uses 3 fully stacked Sharky's Bites": each a Sharky's Surging Bite
    // (Normal Attack DMG) at 3 Wave Momentum stacks. Her Burst "if available" (Energy decides). On one opponent her
    // missiles have no other marked target. Passive 2 (#482): "After a nearby party member triggers a Nightsoul Burst,
    // Mualani will gain 1 stack of Wavechaser's Exploits [...] Max 3 stacks. When she uses Boomsharka-laka, [...] increase
    // the DMG of this Boomsharka-laka by 15%/30%/45% of her Max HP based on the number of stacks cleared": a stack per party
    // Nightsoul Burst in the rotation, up to 3 on her Burst (as Kinich's Hunter's Experience, #288).
    combo: "E 3[N1]",
    hits: [
      { table: "skill", label: "Sharky's Bite Base DMG", count: 3, type: N, tag: "bite" },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
      { from: "passive2", re: /Boomsharka-laka by (\d+)%\/\d+%\/\d+% of her Max HP/, stat: "hp", count: 0, type: BU, addOn: true, nightsoulBursts: "Skill DMG", nightsoulMax: 3 },
    ],
    buffs: [
      { kind: "addPerStack", table: "skill", label: "Wave Momentum DMG Bonus", stacks: 3, stat: "hp", hits: "bite" },
      { kind: "addPerStack", table: "skill", label: "Sharky's Surging Bite Additional DMG Bonus", stacks: 1, stat: "hp", hits: "bite" },
    ],
  },
  "Arataki Itto": {
    // KQM's Itto Mastersheet (#229; linked from https://keqingmains.com/q/itto-quickguide/, sheet
    // 1mLqhh2OROZ1TItzkvSeEoGIbwsqahXJJ-fD6kS1wlfA, Itto and Combos tabs, fetched 2026-10-18): default combo "C0 0PS
    // Ceiling", na1 e na2 na3 c3f n4 c4f E f, all in his Burst. Its hit counts, buffed plus snapshotted parts: n1 2, n2 2,
    // n3 2, n4 1, ca 7, cf 3, e 2. Burst: ATK from DEF; passive 2 adds 35% DEF to every Kesagiri slash (ca and cf).
    combo: "Q N1 E N2 N3 C3F N4 C4F E F",
    hits: [
      { table: "normal", label: "1-Hit DMG", count: 2, type: N },
      { table: "normal", label: "2-Hit DMG", count: 2, type: N },
      { table: "normal", label: "3-Hit DMG", count: 2, type: N },
      { table: "normal", label: "4-Hit DMG", count: 1, type: N },
      { table: "normal", label: "Arataki Kesagiri Combo Slash DMG", count: 7, type: CH },
      { table: "normal", label: "Arataki Kesagiri Final Slash DMG", count: 3, type: CH },
      { from: "passive2", re: /increased by (\d+)% of Arataki Itto's DEF/, stat: "def", count: 10, type: CH, addOn: true },
      { table: "skill", label: "Skill DMG", count: 2, type: SK },
    ],
    buffs: [{ kind: "atkFromDef", table: "burst", label: "ATK Bonus" }],
  },
  Tartaglia: {
    // KQM's full guide (#232; https://keqingmains.com/tartaglia/, fetched 2026-10-18): its calc rotation "Q E + 3[mN2C]
    // 2[mN3C] (%Riptide Slash)"; the Weapon Calcs it links (sheet 1gPXar-_tcy2glyjLp0d8Rnr_qaXLEI1OLI79SU2d0bg,
    // Information tab, "Buffs per hit") list the hits: ranged Q, Stance Change, mN1 x5, mN2 x5, mN3 x2, melee Charged
    // Attack x5 (CA1 + CA2 each) and Riptide Slash x4. Melee Normal and Charged Attacks are Normal / Charged Attack DMG;
    // Riptide Slash and the Stance Change are Skill DMG.
    combo: "Q E 3[mN2C] 2[mN3C]",
    hits: [
      { table: "burst", label: "Skill DMG: Ranged", count: 1, type: BU },
      { table: "skill", label: "Stance Change DMG", count: 1, type: SK },
      { table: "skill", label: "1-Hit DMG", count: 5, type: N },
      { table: "skill", label: "2-Hit DMG", count: 5, type: N },
      { table: "skill", label: "3-Hit DMG", count: 2, type: N },
      { table: "skill", label: "Charged Attack DMG", count: 5, type: CH, instances: 2 },
      { table: "skill", label: "Riptide Slash", count: 4, type: SK },
    ],
    buffs: [],
  },
  Aloy: {
    // KQM's Aloy freeze calc (#232; "Aloy Weapon Calcs" by Greyhound#7836, linked from https://keqingmains.com/aloy/;
    // sheet 1tqQ3ZXky1vrSElLZPgi_qM94q9pX2eGbZpPXOasfjbc, "Aloy freeze" tab, fetched 2026-10-18): "Rotation" (C4) "7 N3RR
    // 1 E 1 Q"; "NA count" 7, "E count" 1, "Q count" 1 (C64-C67). The sheet doesn't spell out "N3RR"; its "NA string" is
    // 236.80% at 88 frames (C234-C235) = her level-9 N1 (35.52% + 39.96%) + N2 (72.52%) + N3 (88.80%), "Infused? TRUE"
    // (C88): an N3 string in Rushing Ice. "E" 641.92% (C240) = Freeze Bomb 301.92% + 5 Chillwater Bomblets x 68%; "Q"
    // 610.64% (C243). 7 x 88 + 67 + 118 frames = 13.35 s, its "Rotation Duration" (C19). Its NA DMG% bonus 64.58% (C109)
    // = Rushing Ice's 45.33% + 19.25%, passive 2's 3.5%/s ramp to 35% averaged (0.55 of the cap); ATK% 16% (C105) is
    // passive 1.
    combo: "E Q 7[N3]",
    hits: [
      { table: "normal", label: "1-Hit DMG", count: 7, type: N, instances: 2 },
      { table: "normal", label: "2-Hit DMG", count: 7, type: N },
      { table: "normal", label: "3-Hit DMG", count: 7, type: N },
      { table: "skill", label: "Freeze Bomb DMG", count: 1, type: SK },
      { table: "skill", label: "Chillwater Bomblet DMG", count: 5, type: SK },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
    ],
    buffs: [
      { kind: "dmgBonus", table: "skill", label: "Rushing Ice Normal Attack DMG Bonus", types: [N] },
      { kind: "dmgBonus", from: "passive2", re: /maximum Cryo DMG Bonus increase of (\d+)%/, share: 0.55, types: [N] },
      { kind: "atkPct", from: "passive1", re: /her ATK is increased by (\d+)%/ },
    ],
  },
  Noelle: {
    // KQM quick guide: N3D is "Noelle's bread and butter combo"; its rotation for Linnea, Columbina and Illuga or
    // Furina or Gorou: "Noelle EQ 5[N3D] N2" (strings vary by team, KQM). Burst: ATK from DEF.
    combo: "EQ 5[N3D] N2",
    hits: [
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "burst", label: "Burst DMG", count: 1, type: BU },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
      { table: "normal", label: "1-Hit DMG", count: 6, type: N },
      { table: "normal", label: "2-Hit DMG", count: 6, type: N },
      { table: "normal", label: "3-Hit DMG", count: 5, type: N },
    ],
    buffs: [{ kind: "atkFromDef", table: "burst", label: "ATK Bonus" }],
  },
  "Shikanoin Heizou": {
    // KQM quick guide, C0 with Burst: "N1C Q (N1) E" ((N1) optional: "to fully stack Declension in the first
    // rotation", left out); his Skill at 4 Declension stacks and Conviction ("When you possess 4 Declension stacks, the
    // Conviction effect will be produced"). Windmuster Iris: one on a single opponent, only with an element to absorb
    // (lands with Swirl). Passive 2's party EM is a buff for the others.
    combo: "N1C Q E",
    hits: [
      { table: "normal", label: "1-Hit DMG", count: 1, type: N },
      { table: "normal", label: "Charged Attack", count: 1, type: CH },
      { table: "burst", label: "Fudou Style Vacuum Slugger DMG", count: 1, type: BU },
      { table: "burst", label: "Windmuster Iris DMG", count: 1, type: BU, when: { reaction: "swirl" } },
      { table: "skill", label: "Skill DMG", count: 1, type: SK, tag: "heartstopper" },
    ],
    buffs: [
      { kind: "addPerStack", table: "skill", label: "Declension DMG Bonus", stacks: 4, hits: "heartstopper" },
      { kind: "addPerStack", table: "skill", label: "Conviction DMG Bonus", stacks: 1, hits: "heartstopper" },
    ],
  },
  Gaming: {
    // KQM quick guide, Vaporize default: Burst, then "seven Skill-plunge cycles"; "Man Chai is resummoned every time
    // Gaming performs his enhanced Plunging Attack" above 50% HP, and KQM counts 4-6 enhanced plunges during the
    // Burst state: 5 Man Chai Smashes. Passive 2: +20% Charmed Cloudstrider DMG at 50% HP or more (his own healing,
    // passive 1, keeps him there).
    combo: "Q 7[EP]",
    hits: [
      { table: "skill", label: "Plunging Attack: Charmed Cloudstrider DMG", count: 7, type: PL },
      { table: "burst", label: "Suanni Man Chai Smash DMG", count: 5, type: BU },
    ],
    buffs: [{ kind: "dmgBonus", from: "passive2", re: /Charmed Cloudstrider will deal (\d+)% more DMG/, types: [PL] }],
    combos: [
      {
        // KQM, Melt default: Burst, then "five to six Skill-plunge cycles": 5.5.
        combo: "Q 5.5[EP]",
        when: [{ reaction: "melt" }],
        hits: [
          { table: "skill", label: "Plunging Attack: Charmed Cloudstrider DMG", count: 5.5, type: PL },
          { table: "burst", label: "Suanni Man Chai Smash DMG", count: 5, type: BU },
        ],
      },
      {
        // His tagged main reaction is Melt, so a default combo would amplify by Melt: KQM's Vaporize default (the hits
        // above) gets its own entry for Vaporize teams (#239 found it unamplified).
        combo: "Q 7[EP]",
        when: [{ reaction: "vaporize" }],
        hits: [
          { table: "skill", label: "Plunging Attack: Charmed Cloudstrider DMG", count: 7, type: PL },
          { table: "burst", label: "Suanni Man Chai Smash DMG", count: 5, type: BU },
        ],
      },
    ],
  },
  Diluc: {
    // KQM quick guide: "Q N2E N2E N2E N2", "An easy and consistent combo for sustained damage": his Burst, 3 Searing
    // Onslaughts and 4 N2 strings, all inside Dawn's Pyro Infusion (8s, +4s from passive 2, which adds 20% Pyro DMG
    // while it lasts). Dawn's DoT (#225): the quick guide, "On larger enemies that cannot be pushed back, you will usually
    // only get 2-3 instances of DoT" (midpoint 2.5; https://keqingmains.com/q/diluc-quickguide/, fetched 2026-10-18).
    combo: "Q N2E N2E N2E N2",
    hits: [
      { table: "burst", label: "Slashing DMG", count: 1, type: BU },
      { table: "burst", label: "DoT", count: 2.5, type: BU },
      { table: "burst", label: "Explosion DMG", count: 1, type: BU },
      { table: "skill", label: "1-Hit DMG", count: 1, type: SK },
      { table: "skill", label: "2-Hit DMG", count: 1, type: SK },
      { table: "skill", label: "3-Hit DMG", count: 1, type: SK },
      { table: "normal", label: "1-Hit DMG", count: 4, type: N },
      { table: "normal", label: "2-Hit DMG", count: 4, type: N },
    ],
    buffs: [{ kind: "dmgBonus", from: "passive2", re: /Diluc gains (\d+)% Pyro DMG Bonus/, types: [N, SK] }],
  },
  Keqing: {
    // KQM quick guide, without 4pc Thundering Fury: "EQE 5[N1C] (N1)" ((N1) optional, left out): Lightning Stiletto,
    // Burst (KQM library: Consecutive Slash "40.8% x 8"), Thunderclap Slash, then 5 N1C (her Charged Attack: "2 rapid
    // sword strikes") in passive 1's Electro Infusion. Passive 2: +15% CRIT Rate for 8s from her Burst: every hit
    // after it (KQM: the combo fits "an ~8s window").
    combo: "EQE 5[N1C]",
    hits: [
      { table: "skill", label: "Lightning Stiletto DMG", count: 1, type: SK },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
      { table: "burst", label: "Consecutive Slash DMG", count: 1, instances: 8, type: BU }, // the row is 40.8% x 8
      { table: "burst", label: "Last Attack DMG", count: 1, type: BU },
      { table: "skill", label: "Thunderclap Slash DMG", count: 1, instances: 2, type: SK }, // the row is x 2
      { table: "normal", label: "1-Hit DMG", count: 5, type: N },
      { table: "normal", label: "Charged Attack DMG", count: 5, instances: 2, type: CH },
    ],
    buffs: [
      {
        kind: "critRate",
        from: "passive2",
        re: /CRIT Rate is increased by (\d+)%/,
        labels: ["Skill DMG", "Consecutive Slash DMG", "Last Attack DMG", "Thunderclap Slash DMG", "1-Hit DMG", "Charged Attack DMG"],
      },
    ],
    combos: [
      {
        // #119. KQM quick guide (fetched 2026-10-28): "EQE N1C N1 E 3[N1C] (N1) Keqing's default combo when using 4pc TF",
        // "Detonating the second Stiletto instead of teleporting onto it is mandatory for 4pc TF to outdamage other
        // options": a second Lightning Stiletto, detonated by the next Charged Attack (a second Thunderclap Slash).
        combo: "EQE N1C N1 E 3[N1C]",
        when: [{ sets: ["Thundering Fury"] }],
        hits: [
          { table: "skill", label: "Lightning Stiletto DMG", count: 2, type: SK },
          { table: "burst", label: "Skill DMG", count: 1, type: BU },
          { table: "burst", label: "Consecutive Slash DMG", count: 1, instances: 8, type: BU },
          { table: "burst", label: "Last Attack DMG", count: 1, type: BU },
          { table: "skill", label: "Thunderclap Slash DMG", count: 2, instances: 2, type: SK },
          { table: "normal", label: "1-Hit DMG", count: 5, type: N },
          { table: "normal", label: "Charged Attack DMG", count: 4, instances: 2, type: CH },
        ],
        buffs: [
          {
            kind: "critRate",
            from: "passive2",
            re: /CRIT Rate is increased by (\d+)%/,
            labels: ["Skill DMG", "Consecutive Slash DMG", "Last Attack DMG", "Thunderclap Slash DMG", "1-Hit DMG", "Charged Attack DMG"],
          },
        ],
      },
    ],
  },
  Kaveh: {
    // KQM Kaveh quick guide (keqingmains.com/q/kaveh-quickguide/, linked by Jessie 2026-10-20, #262): "Kaveh EQ 2[N3D]
    // N1 E 2[N3D] N2 E (N2)", "For C1-C0 Kaveh" ((N2) optional, "can be omitted to save rotation length": left out). Its
    // C2+ combo is "EQ N3D N4 E N4D N4 E (N2)". 3 Skills, his Burst, 15 Normal Attacks in its Dendro infusion; each is one
    // hit at the standard 2.5s/3 hits ICD (wiki Schematic Setup, Advanced Properties). His Bloom is in the Bloom lines
    // (#490: the aura budget serves his reacting hits first, score.ts), with Painted Dome's Dendro Core bonus (the Bloom
    // lines read every member's reaction bonuses, his too: kit.ts reactionBonusesFor, #256); passive 2's EM only feeds
    // those reactions.
    combo: "EQ 2[N3D] N1 E 2[N3D] N2 E",
    hits: [
      { table: "skill", label: "Skill DMG", count: 3, type: SK },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
      { table: "normal", label: "1-Hit DMG", count: 6, type: N },
      { table: "normal", label: "2-Hit DMG", count: 5, type: N },
      { table: "normal", label: "3-Hit DMG", count: 4, type: N },
    ],
    buffs: [],
  },
  "Traveler (Cryo)": {
    // #236: no KQM guide. GameWith's Cryo Traveler guide (gamewith.net/genshin-impact/article/show/77315, fetched
    // 2026-10-20), "Premium Stellar-Conduct Traveler Team Rotation" (Yae Miko, Odette, Alyosha; Jessie's Genshin Track
    // rotation for the same team: "Yae EEE -> Alyosha E + Q -> Odette EE -> Traveler E, NA and CA spam, Q when star is
    // full"): "Skill -> [ Normal Attack (x2) -> Charged Attack (x2) ] x2 -> Normal Attack (x2) -> Burst -> Normal
    // Attack (x2) -> Charged Attack": 1 Skill, 8 Normal Attacks (4 1-Hit, 4 2-Hit), 5 Charged Attacks (2 strikes each).
    // Jessie (2026-10-20): they aren't a strong DPS without Stellar Glimmer. This default reads that combo with no
    // Radiance (estimate): Physical attacks, no ice crystals with them (the Star's interval has no rate yet), so no
    // Frostglow and 3 javelin strikes. Left out everywhere: "Frostglow DMG Bonus" (datamine and wiki give 4.69% at
    // level 9 with no unit: per stack or per strike unsourced). No rotation length: their 15s Burst cooldown.
    combo: "E 2[N2 2C] N2 Q N2 C (no Radiance: estimate)",
    hits: [
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "normal", label: "1-Hit DMG", count: 4, type: N, element: "Physical" },
      { table: "normal", label: "2-Hit DMG", count: 4, type: N, element: "Physical" },
      { table: "normal", label: "Charged Attack DMG", count: 5, instances: 2, type: CH, element: "Physical" }, // "{a}+{b}": both strikes
      { table: "burst", label: "Ice Javelin DMG", count: { table: "burst", label: "No. of Strikes in Attack" }, type: BU },
    ],
    buffs: [],
    combos: [
      {
        // GameWith's combo under Radiance: Stellar-Conduct (passive 3: "inside a Polestar Field"). Passive 1: attacks
        // "are converted to Cryo DMG" and "increased by 80% of the Traveler's ATK" (all 18 strikes). The Star "will
        // instead fire an ice crystal at opponents in a coordinated attack when the Traveler hits an opponent ... once
        // every 0.2s": one per attack, 13 (a Charged Attack's 2 rapid strikes, one crystal). Each crystal gives 1
        // Frostglow (max 8); the 10 attacks before the Burst fill it, so "Additional Frostglow Attack Strikes at Stack
        // Max" adds to its strikes, and its DMG "is changed to Cryo DMG of the corresponding Stellar Glimmer reaction".
        combo: "E 2[N2 2C] N2 Q N2 C, Radiance: Stellar-Conduct",
        when: [{ reaction: "stellar-conduct", radiance: true }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "normal", label: "1-Hit DMG", count: 4, type: N },
          { table: "normal", label: "2-Hit DMG", count: 4, type: N },
          { table: "normal", label: "Charged Attack DMG", count: 5, instances: 2, type: CH },
          { from: "passive1", re: /also increased by (\d+)% of the Traveler's ATK/, count: 8, type: N, addOn: true },
          { from: "passive1", re: /also increased by (\d+)% of the Traveler's ATK/, count: 10, type: CH, addOn: true },
          { table: "skill", label: "Ice Crystal DMG", count: 13, type: SK },
          { table: "burst", label: "Stellar-Conduct Ice Javelin Single Strike DMG", count: { table: "burst", label: "No. of Strikes in Attack" }, type: BU, lunar: "stellar-conduct" },
          { table: "burst", label: "Stellar-Conduct Ice Javelin Single Strike DMG", count: { table: "burst", label: "Additional Frostglow Attack Strikes at Stack Max" }, type: BU, lunar: "stellar-conduct" },
        ],
      },
      {
        // GameWith's "Stellar Swirl Traveler Team Rotation" (Odette, Faruzan): "Use their Skill, then Burst. You can use
        // their special Charged Attack after Skill, but it's not necessary": Skill and Burst, the Burst as Stellar Swirl.
        // Outside Stellar-Conduct the Star fires at intervals (no rate yet), so no Frostglow: 3 strikes.
        combo: "E Q, Radiance: Stellar Swirl",
        when: [{ reaction: "stellar-swirl", radiance: true }],
        hits: [
          { table: "skill", label: "Skill DMG", count: 1, type: SK },
          { table: "burst", label: "Stellar Swirl Ice Javelin Single Strike DMG", count: { table: "burst", label: "No. of Strikes in Attack" }, type: BU, lunar: "stellar-swirl" },
        ],
      },
    ],
  },
  "Traveler (Hydro)": {
    // KQM Hydro Traveler quick guide: "Hold Skill can be used to apply Hydro at range for up to 6s, firing up to 22
    // Dewdrops", then the Torrent Surge at its end; "the Hold Skill effectively has a 16s interval between uses"; the
    // Burst "typically every other rotation" (Energy decides here). Left out: Spiritbreath Thorn (no sourced count in a
    // 6s Hold) and Suffusion's HP-based Dewdrop and Torrent Surge bonus (KQM doesn't say it is used).
    combo: "hE Q",
    hits: [
      { table: "skill", label: "Dewdrop DMG", count: 22, type: SK },
      { table: "skill", label: "Torrent Surge DMG", count: 1, type: SK },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
    ],
    buffs: [],
  },
  Razor: {
    // #231. KQM's Multi-Optimization guide (keqingmains.com/misc/multi-optimization/, 2023-06-26), its Physical Razor
    // config: "The assumed rotation is tE Q tE 3x(N4D N3tED)", with these hit weights (both Noblesse states summed;
    // its C6 target left out, C0): N1-N3 6 each, N4 3, Press 5, Burst 1, Soul Companion on N1-N3 6 each and on N4 3.
    // Normal Attacks are Physical; the Wolf Within's Soul Companion hits deal "% Normal Attack DMG" (genshin-db) as
    // Electro, tagged Elemental Burst (wiki Lightning Fang attack table). No rotation length: his 20s Burst cooldown.
    combo: "tE Q tE 3x(N4D N3tED)",
    goblet: "Physical",
    hits: [
      { table: "skill", label: "Press Skill DMG", count: 5, type: SK },
      { table: "burst", label: "Burst DMG", count: 1, type: BU },
      { table: "normal", label: "1-Hit DMG", count: 6, type: N, element: "Physical" },
      { table: "normal", label: "2-Hit DMG", count: 6, type: N, element: "Physical" },
      { table: "normal", label: "3-Hit DMG", count: 6, type: N, element: "Physical" },
      { table: "normal", label: "4-Hit DMG", count: 3, type: N, element: "Physical" },
      { table: "normal", label: "1-Hit DMG", as: "Soul Companion 1-Hit DMG", ofRow: { table: "burst", label: "Soul Companion DMG" }, count: 6, type: BU },
      { table: "normal", label: "2-Hit DMG", as: "Soul Companion 2-Hit DMG", ofRow: { table: "burst", label: "Soul Companion DMG" }, count: 6, type: BU },
      { table: "normal", label: "3-Hit DMG", as: "Soul Companion 3-Hit DMG", ofRow: { table: "burst", label: "Soul Companion DMG" }, count: 6, type: BU },
      { table: "normal", label: "4-Hit DMG", as: "Soul Companion 4-Hit DMG", ofRow: { table: "burst", label: "Soul Companion DMG" }, count: 3, type: BU },
    ],
    buffs: [],
  },
  Eula: {
    // #222. KQM quick guide: "tE Q N4 hE N4", "Eula's default Burst combo, granting her the highest number of Lightfall
    // stacks (~13 without Attack SPD)". Her Normal Attacks and Lightfall Sword are Physical; Skill and Burst casts Cryo.
    // Grimheart: Press gives 1, her Burst 1 (passive 2), so the Hold consumes 2: 2 Icewhirl Brands (Skill text: "Each
    // consumed stack ... converted into an Icewhirl Brand") and passive 1's Shattered Lightfall Sword, "50% of the
    // basic Physical DMG dealt by a Lightfall Sword" (half the base row, no stacks). Her own RES shred: buffs below.
    combo: "tE Q N4 hE N4",
    goblet: "Physical",
    hits: [
      { table: "skill", label: "Press DMG", count: 1, type: SK },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
      { table: "normal", label: "1-Hit DMG", count: 2, type: N, element: "Physical" },
      { table: "normal", label: "2-Hit DMG", count: 2, type: N, element: "Physical" },
      { table: "normal", label: "3-Hit DMG", count: 2, instances: 2, type: N, element: "Physical" },
      { table: "normal", label: "4-Hit DMG", count: 2, type: N, element: "Physical" },
      { table: "skill", label: "Hold DMG", count: 1, type: SK },
      { table: "skill", label: "Icewhirl Brand DMG", count: 2, type: SK },
      { table: "burst", label: "Lightfall Sword Base DMG", count: 1, type: BU, element: "Physical", tag: "lightfall" },
      { table: "burst", label: "Lightfall Sword Base DMG", count: 0.5, type: BU, element: "Physical" },
    ],
    buffs: [
      { kind: "addPerStack", table: "burst", label: "DMG Per Stack", stacks: 13, hits: "lightfall" },
      // #204: her Hold Skill's Physical and Cryo RES Decrease (7s) on the hits after it: the Lightfall Sword explosions
      // and the Icewhirl Brands. Her last N4 string shares its labels with the first, so it goes without (estimate low).
      { kind: "resShred", table: "skill", label: "Physical RES Decrease", elements: ["Physical"], labels: ["Lightfall Sword Base DMG"] },
      { kind: "resShred", table: "skill", label: "Cryo RES Decrease", elements: ["Cryo"], labels: ["Icewhirl Brand DMG"] },
    ],
    combos: [
      {
        // #119. KQM's Eula quick guide (https://keqingmains.com/q/eula-quickguide/, fetched 2026-10-20): "tE Q N3 hE N4
        // D N2 ... should only be used if Eula is buffed by at least 27% Attack SPD (i.e., Pines, Mika, C2 Jean)", 15
        // Lightfall stacks. Mika teams (C0: Pines and C2 Jean are past the model). Same Skill and Burst hits. No Beidou
        // combo: KQM gives no Lightfall stack count for her teams (#119).
        combo: "tE Q N3 hE N4 D N2",
        when: [{ members: [["Mika"]] }],
        hits: [
          { table: "skill", label: "Press DMG", count: 1, type: SK },
          { table: "burst", label: "Skill DMG", count: 1, type: BU },
          { table: "normal", label: "1-Hit DMG", count: 3, type: N, element: "Physical" },
          { table: "normal", label: "2-Hit DMG", count: 3, type: N, element: "Physical" },
          { table: "normal", label: "3-Hit DMG", count: 2, instances: 2, type: N, element: "Physical" },
          { table: "normal", label: "4-Hit DMG", count: 1, type: N, element: "Physical" },
          { table: "skill", label: "Hold DMG", count: 1, type: SK },
          { table: "skill", label: "Icewhirl Brand DMG", count: 2, type: SK },
          { table: "burst", label: "Lightfall Sword Base DMG", count: 1, type: BU, element: "Physical", tag: "lightfall" },
          { table: "burst", label: "Lightfall Sword Base DMG", count: 0.5, type: BU, element: "Physical" },
        ],
        buffs: [
          { kind: "addPerStack", table: "burst", label: "DMG Per Stack", stacks: 15, hits: "lightfall" },
          { kind: "resShred", table: "skill", label: "Physical RES Decrease", elements: ["Physical"], labels: ["Lightfall Sword Base DMG"] },
          { kind: "resShred", table: "skill", label: "Cryo RES Decrease", elements: ["Cryo"], labels: ["Icewhirl Brand DMG"] },
        ],
      },
    ],
  },
  Chasca: {
    // #233. KQM quick guide, normal combo: "E C[6 6 6 6 4]" ("4 rounds of 6 Shells and one round of 3-4 Shells"): 28
    // Shadowhunt Shells. Skill text: of the 4th, 5th and 6th Shells, "For each Pyro, Hydro, Cryo, or Electro character
    // in the party, one Shadowhunt Shell will randomly be Converted into a Shining Shadowhunt Shell" of their element:
    // 1 per such teammate per 6-Shell round (3 at most), 1 in the 4-Shell round (only its 4th Shell): 5/9/13 for 1/2/3
    // teammates. Passive 1: by the number of their element types, a 33.3%/66.7%/100% chance per round that the 3rd Shell
    // converts too (5 rounds: 1.67/3.33/5) and +15%/35%/65% Shining Shell DMG. The rest stay Anemo. Rotation: her Burst
    // cooldown (KQM gives none). Passive 2's Burning Shadowhunt Shots (teammates' Nightsoul Bursts) are left out.
    combo: "E C[6 6 6 6 4]",
    hits: [
      { table: "skill", label: "Resonance DMG", count: 1, type: SK },
      { table: "skill", label: "Shadowhunt Shell DMG", count: 28, type: CH, byTeammates: { elements: ["Pyro", "Hydro", "Cryo", "Electro"], members: [0, -5, -9, -13], types: [0, -5 / 3, -10 / 3, -5] } },
      { table: "skill", label: "Shining Shadowhunt Shell DMG", count: 0, type: CH, element: "teammates", byTeammates: { elements: ["Pyro", "Hydro", "Cryo", "Electro"], members: [0, 5, 9, 13], types: [0, 5 / 3, 10 / 3, 5] } },
    ],
    buffs: [
      { kind: "dmgBonusByTypes", from: "passive1", re: /Shining Shadowhunt Shell by (\d+)%\/(\d+)%\/(\d+)%/, elements: ["Pyro", "Hydro", "Cryo", "Electro"], labels: ["Shining Shadowhunt Shell DMG"] },
    ],
  },
  Varka: {
    // #233. KQM quick guide (accessed 2026-10-24), best combo: "E N1CW N4sE 3[N1CW] N1sE N1 ... They take around 13s to
    // perform" (Jessie, 2026-10-24: his field time as the rotation, kit-overrides rotations): the tap Skill, Sturm und
    // Drang hit 1 seven times, hits 2-4 once, 4 Charged Attacks, Four Winds' Ascension (sE). "Varka's base Sturm und Drang
    // duration often only allows for 1 special Skill charge per rotation ... A Hexerei teammate is also recommended to
    // allow for two casts": the second sE with Secret Rite. His Burst is left out: KQM "it is rarely worth using over his
    // Normal Attacks". Each Sturm und Drang row sums his two claymores ("{a}+{b}"); `term` splits them. KQM: "his left
    // Claymore always deals Anemo damage, while his right Claymore deals Elemental damage based on the standard PHEC
    // Absorption priority: Pyro > Hydro > Electro > Cryo" ("priority"). Wiki (Varka, fetched 2026-10-24): "Hit 1 of Sturm
    // und Drang only deals the other Elemental DMG", "For hits 2-3 of Sturm und Drang, the Anemo DMG occurs before the
    // other Elemental DMG. For hits 4-5 of Sturm und Drang, Azure Devour, and Four Winds' Ascension, the other Elemental
    // DMG occurs before the Anemo DMG": the rows list them in that order (the elemental half is the larger, ~1.86x).
    combo: "E N1CW N4sE 3[N1CW] N1sE N1",
    hits: [
      { table: "skill", label: "Skill DMG", count: 1, type: SK },
      { table: "skill", label: "Sturm und Drang 1-Hit DMG", count: 7, type: N, element: "priority" },
      { table: "skill", label: "Sturm und Drang 2-Hit DMG", term: 0, as: "Sturm und Drang 2-Hit DMG (Anemo)", count: 1, type: N },
      { table: "skill", label: "Sturm und Drang 2-Hit DMG", term: 1, count: 1, type: N, element: "priority" },
      { table: "skill", label: "Sturm und Drang 3-Hit DMG", term: 0, as: "Sturm und Drang 3-Hit DMG (Anemo)", count: 1, type: N },
      { table: "skill", label: "Sturm und Drang 3-Hit DMG", term: 1, count: 1, type: N, element: "priority" },
      { table: "skill", label: "Sturm und Drang 4-Hit DMG", term: 0, count: 1, type: N, element: "priority" },
      { table: "skill", label: "Sturm und Drang 4-Hit DMG", term: 1, as: "Sturm und Drang 4-Hit DMG (Anemo)", count: 1, type: N },
      { table: "skill", label: "Sturm und Drang Charged Attack DMG", term: 0, count: 4, type: CH, element: "priority" },
      { table: "skill", label: "Sturm und Drang Charged Attack DMG", term: 1, as: "Sturm und Drang Charged Attack DMG (Anemo)", count: 4, type: CH },
      { table: "skill", label: "Four Winds' Ascension DMG", term: 0, count: 1, type: SK, element: "priority" },
      { table: "skill", label: "Four Winds' Ascension DMG", term: 1, as: "Four Winds' Ascension DMG (Anemo)", count: 1, type: SK },
      { table: "skill", label: "Four Winds' Ascension DMG", term: 0, as: "Four Winds' Ascension DMG (Secret Rite)", count: 1, type: SK, element: "priority", when: { secretRite: true } },
      { table: "skill", label: "Four Winds' Ascension DMG", term: 1, as: "Four Winds' Ascension DMG (Anemo, Secret Rite)", count: 1, type: SK, when: { secretRite: true } },
    ],
    buffs: [
      // Passive 1: "every 1,000 points of Varka's ATK will grant Varka a 10% Anemo DMG Bonus and corresponding Elemental
      // DMG Bonus ... Up to 25%", and his Sturm und Drang attacks "will deal 140% of their original DMG" with 2 Anemo
      // members or 2 of one PHEC element, "increased to 220%" with both.
      { kind: "dmgBonusPerAtk", from: "passive1", re: /every ([\d,]+) points of Varka's ATK will grant Varka a (\d+)% Anemo DMG Bonus/, max: /Up to (\d+)% bonus DMG/, elements: ["Anemo", "priority"] },
      { kind: "factorByComposition", from: "passive1", one: /will deal (\d+)% of their original DMG/, both: /will be increased to (\d+)%/, labels: VARKA_STURM },
      // Passive 2: 7.5% a stack of Azure Fang's Oath, max 4, when party members Swirl; each member grants one every second
      // and a stack lasts 8s, so a team that keeps Swirling holds all 4 (estimate).
      { kind: "dmgBonus", from: "passive2", re: /by ([\d.]+)% for 8s/, times: 4, types: [N, CH, SK], labels: VARKA_STURM, when: { reaction: "swirl" } },
    ],
  },
  // #356. KQM Lohen quick guide (https://keqingmains.com/q/lohen-quickguide/, fetched 2026-10-28), average gameplay:
  // "E 2[N1C] E/Q 4[N1C] E 5[N1C] E" (Unforeseen Strike enters Masterstroke, which converts his Normal and Charged
  // Attacks to Cryo: the skill table's attack rows; then 3 casts of the special Skill or his Burst), "you can cast
  // Lohen's Burst instead of his special Skill when it's available": the Burst once (estimate: every rotation), so 2
  // Etched Into Bone and Soul. Will to Win (the wiki: 20 per teammate hit of at least 10x his Base ATK, passive 1 +60
  // at 30x; capped at 100 at C0) adds 0.4% of his ATK per point to each instance of both: 100 at each cast (estimate:
  // KQM, "cast Lohen's special Skill after Joy and Will to Win are full"; 30x hits are "fairly easy" with off-field
  // Melt). Passive 2's 15% ATK after a teammate's Cryo reaction (estimate: his teams keep one going). Secret Rite
  // (passive 4): +40% Normal and Charged Attack DMG for 6s after each cast at half Will to Win or more: the 9 N1C after
  // the first cast (each later string fits in 6s; estimate), not the first 2. Rotation: kit-overrides.json, 20s. GameWith's
  // Melt teams (Durin, Emilie) agree: "[ [ Normal Attack > Charged Attack ] x2 > Special Skill > Burst (Optional) ] x3".
  Lohen: {
    combo: "E 2[N1C] E/Q 4[N1C] E 5[N1C] E",
    hits: [
      { table: "skill", label: "1-Hit DMG", count: 11, type: N },
      { table: "skill", label: "Charged Attack DMG", count: 11, instances: 2, type: CH },
      { table: "skill", label: "Etched Into Bone and Soul DMG", count: 2, instances: 4, type: SK, tag: "etched" },
      { table: "burst", label: "Skill DMG", count: 1, instances: 6, type: BU, tag: "judgment" },
    ],
    buffs: [
      { kind: "addPerStack", table: "skill", label: "DMG Increase From Will to Win", stacks: 100, hits: "etched" },
      { kind: "addPerStack", table: "burst", label: "DMG Increase From Will to Win", stacks: 100, hits: "judgment" },
      { kind: "atkPct", from: "passive2", re: /while Lohen's ATK is increased by (\d+)%/ },
      { kind: "dmgBonus", from: "passive4", re: /Charged Attack DMG will be increased by (\d+)%/, types: [N, CH], share: 9 / 11, when: { secretRite: true } },
    ],
    combos: [
      {
        // KQM's "E 15~17[N1C] (N1 E)", "Use Case: No Hexerei Teammate, Low Will to Win Generation, Freeze, Mono Cryo":
        // "executing more N1C strings during Lohen's field time can result in higher DPS"; "With average gameplay, Lohen
        // can perform 15~16 N1C strings in a row". GameWith's Freeze team (https://gamewith.net/genshin-impact/article/
        // show/75658, via Jessie, 2026-10-28): "[ Normal Attack (x1) > Charged Attack ] x16". No special Skill or Burst.
        combo: "E 16[N1C]",
        when: [{ reaction: "freeze" }],
        hits: [
          { table: "skill", label: "1-Hit DMG", count: 16, type: N },
          { table: "skill", label: "Charged Attack DMG", count: 16, instances: 2, type: CH },
        ],
        buffs: [{ kind: "atkPct", from: "passive2", re: /while Lohen's ATK is increased by (\d+)%/ }],
      },
    ],
  },
  // #234. KQM Sandrone quick guide (https://keqingmains.com/q/sandrone-quickguide/, fetched 2026-10-28): "3[C E] (Q)
  // This is Sandrone's default on-field combo at C0", "20s rotations are assumed" (kit-overrides rotations), its ERC
  // "Burst Every Rotation". "Sandrone's Charged Attacks comprise the majority of her personal damage": each Charged
  // Attack summons Fagio, whose beam fills Decoding Power to 100 (Power Overdrive), and "Sandrone's Skill resets Fagio's
  // state". Beams per Charged Attack: 3 (estimate: tags.json "hold CA (3 beams)"; KQM's C2/C6 notes have the third as
  // "the final beam"). Prydwen (https://www.prydwen.gg/genshin-impact/characters/sandrone, via Jessie, 2026-10-28): "at C0
  // deals up to 3 sets of attacks, with each set consisting of 3 instances of Cryo damage and one 'Condensed Beam'"; the
  // wiki's Decoding mode has "a sweeping fire attack, as well as fire condensed beams at intervals", so the 3 Cryo
  // instances are Sweeping Fire: 9 per Charged Attack. Her Skill fires 2 Prism Shots. In Radiance:
  // Stellar Glimmer (her passive 3: inside a Polestar Field, or 8s after a Stellar Swirl; Stellar-Conduct first) the
  // condensed beams, the second Prism Shot and the Convective Inhibition Ray are direct Stellar hits (0U: none
  // reacting). Passive 1 (KQM: each Skill drains Decoding Power from ~100, "If you cancel too early, Fagio cannot fully
  // repair"): every second Prism Shot at 400%, and 10 Refined Tactics stacks (one per 10 points lost, max 10) cleared
  // by her Burst: "100% + (number of stacks cleared) × 10%", so 200%. In her damage, so no flat Stellar points.
  // Passive 2's EM (8 per 100 ATK) at its 160 cap (estimate: 2,000 ATK).
  Sandrone: {
    radianceInDamage: true,
    combo: "3[C E] (Q)",
    hits: [
      { table: "normal", label: "Charged Attack Sweeping Fire DMG", count: 27, type: CH },
      { table: "normal", label: "Charged Attack Condensed Beam DMG", count: 9, type: CH },
      { table: "skill", label: "Prism Shot DMG", count: 6, type: SK },
      { table: "burst", label: "Bombardment DMG", count: 1, instances: 3, type: BU },
      { table: "burst", label: "Convective Inhibition Ray DMG", count: 1, type: BU },
    ],
    buffs: [{ kind: "emBonus", from: "passive2", re: /The maximum increase she can gain this way is (\d+)/ }],
    combos: [SC, SS].map((r) => {
      const name = r === SC ? "Stellar-Conduct" : "Stellar Swirl";
      return {
        combo: `3[C E] (Q), Radiance: ${name}`,
        when: [{ reaction: r, radiance: true }],
        hits: [
          { table: "normal", label: "Charged Attack Sweeping Fire DMG", count: 27, type: CH },
          { table: "normal", label: `Charged Attack Condensed Beam ${name} DMG`, count: 9, reacting: 0, type: CH, lunar: r },
          { table: "skill", label: "Prism Shot DMG", count: 3, type: SK },
          { table: "skill", label: `Prism Shot ${name} DMG`, ofText: { from: "passive1", re: /will deal (\d+)% of its original DMG/ }, count: 3, reacting: 0, type: SK, lunar: r },
          { table: "burst", label: "Bombardment DMG", count: 1, instances: 3, type: BU },
          { table: "burst", label: `Convective Inhibition Ray ${name} DMG`, count: 1, reacting: 0, type: BU, lunar: r },
        ],
        buffs: [
          { kind: "emBonus", from: "passive2", re: /The maximum increase she can gain this way is (\d+)/ },
          { kind: "baseDmgMultiplier", value: 10 * 0.1, labels: [`Convective Inhibition Ray ${name} DMG`] },
          { kind: "lunarBaseBonus", from: "passive3", re: /increased by ([\d.]+)% for every 100 points of Sandrone's ATK/, per: 100, stat: "atk", max: /maximum increase of (\d+)%/ },
        ],
      };
    }),
  },
  Freminet: {
    // #231. KQM quick guide, Cryo Skill DPS: "EQE 4[2E N1] 2E" ("maximizes the number of Pressure Level 0 casts per
    // rotation"): 6 Upward Thrusts, 6 Level 0 Shattering Pressures (Cryo), 4 Normal Attacks (Physical) and the frost
    // each unleashes in Pers Timer (Cryo, Skill DMG; his Burst: "200% of their original DMG"). His main reaction is
    // Freeze, so this is his default. Left out: Spiritbreath Thorns (one per 9s interval, no sourced count) and passive 2
    // (+40% Shattering Pressure after a Shatter).
    combo: "EQE 4[2E N1] 2E",
    hits: [
      { table: "skill", label: "Upward Thrust DMG", count: 6, type: SK },
      { table: "burst", label: "Skill DMG", count: 1, type: BU },
      { table: "skill", label: "Level 0 Shattering Pressure DMG", count: 6, type: SK },
      { table: "normal", label: "1-Hit DMG", count: 4, type: N, element: "Physical" },
      { table: "skill", label: "Frost DMG", count: 4, type: SK },
    ],
    buffs: [{ kind: "baseDmgMultiplier", value: 1, labels: ["Frost DMG"] }],
    combos: [
      {
        // KQM, Physical Skill DPS: "EQ N2E 3[EN2E N1]" ("maximizes the number of Pressure Level 4 casts"; the last
        // iteration "often only EN2E or EN3E": the notation as given). In his Burst each Normal Attack adds 2 Pressure
        // Levels, so N2 reaches Level 4: 4 Thrusts, 4 Level 4 Shattering Pressures (Physical), 11 Normal Attacks and
        // their frost. Superconduct teams; a Physical goblet on the benchmark build.
        combo: "EQ N2E 3[EN2E N1]",
        when: [{ reaction: "superconduct" }],
        goblet: "Physical",
        hits: [
          { table: "skill", label: "Upward Thrust DMG", count: 4, type: SK },
          { table: "burst", label: "Skill DMG", count: 1, type: BU },
          { table: "skill", label: "Level 4 Shattering Pressure DMG", count: 4, type: SK, element: "Physical" },
          { table: "normal", label: "1-Hit DMG", count: 7, type: N, element: "Physical" },
          { table: "normal", label: "2-Hit DMG", count: 4, type: N, element: "Physical" },
          { table: "skill", label: "Frost DMG", count: 11, type: SK },
        ],
      },
    ],
  },
};

// Which carry hits react (#226): on one opponent, the hits that apply their element (kit-overrides.json `carryIcd`, from
// the Genshin Impact Wiki's Internal Cooldown/Data table), each taken to find the aura it reacts with. Hits of one ICD
// tag and type share a counter: with `every` k, hits 1, k+1, 2k+1... of the rotation apply; the timer's resets are
// left out (estimate: the hits are taken as close together, so this is a lower bound), unless `windows` says how many
// separate timer windows they fall in (uses further apart than the reset, e.g. Ayato's two Skills), each starting the
// counter over. "first": one hit per use applies (`count` is the number of uses, each use's hits land inside the
// reset: estimate). `hits`: hits per count when the row's value sums several (Ayaka's Charged Attack, "x3") and
// `instances` doesn't split it. "none": every hit applies. A hit's `reacting` is its share of the group's applying
// hits times its count. Hits without an entry, or with a sourced `reacting`, keep theirs (damage.ts falls back to its
// flat share for hits with neither).
const STANDARD_CARRY_ICD = { reset: 2.5, every: 3 }; // wiki: Default ICD Type, "2.5" s, "1 0 0 as the repetend"
// How many of the first m hits of a counter apply: hits 1, k+1, 2k+1..., a part hit counting as its fraction.
const applying = (m, every) => {
  if (every === "first") return Math.min(1, m);
  const whole = Math.floor(m);
  return Math.ceil(whole / every) + (whole % every === 0 ? m - whole : 0);
};
const icdUsed = new Set(); // carryIcd keys some hit read, so a misspelt one fails the build
function icdReacting(id, hits, keys) {
  const table = OVERRIDES.carryIcd?.[id] ?? {};
  const groups = new Map();
  hits.forEach((h, i) => {
    const icd = keys[i] && table[keys[i]];
    if (!icd) return;
    icdUsed.add(`${id}|${keys[i]}`);
    if (icd === "none") return void (h.reacting = h.count);
    const { reset, every } = { ...STANDARD_CARRY_ICD, ...icd };
    if (!icd.tag || !(reset > 0) || !(every === "first" || every >= 1)) throw new Error(`${id}: carryIcd "${keys[i]}" needs tag, reset, every`);
    const key = `${icd.tag}|${reset}|${every}`;
    if (!groups.has(key)) groups.set(key, { every, rows: [], windows: undefined });
    const g = groups.get(key);
    g.rows.push({ h, hits: h.count * (h.instances ?? icd.hits ?? 1) });
    if (icd.windows !== undefined) g.windows = icd.windows;
  });
  for (const g of groups.values()) {
    const n = g.rows.reduce((a, r) => a + r.hits, 0);
    const uses = g.rows.reduce((a, r) => a + r.h.count, 0);
    if (!(n > 0)) continue;
    const windows = g.windows ?? (g.every === "first" ? uses : Math.min(1, uses));
    const share = (windows * applying(n / windows, g.every)) / n;
    for (const r of g.rows) r.h.reacting = round(r.h.count * share);
  }
  return hits;
}

// Reads a CARRIES entry into numbers: each hit's multiplier per stat and count, each buff's value.
function readCarry(id, spec) {
  const talents = talentsOf(id);
  const rates = OVERRIDES.hitRates?.[id] ?? {};
  const tableAttrs = (t) => talents[COMBAT[t === "normal" ? "normal" : t]]?.attributes;
  const text = (from) => talents[from].description.replace(/\s+/g, " ");
  const num = (from, re) => {
    const m = text(from).match(re);
    if (!m) throw new Error(`${id}: pattern ${re} not found in ${from}`);
    return Number(m[1].replace(/,/g, "")); // "1,800"
  };
  const missing = [...(spec.missing ?? [])];
  const readHits = (list) => {
    const hits = [];
    const keys = []; // each hit's carryIcd key ("table: label"), for icdReacting (#226)
    for (const h of list) {
      let count = h.count;
      if (count === "rate") {
        const r = rates[`carry: ${h.label}`];
        if (!r) throw new Error(`${id}: "${h.label}" needs a kit-overrides.json hitRates "carry: ${h.label}" entry`);
        if (r.missing) {
          missing.push(`${h.label} (${r.missing})`);
          continue;
        }
        count = r.hits;
      } else if (typeof count === "object") count = tableValue(tableAttrs(count.table), count.label, id);
      if (h.reacting !== undefined && !(h.reacting >= 0 && h.reacting <= count)) throw new Error(`${id}: "${h.label}" reacting ${h.reacting} of ${count}`);
      let scaling = h.from ? { [h.stat ?? "atk"]: num(h.from, h.re) / 100 } : scalingOf(tableAttrs(h.table), h.label, id, h.pick, h.term);
      // ofRow: a hit dealing a share of another (Razor's Soul Companion, "% Normal Attack DMG"): that row's value.
      if (h.ofRow) {
        const share = tableValue(tableAttrs(h.ofRow.table), h.ofRow.label, id);
        scaling = Object.fromEntries(Object.entries(scaling).map(([k, v]) => [k, round(v * share)]));
      }
      if (h.ofText) {
        const share = num(h.ofText.from, h.ofText.re) / 100;
        scaling = Object.fromEntries(Object.entries(scaling).map(([k, v]) => [k, round(v * share)]));
      }
      hits.push({
        label: h.from ? `${h.from} bonus` : (h.as ?? h.label),
        type: h.type,
        scaling,
        count,
        ...(h.instances ? { instances: h.instances } : {}),
        ...(h.reacting !== undefined ? { reacting: h.reacting } : {}),
        ...(h.lunar ? { lunar: h.lunar } : {}),
        ...(h.additive ? { additive: true } : {}),
        ...(h.addOn ? { addOn: true } : {}),
        ...(h.collision ? { collision: true } : {}),
        ...(h.nightsoulBursts ? { nightsoulBursts: h.nightsoulBursts } : {}),
        ...(h.nightsoulMax ? { nightsoulMax: h.nightsoulMax } : {}),
        ...(h.element ? { element: h.element } : {}),
        ...(h.byTeammates ? { byTeammates: { elements: h.byTeammates.elements, ...(h.byTeammates.members ? { members: h.byTeammates.members.map(round) } : {}), ...(h.byTeammates.types ? { types: h.byTeammates.types.map(round) } : {}) } } : {}),
        ...(h.when ? { when: h.when } : {}),
        ...(h.perCrit ? { perCrit: true } : {}),
        ...(h.tag ? { tag: h.tag } : h.resolve ? { tag: h.resolve } : h.fightingSpirit ? { tag: h.fightingSpirit } : {}),
      });
      keys.push(h.from || h.addOn || h.reacting !== undefined ? null : `${h.table}: ${h.label}`);
    }
    return icdReacting(id, hits, keys);
  };
  const raw = (t, label, pick = 0) => {
    const s = scalingOf(tableAttrs(t), label, id, pick);
    return Object.values(s)[0];
  };
  const readBuff = (b) => {
    switch (b.kind) {
      case "atkFromHp":
        return { kind: b.kind, value: raw(b.table, b.label), capOfBase: num(COMBAT[b.table], b.cap) / 100 };
      case "addPerStack": {
        const stacks = typeof b.stacks === "number" ? b.stacks : typeof b.stacks === "string" ? tableValue(tableAttrs(b.table), b.stacks, id) : num(COMBAT[b.table], b.stacks);
        return { kind: b.kind, value: raw(b.table, b.label, b.pick), stacks, tag: b.hits, ...(b.stat ? { stat: b.stat } : {}), ...(b.fightingSpirit ? { fightingSpirit: true } : {}) };
      }
      case "dmgBonus": {
        // share: the part of those hits the buff covers (Ganyu's passive 2: the 4 Charged Attacks after her Burst).
        const value = round((b.value ?? (b.from ? num(b.from, b.re) / 100 : raw(b.table, b.label, b.pick))) * (b.times ?? 1) * (b.share ?? 1));
        const cap = typeof b.hitsCap === "number" ? b.hitsCap : b.hitsCap ? num(COMBAT[b.table], b.hitsCap) : undefined;
        return {
          kind: b.kind,
          value,
          types: b.types,
          ...(b.labels ? { labels: b.labels } : {}),
          ...(cap ? { hitsCap: cap } : {}),
          ...(b.note ? { note: b.note } : {}),
          ...(b.fightingSpirit ? { fightingSpirit: true } : {}),
          ...(b.when ? { when: b.when } : {}),
        };
      }
      case "dmgBonusPerAtk": {
        // DMG Bonus per that much ATK, capped (Varka's passive 1, #233): on hits of `elements` ("priority": the PHEC
        // element his right claymore takes), while the party has a PHEC member.
        const m = text(b.from).match(b.re);
        if (!m) throw new Error(`${id}: pattern ${b.re} not found in ${b.from}`);
        return { kind: b.kind, perAtk: Number(m[1].replace(/,/g, "")), value: Number(m[2]) / 100, max: num(b.from, b.max) / 100, elements: b.elements };
      }
      case "factorByComposition": {
        // A factor on some hits by the party's elements (Varka's passive 1, #233): `values[0]` with 2 Anemo members or 2
        // of one PHEC element, `values[1]` with both.
        return { kind: b.kind, values: [num(b.from, b.one) / 100, num(b.from, b.both) / 100], labels: b.labels };
      }
      case "statByMembers": {
        // A stat per teammate of `elements` (#482: Navia's ATK % per Pyro/Electro/Cryo/Hydro member, up to 2; Zibai's DEF %
        // per other Geo member and EM per Hydro member): `max`, a pattern for the most members counted.
        const v = num(b.from, b.re);
        const max = typeof b.max === "number" ? b.max : b.max ? num(b.from, b.max) : undefined; // a number: "up to 1" (Wanderer)
        return { kind: b.kind, stat: b.stat, value: round(b.stat === "em" ? v : v / 100), elements: b.elements, ...(max ? { max } : {}), ...(b.self ? { self: true } : {}) };
      }
      case "factorByMembers": {
        // A factor on some hits by the number of teammates of `elements` (#482: Skirk's Death's Crossing, 1-3 Hydro/Cryo
        // members: 110%/120%/170% of the original DMG).
        const m = text(b.from).match(b.re);
        if (!m) throw new Error(`${id}: pattern ${b.re} not found in ${b.from}`);
        return { kind: b.kind, values: m.slice(1).map((n) => Number(n) / 100), elements: b.elements, types: b.types };
      }
      case "dmgBonusByMembers": {
        // A DMG bonus that grows per teammate of `elements` (Lyney's passive 2, #230): base, +per each, capped; index =
        // number of such teammates (0-3). `unless`: reactions that take it away.
        const base = num(b.from, b.base) / 100, per = num(b.from, b.per) / 100, max = num(b.from, b.max) / 100;
        return { kind: b.kind, values: [0, 1, 2, 3].map((n) => round(Math.min(max, base + per * n))), elements: b.elements, ...(b.unless ? { unless: b.unless } : {}) };
      }
      case "dmgBonusByTypes": {
        const m = text(b.from).match(b.re);
        if (!m) throw new Error(`${id}: pattern ${b.re} not found in ${b.from}`);
        return { kind: b.kind, values: m.slice(1).map((v) => Number(v) / 100), elements: b.elements, labels: b.labels };
      }
      case "resShred":
        return { kind: b.kind, value: raw(b.table, b.label), elements: b.elements, labels: b.labels };
      case "critRate":
        return { kind: b.kind, value: round((num(b.from, b.re) / 100) * (b.share ?? 1) * (b.times ? num(b.from, b.times) : 1)), labels: b.labels };
      case "factor":
        return { kind: b.kind, value: b.from ? num(b.from, b.re) / 100 : raw(b.table, b.label), types: b.types, ...(b.when ? { when: b.when } : {}) };
      case "factorByReactions": {
        const m = text(b.from).match(b.re);
        if (!m) throw new Error(`${id}: pattern ${b.re} not found in ${b.from}`);
        return { kind: b.kind, values: m.slice(1).map((v) => Number(v) / 100), types: b.types, reactions: b.reactions };
      }
      case "dmgBonusFromHp": {
        const value = Math.min(num(b.from, b.max), num(b.from, b.per) * (b.hp * 100 - num(b.from, b.above))) / 100;
        return { kind: "dmgBonus", value: round(value), types: b.types, note: `${b.from} at ${b.hp * 100}% HP` };
      }
      case "atkFromDef":
        return { kind: b.kind, value: raw(b.table, b.label) };
      case "atkPct":
        return { kind: b.kind, value: (num(b.from, b.re) / 100) * (b.times ? num(b.from, b.times) : 1) };
      case "dmgBonusPerEnergy":
        return { kind: "dmgBonus", value: round(raw(b.table, b.label) * tableValue(tableAttrs("burst"), "Energy Cost", id)), types: b.types };
      case "dmgBonusFromEr":
        return { kind: b.kind, perPercent: num(b.from, b.re) / 100 };
      case "dmgBonusPerEm":
        return { kind: b.kind, perEm: num(b.from, b.re) / 100, max: num(b.from, b.max) / 100, types: b.types, labels: b.labels };
      case "flatAtk":
        return { kind: b.kind, value: round((num(b.from, b.re) / 100) * num(b.from, b.stacks)), cap: num(b.from, b.cap), types: b.types, reactions: b.reactions };
      case "masque":
        return { kind: b.kind, ratio: raw(b.table, b.label), start: num(b.start.from, b.start.re) / 100, use: num(b.use.from, b.use.re) / 100 };
      case "emFromAtk":
        return { kind: b.kind, value: num(b.from, b.re) / 100, max: num(b.from, b.max) };
      case "lunarBaseBonus":
        return { kind: b.kind, stat: b.stat, perPoint: round(num(b.from, b.re) / 100 / b.per), max: num(b.from, b.max) / 100 };
      case "lunarReactionBonus":
        // From a passive's text, or a talent table row (`perEm`: per that many points of the carry's EM, Mizuki #235).
        return {
          kind: b.kind,
          value: b.table ? raw(b.table, b.label) : num(b.from, b.re) / 100,
          reaction: b.reaction,
          ...(b.perEm ? { perEm: b.perEm } : {}),
          ...(b.when ? { when: b.when } : {}),
        };
      case "baseDmgMultiplier":
        // A fixed value, or a talent table's multiplier row as the extra over 1 (Wriothesley's Enhanced Repelling Fist, #403).
        return { kind: b.kind, value: round(b.table ? raw(b.table, b.label) - 1 : b.value), labels: b.labels, ...(b.when ? { when: b.when } : {}) };
      case "emBonus":
        return { kind: b.kind, value: b.from ? num(b.from, b.re) : raw(b.table, b.label), ...(b.when ? { when: b.when } : {}) };
      default:
        throw new Error(`${id}: unknown carry buff ${b.kind}`);
    }
  };
  const hits = readHits(spec.hits);
  const buffs = spec.buffs.map(readBuff);
  if (spec.combos && !spec.combo) throw new Error(`${id}: a carry with combos needs its default combo's notation (combo)`);
  const combos = (spec.combos ?? []).map((k) => {
    if (!k.combo || !k.when?.length) throw new Error(`${id}: each combo needs combo and when`);
    return { combo: k.combo, when: k.when, hits: readHits(k.hits), ...(k.buffs ? { buffs: k.buffs.map(readBuff) } : {}), ...(k.goblet ? { goblet: k.goblet } : {}) };
  });
  const rotation = OVERRIDES.rotations?.[id] ?? {};
  for (const t of rotation.teams ?? [])
    if (!t.when?.length || !(t.seconds > 0) || !t.source) throw new Error(`${id}: each rotations team needs when, seconds, source`);
  if (Object.keys(rotation).length && !rotation.source) throw new Error(`${id}: rotations needs a source`);
  return {
    rotationSeconds: rotation.seconds ?? tableValue(tableAttrs("burst"), "CD", id),
    ...(rotation.teams?.length ? { rotationTeams: rotation.teams.map((t) => ({ when: t.when, seconds: t.seconds })) } : {}),
    ...(spec.combo ? { combo: spec.combo } : {}),
    ...(spec.radianceInDamage ? { radianceInDamage: true } : {}),
    hits,
    buffs,
    ...(combos.length ? { combos } : {}),
    ...(missing.length ? { missing } : {}),
    ...(spec.goblet ? { goblet: spec.goblet } : {}),
  };
}

const tags = require("../data/tags.json");
// Buffers, and anyone else with a SPEC entry: a kit bonus to the team's reaction damage (Nilou, Kaveh: #256).
const buffers = tags.filter((c) => (c.roles.includes("buffer") && (c.buffs ?? []).length > 0) || SPEC[c.id]);
const characters = {};
for (const c of buffers) {
  const db = genshindb.characters(c.id);
  const stats = db?.stats(90);
  const base = stats ? { hp: Math.round(stats.hp), atk: Math.round(stats.attack), def: Math.round(stats.defense) } : null;
  if (NO_VALUE[c.id]) {
    characters[c.id] = { base, buffs: [], missing: NO_VALUE[c.id] };
    continue;
  }
  if (IN_LUNAR_BASE.includes(c.id)) {
    // Their buff is in lunarBase; a constellation's other buffs still read (Zibai's C2, #450).
    characters[c.id] = { base, buffs: SPEC[c.id] ? readBuffs(c.id, SPEC[c.id]) : [], inLunarBase: true };
    continue;
  }
  if (!SPEC[c.id]) throw new Error(`${c.id} is a buffer in tags.json but has no SPEC entry`);
  characters[c.id] = { base, ...(SPEC[c.id].buildFor ? { buildFor: SPEC[c.id].buildFor } : {}), buffs: readBuffs(c.id, SPEC[c.id]), ...infusionOf(c.id, SPEC[c.id]) };
}

// Every Moonsign character with an Ascendant Gleam upgrade needs a GLEAM entry, so a new one can't be missed.
const ascendantGleam = {};
for (const c of tags.filter((c) => (c.families ?? []).includes("moonsign"))) {
  const t = talentsOf(c.id);
  const has = t && ["combat1", "combat2", "combat3", "passive1", "passive2", "passive3"].some((k) => t[k]?.description.includes("Ascendant Gleam"));
  if (has && !GLEAM[c.id]) throw new Error(`${c.id} has an Ascendant Gleam upgrade but no GLEAM entry`);
  if (GLEAM[c.id]) ascendantGleam[c.id] = readGleam(c.id, GLEAM[c.id]);
}

// Every Hexerei character with Secret Rite text needs a SECRET_RITE entry, the same way.
const secretRite = {};
for (const c of tags.filter((c) => (c.families ?? []).includes("hexerei"))) {
  const t = talentsOf(c.id);
  const has = t && Object.values(t).some((x) => SECRET_RITE_HEADING.test(x?.description ?? ""));
  if (has && !SECRET_RITE[c.id]) throw new Error(`${c.id} has Hexerei: Secret Rite text but no SECRET_RITE entry`);
  if (SECRET_RITE[c.id]) secretRite[c.id] = readSecretRite(c.id, SECRET_RITE[c.id]);
}

// Every character whose kit reacts to a party member's Nightsoul Burst needs a NIGHTSOUL_BURST entry.
const nightsoulBurst = {};
for (const c of tags) {
  const t = talentsOf(c.id);
  const has = t && ["passive1", "passive2", "passive3"].some((k) => /triggers? (a )?Nightsoul Bursts?/.test(t[k]?.description ?? ""));
  if (has && !NIGHTSOUL_BURST[c.id]) throw new Error(`${c.id} reacts to Nightsoul Bursts but has no NIGHTSOUL_BURST entry`);
  if (NIGHTSOUL_BURST[c.id]) nightsoulBurst[c.id] = readNightsoulBurst(c.id, NIGHTSOUL_BURST[c.id]);
}
const nightsoulRule = OVERRIDES.rules.nightsoulBurst;

// Mavuika's Fighting Spirit (#116): the Nightsoul points each Nightsoul member gives her per rotation.
const fightingSpirit = readFightingSpirit(tags.filter((c) => (c.families ?? []).includes("nightsoul")).map((c) => c.id));

// Carries (#101): the 16 compare carries first; other main DPS are listed until they get an entry.
// Carries with one combo for every team (#119): why, in kit.json `oneCombo`. Each carry has team combos or an entry here.
const NO_TEAM_COMBO = "one combo: no team-specific combo sourced yet";
const ONE_COMBO = {
  Alhaitham: "KQM changes his Normal Attack strings with Xingqiu, Yelan or C6 Fischl but gives no hit counts for them (#119)",
  Aloy: NO_TEAM_COMBO,
  "Arataki Itto": NO_TEAM_COMBO,
  Chasca: NO_TEAM_COMBO,
  Clorinde: "KQM gives no team-specific hit counts (#119)",
  Diluc: NO_TEAM_COMBO,
  Flins: NO_TEAM_COMBO,
  "Kamisato Ayato": NO_TEAM_COMBO,
  Kaveh: NO_TEAM_COMBO,
  Klee: NO_TEAM_COMBO,
  Lyney: NO_TEAM_COMBO,
  Mualani: NO_TEAM_COMBO,
  Mitya: "genshin-build.com's split combos (Mitya swaps out between Charged Attacks) give no beacon counts (#458)",
  Nefer: NO_TEAM_COMBO,
  Neuvillette: NO_TEAM_COMBO,
  Ningguang: NO_TEAM_COMBO,
  Noelle: NO_TEAM_COMBO,
  Razor: NO_TEAM_COMBO,
  Sethos: NO_TEAM_COMBO,
  "Shikanoin Heizou": NO_TEAM_COMBO,
  Skirk: NO_TEAM_COMBO,
  Tartaglia: NO_TEAM_COMBO,
  Tighnari: NO_TEAM_COMBO,
  "Traveler (Hydro)": NO_TEAM_COMBO,
  Varesa: NO_TEAM_COMBO,
  Varka: NO_TEAM_COMBO,
  Wanderer: NO_TEAM_COMBO,
  Yoimiya: "KQM gives no team-specific hit counts (#119)",
  Zibai: NO_TEAM_COMBO,
};
const carries = {};
// `baseHp`, `baseDef`: level 90 character base HP and DEF (genshin-db), for HP % buffs on the carry (#186: Soothing
// Water) and set DEF % (#346: Husk); `baseAtk` and `ascension` (character only, as subDps base): the benchmark carry's
// build without one (#412).
for (const [id, spec] of Object.entries(CARRIES)) {
  const b = baseStatsOf(id);
  const one = ONE_COMBO[id];
  if (!spec.combos?.length && !one) throw new Error(`${id}: a carry without team combos needs a ONE_COMBO entry (#119)`);
  if (spec.combos?.length && one) throw new Error(`${id}: has team combos, so no ONE_COMBO entry`);
  carries[id] = { ...readCarry(id, spec), ...(one ? { oneCombo: one } : {}), ...(b ? { baseHp: b.hp, baseDef: b.def, baseAtk: b.atk, ascension: b.ascension } : {}) };
}
for (const id of Object.keys(ONE_COMBO)) if (!CARRIES[id]) throw new Error(`ONE_COMBO: ${id} isn't a carry`);
for (const [id, table] of Object.entries(OVERRIDES.carryIcd ?? {}))
  for (const key of Object.keys(id === "_howTo" ? {} : table))
    if (!icdUsed.has(`${id}|${key}`)) throw new Error(`${id}: carryIcd "${key}" matches no carry hit`);
for (const id of Object.keys(OVERRIDES.rotations ?? {}))
  if (!id.startsWith("_") && !CARRIES[id]) throw new Error(`kit-overrides.json rotations: ${id} has no carry damage model`);
const carriesTodo = tags.filter((c) => c.roles.includes("main-dps") && !CARRIES[c.id]).map((c) => c.id);

// Every off-field sub-DPS needs a SUBDPS entry, so none is silently left without damage. Entries for supports whose
// in-game roles aren't DPS (#105: Citlali, Lauma) stay: their hits still deal damage.
for (const c of tags.filter((c) => c.roles.includes("sub-dps") && c.fieldTime === "off")) {
  if (!SUBDPS[c.id]) throw new Error(`${c.id} is an off-field sub-DPS in tags.json but has no SUBDPS entry`);
}
// Moonsign Benediction's Lunar Reaction Base DMG Bonus (#88): each converter raises the Base DMG of the party's Lunar
// reactions by their own stat, "per `per` points of `stat`", capped. Genshin Impact Wiki, Damage § Reaction Base DMG
// Bonus (fetched 2026-10-18) lists exactly these seven; its formula has one "(1 + % Reaction Base DMG Bonus)" term, so
// several converters' bonuses add. kit.json `lunarBase`; a converter's own direct Lunar hits read theirs too
// (subDps lunarBaseBonus, PR #155; carries: their CARRIES lunarBaseBonus buff).
const benediction = (id, stat, reaction) => ({
  from: "passive3",
  re: new RegExp(`every ${{ atk: "100 ATK", def: "100 DEF", em: "point of Elemental Mastery" }[stat]} that ${id} has increasing ${reaction}'s Base DMG by ([\\d.]+)%`),
  per: stat === "em" ? 1 : 100,
  stat,
  max: /maximum of (\d+)%/,
  reactions: [reaction.toLowerCase()],
});
const LUNAR_CONVERTERS = {
  Flins: benediction("Flins", "atk", "Lunar-Charged"),
  Ineffa: benediction("Ineffa", "atk", "Lunar-Charged"),
  Lauma: benediction("Lauma", "em", "Lunar-Bloom"),
  Nefer: benediction("Nefer", "em", "Lunar-Bloom"),
  Linnea: benediction("Linnea", "def", "Lunar-Crystallize"),
  Zibai: benediction("Zibai", "def", "Lunar-Crystallize"),
  // "Lunar Reaction DMG inflicted by party members gain a Base DMG increase", her own hits included.
  Columbina: {
    from: "passive3",
    re: /For every 1,000 points of Max HP, the Base DMG of Lunar reactions is increased by ([\d.]+)%/,
    per: 1000,
    stat: "hp",
    max: /maximum of (\d+)%/,
    reactions: ["lunar-charged", "lunar-bloom", "lunar-crystallize"],
  },
  // Stellar Jubilee (#235): the same Base DMG bonus to the party's Stellar reactions (wiki Damage § Reaction Base DMG
  // Bonus § Stellar Glimmer lists these four).
  Odette: { from: "passive3", re: /increased by ([\d.]+)% for every 100 points of Odette's ATK/, per: 100, stat: "atk", max: /maximum increase of (\d+)%/, reactions: ["stellar-conduct", "stellar-swirl"] },
  Sandrone: { from: "passive3", re: /increased by ([\d.]+)% for every 100 points of Sandrone's ATK/, per: 100, stat: "atk", max: /maximum increase of (\d+)%/, reactions: ["stellar-conduct", "stellar-swirl"] },
  "Traveler (Cryo)": { from: "passive3", re: /increased by ([\d.]+)% for every 100 points of the Traveler's ATK/, per: 100, stat: "atk", max: /maximum (\d+)% increase/, reactions: ["stellar-conduct", "stellar-swirl"] },
  Vesna: { from: "passive3", re: /Every 100 ATK she has increases the Base Stellar Swirl DMG by ([\d.]+)%/, per: 100, stat: "atk", max: /maximum DMG increase that can be gained this way is (\d+)%/, reactions: ["stellar-swirl"] },
  Mitya: { from: "passive3", re: /Every point of Elemental Mastery he has increases Base Stellar-Conduct DMG by ([\d.]+)%/, per: 1, stat: "em", max: /maximum Base DMG increase that can be gained this way is (\d+)%/, reactions: ["stellar-conduct"] },
};
const lunarBase = {};
for (const [id, b] of Object.entries(LUNAR_CONVERTERS)) {
  const text = genshindb.talents(id)[b.from].description.replace(/\s+/g, " ");
  const read = (re) => {
    const m = text.match(re);
    if (!m) throw new Error(`${id}: pattern ${re} not found in ${b.from}`);
    return Number(m[1]);
  };
  lunarBase[id] = { stat: b.stat, perPoint: round(read(b.re) / 100 / b.per), max: read(b.max) / 100, reactions: b.reactions };
}
for (const id of IN_LUNAR_BASE) if (!lunarBase[id]) throw new Error(`${id}: IN_LUNAR_BASE needs a lunarBase entry`);
// Set bonuses to the wearer's own damage, as carry buffs (#206), read from genshin-db's set text (4pc unless `pieces`
// is 2). Freeze scores only through these (Jessie, 2026-10-18, #205). Kinds: critRate, dmgBonus (`types`: hit types,
// default every hit; `element`: hits of that element only), atkPct (of base ATK), reactionBonus (`reactions`: the
// Reaction Bonus term of Vaporize/Melt, Aggravate and direct Lunar hits), dmgBonusFromEr (per 100% ER, capped at `max`),
// defPct (of base DEF, #346), atkPctPerSame / emPerOther (per other member of the wearer's / another element, up to `max` members). `stacks`: a
// "Max N stacks" read at full stacks, or a number. `when` (damage.ts setFits): aura (an element the team applies),
// reaction (one the team triggers), wearerReacts (the wearer triggers one of the team's reactions), hpChanges (the
// wearer's HP goes up or down: a healer, or HP drain: holderStates), hpDrops (HP drain only), bondOfLife (their own kit
// gives them a Bond of Life: holderStates), nightsoul (their kit has Nightsoul's Blessing: tags.json families),
// noEnergy (no Energy Burst), weapons (the wearer's weapon type), moonsign (nascent: one Moonsign member, ascendant: two
// or more; with a Lunar reaction active), offField (the wearer isn't the on-field carry: a sub-DPS's own hits, #306).
// Party-wide effects (`party: true`, #306; kit.ts partySetBuffs, on every member's hits): em (flat EM to all party
// members) and gleamingMoon (a Lunar Reaction Bonus per different Gleaming Moon `effect` the party has, "Effects from
// Gleaming Moon cannot stack": one wearer of a set is enough). Their `when`: moonsign (the party's Moonsign level only),
// onField (the wearer is the on-field carry), lunar (the team triggers a Lunar reaction).
// 2pc bonuses (`pieces: 2`) are only those the character screen doesn't show (DMG bonus by hit type, conditional DMG):
// an imported build's final stats have the rest (ATK%, elemental DMG, EM, ER), and a benchmark build's generic
// "elemental goblet + set" DMG bonus (benchmark.ts carryDmgBonus) stands in for its 2pc, so only imports get these.
// Effects marked `estimate` are taken as up throughout the rotation where the text needs a trigger the model doesn't
// track (a Skill cast before the hits): the source line says so.
const GLEAMING_MOON = /All party members' Lunar Reaction DMG is increased by (\d+)% for each different Gleaming Moon effect/;
const LUNAR = ["lunar-charged", "lunar-bloom", "lunar-crystallize"];
const OWN_HITS = "by the wearer's own Elemental DMG";
const SETS = {
  // #383: the 5-star sets that had no entry. Bloodstained Chivalry's 4pc needs a defeated opponent and Maiden Beloved's
  // only raises healing received, so neither adds single-target damage: accounted for with no effects. Echoes of an
  // Offering's Valley Rite (a chance-based flat Normal Attack DMG of 70% ATK) needs a kind of its own: left out.
  "A Day Carved From Rising Winds": [
    // "After a Normal Attack, Charged Attack, Elemental Skill, or Elemental Burst hits an opponent ... for 6s", "even when
    // the character is off-field": kept up (estimate); the CRIT Rate after Witch's Homework (a Hexerei member).
    { kind: "atkPct", re: /ATK is increased by (\d+)%/, estimate: "by the wearer's hits" },
    { kind: "critRate", re: /increases the CRIT Rate of the equipping character by (\d+)%/, when: { hexerei: true }, estimate: "by the wearer's hits" },
  ],
  "Bloodstained Chivalry": [],
  "Desert Pavilion Chronicle": [
    // "When Charged Attacks hit opponents ... for 15s": the wearer's Charged Attacks keep it up (estimate).
    { kind: "dmgBonus", re: /Normal, Charged, and Plunging Attack DMG will increase by (\d+)%/, types: ["normal", "charged", "plunge"], estimate: "by the wearer's Charged Attacks" },
  ],
  "Disenchantment in Deep Shadow": [
    { kind: "reactionBonus", reactions: ["superconduct"], re: /Increases Superconduct Reaction DMG by (\d+)%/ },
    { kind: "reactionBonus", reactions: ["stellar-conduct"], re: /Stellar-Conduct Reaction DMG by (\d+)%/ },
    // "When the wielder attacks opponents affected by Superconduct or Stellar-Conduct": while the team triggers either.
    { kind: "critRate", re: /this attack's CRIT Rate is increased by (\d+)%/, when: { reaction: ["superconduct", "stellar-conduct"] } },
  ],
  "Flower of Paradise Lost": [
    // "after the equipping character triggers Bloom, Hyperbloom, Lunar-Bloom, or Burgeon, they will gain another 25%
    // bonus ... Max 4 stacks": at 4 stacks, +100% of the base (estimate: a wearer who triggers these keeps them).
    { kind: "reactionBonus", reactions: ["bloom", "hyperbloom", "burgeon"], re: /Bloom, Hyperbloom, and Burgeon reaction DMG are increased by (\d+)%/, scale: 2, estimate: "at 4 stacks" },
    { kind: "reactionBonus", reactions: ["lunar-bloom"], re: /Lunar-Bloom reaction DMG is increased by (\d+)%/, scale: 2, estimate: "at 4 stacks" },
  ],
  Lavawalker: [{ kind: "dmgBonus", re: /Increases DMG against opponents affected by Pyro by (\d+)%/, when: { aura: "Pyro" }, estimate: "while a teammate keeps Pyro on" }],
  "Maiden Beloved": [],
  "Nighttime Whispers in the Echoing Woods": [
    // "After using an Elemental Skill, gain a 20% Geo DMG Bonus for 10s" (kept up: estimate); "increased by 150%" under a
    // Crystallize shield or near Moondrifts: the team triggers Crystallize or Lunar-Crystallize (150% of the 20%).
    { kind: "dmgBonus", element: "Geo", re: /gain a (\d+)% Geo DMG Bonus/, estimate: "by the wearer's Skill" },
    { kind: "dmgBonus", element: "Geo", re: /the above effect is increased by (\d+)%/, scale: 0.2, when: { reaction: ["crystallize", "lunar-crystallize"] }, estimate: "by the wearer's Skill" },
  ],
  "Nymph's Dream": [
    // "1, 2, or 3 or more Mirrored Nymph stacks": 3, one per attack type that hits (estimate: Normal Attack, Skill, Burst).
    { kind: "atkPct", re: /ATK will be increased by \d+%\/\d+%\/(\d+)%/, estimate: "at 3 stacks" },
    { kind: "dmgBonus", element: "Hydro", re: /Hydro DMG Bonus will be increased by \d+%\/\d+%\/(\d+)%/, estimate: "at 3 stacks" },
  ],
  "Pale Flame": [
    // "When an Elemental Skill hits an opponent, ATK is increased by 9% for 7s ... up to 2 times ... Once 2 stacks are
    // reached, the 2-set effect is increased by 100%" (kept up: estimate).
    { kind: "atkPct", re: /ATK is increased by (\d+)% for 7s/, stacks: 2, estimate: "by the wearer's Skill" },
    { kind: "dmgBonus", element: "Physical", re: /the 2-set effect is increased by (\d+)%/, of2pc: /Physical DMG is increased by (\d+)%/, estimate: "by the wearer's Skill" },
  ],
  "Retracing Bolide": [{ kind: "dmgBonus", re: /gain an additional (\d+)% Normal and Charged Attack DMG/, types: ["normal", "charged"], when: { shielded: true } }],
  "Scarlet Proof": [
    // "for 10s after they trigger a Stellar Swirl reaction".
    { kind: "critRate", re: /Increases the equipping character's CRIT Rate by (\d+)%/, when: { reaction: "stellar-swirl", wearerReacts: true } },
    { kind: "reactionBonus", reactions: ["stellar-swirl"], re: /their Stellar Swirl reaction DMG dealt by (\d+)%/, when: { reaction: "stellar-swirl", wearerReacts: true } },
  ],
  Thundersoother: [{ kind: "dmgBonus", re: /Increases DMG against opponents affected by Electro by (\d+)%/, when: { aura: "Electro" }, estimate: "while a teammate keeps Electro on" }],
  "Vourukasha's Glow": [
    // "Elemental Skill and Elemental Burst DMG will be increased by 10%. After the equipping character takes DMG, the
    // aforementioned DMG Bonus is increased by 80% for 5s ... 5 stacks": one stack (estimate: hit about once per 5s).
    { kind: "dmgBonus", re: /Elemental Skill and Elemental Burst DMG will be increased by (\d+)%/, types: ["skill", "burst"] },
    { kind: "dmgBonus", re: /the aforementioned DMG Bonus is increased by (\d+)%/, types: ["skill", "burst"], scale: 0.1, estimate: "at 1 stack" },
  ],
  "Blizzard Strayer": [
    { kind: "critRate", re: /affected by Cryo, their CRIT Rate is increased by (\d+)%/, when: { aura: "Cryo" } },
    { kind: "critRate", re: /If the opponent is Frozen, CRIT Rate is increased by an additional (\d+)%/, when: { reaction: "freeze" } },
  ],
  "Crimson Witch of Flames": [
    // "Using Elemental Skill increases the 2-Piece Set Bonus by 50% of its starting value ... Max 3 stacks": 7.5% Pyro
    // DMG a stack, at 1 stack (KQM's Hu Tao guide: "only being able to maintain one stack"; Yoimiya's: "1 stack of its
    // 4-piece effect in a typical rotation"; estimate for others; holderStates.setStacks has sourced counts).
    { kind: "dmgBonus", element: "Pyro", re: /increases the 2-Piece Set Bonus by (\d+)% of its starting value/, of2pc: /Pyro DMG Bonus \+(\d+)%/, stacks: 1, maxStacks: /Max (\d+) stacks/ },
    { kind: "reactionBonus", reactions: ["vaporize", "melt"], re: /Increases Vaporize and Melt DMG by (\d+)%/ },
  ],
  "Emblem of Severed Fate": [
    { kind: "dmgBonusFromEr", types: ["burst"], re: /Increases Elemental Burst DMG by (\d+)% of Energy Recharge/, cap: /A maximum of (\d+)% bonus DMG/ },
  ],
  "Gilded Dreams": [
    // "Within 8s of triggering an Elemental Reaction": the wearer triggers one of the team's reactions (kept up: estimate).
    { kind: "atkPctPerSame", re: /ATK is increased by (\d+)% for each party member whose Elemental Type is the same/, cap: /count up to (\d+) characters/, when: { wearerReacts: true } },
    { kind: "emPerOther", re: /Elemental Mastery is increased by (\d+) for every party member with a different Elemental Type/, cap: /count up to (\d+) characters/, flat: true, when: { wearerReacts: true } },
  ],
  "Fragment of Harmonic Whimsy": [
    // KQM: Arlecchino "can easily maintain full stacks"; Clorinde "easily stacks the 4pc effect".
    { kind: "dmgBonus", re: /this character deals (\d+)% increased DMG for 6s/, stacks: /Max (\d+) stacks/, when: { bondOfLife: true } },
  ],
  "Thundering Fury": [
    // Its Skill CD cut is left out.
    { kind: "reactionBonus", reactions: ["aggravate"], re: /the DMG Bonus conferred by Aggravate by (\d+)%/ },
    { kind: "reactionBonus", reactions: ["lunar-charged"], re: /the DMG caused by Lunar-Charged and Stellar-Conduct by (\d+)%/ },
  ],
  "Night of the Sky's Unveiling": [
    // Gleaming Moon: Intent's CRIT Rate "when nearby party members trigger Lunar Reactions": 15% at Nascent Gleam, 30%
    // at Ascendant Gleam. "If the equipping character is on the field": the carry's; the party's +10% Lunar Reaction DMG
    // too (#306: was effects.json flat points).
    { kind: "critRate", re: /Increases CRIT Rate by (\d+)%\/\d+% when the party's Moonsign is Nascent Gleam/, when: { moonsign: "nascent" } },
    { kind: "critRate", re: /Increases CRIT Rate by \d+%\/(\d+)% when the party's Moonsign is Nascent Gleam\/Ascendant Gleam/, when: { moonsign: "ascendant" } },
    { kind: "gleamingMoon", party: true, effect: /gain the Gleaming Moon: (\w+) effect/, re: GLEAMING_MOON, when: { onField: true, lunar: true } },
  ],
  "Silken Moon's Serenade": [
    // Gleaming Moon: Devotion (#306), "When dealing Elemental DMG ... The equipping character can trigger this effect
    // while off-field": taken as kept up by the wearer's own hits (its 8s; estimate: KQM's Illuga quick guide lists
    // "Limited uptime on 4pc Silken Moon's Serenade set effect prior to C2", left out). Its EM is "all party members'",
    // on no one's character screen. Genshin Impact Wiki, Silken Moon's Serenade (fetched 2026-10-21), Gameplay Notes:
    // with Night of the Sky's Unveiling "a total 20% increase for Lunar Reaction DMG. Having more characters using these
    // two artifact won't increase the Lunar Reaction DMG further."
    { kind: "em", party: true, flat: true, re: /Increases all party members' Elemental Mastery by (\d+)\/\d+ when the party's Moonsign is Nascent Gleam/, when: { moonsign: "nascent" }, estimate: OWN_HITS },
    { kind: "em", party: true, flat: true, re: /Increases all party members' Elemental Mastery by \d+\/(\d+) when the party's Moonsign is Nascent Gleam\/Ascendant Gleam/, when: { moonsign: "ascendant" }, estimate: OWN_HITS },
    { kind: "gleamingMoon", party: true, effect: /gain the Gleaming Moon: (\w+) effect/, re: GLEAMING_MOON, estimate: OWN_HITS },
  ],
  "Aubade of Morningstar and Moon": [
    // The wearer's own Lunar Reaction DMG, direct and reaction (Genshin Impact Wiki, Aubade of Morningstar and Moon,
    // fetched 2026-10-21, Gameplay Notes: "boosts not only reaction based Lunar Reactions ... but also direct Lunar damage
    // ... This bonus only applies to the equipping character"), as Reaction Bonus like the wiki's other "Lunar Reaction
    // DMG" sets (Damage § Reaction DMG Bonus lists Night and Silken). Off-field: a sub-DPS. "This effect will disappear
    // after the equipping character is active for 3s": their Skill and Burst casts are taken as shorter (estimate; KQM
    // Linnea quick guide, accessed 2026-10-21: "she can effortlessly maintain the full 60% Lunar Reaction DMG Bonus while
    // remaining off-field"; KQM Columbina: "In Ascendant Gleam teams, 4pc Aubade is Columbina's best set for personal
    // damage from off-field thanks to the large 60% Lunar Reaction DMG buff").
    { kind: "reactionBonus", reactions: LUNAR, re: /When the equipping character is off-field, Lunar Reaction DMG is increased by (\d+)%/, when: { offField: true }, estimate: "off-field" },
    { kind: "reactionBonus", reactions: LUNAR, re: /at least Ascendant Gleam, Lunar Reaction DMG will be further increased by (\d+)%/, when: { offField: true, moonsign: "ascendant" }, estimate: "off-field" },
  ],
  "Marechaussee Hunter": [
    { kind: "dmgBonus", pieces: 2, types: ["normal", "charged"], re: /Normal and Charged Attack DMG \+(\d+)%/ },
    { kind: "critRate", re: /CRIT Rate will be increased by (\d+)% for 5s/, stacks: /Max (\d+) stacks/, when: { hpChanges: true } },
  ],
  "Finale of the Deep Galleries": [
    // The Burst half stops for 6s after each Normal Attack hit: left out (estimate; Skirk's combo has no Burst hit).
    { kind: "dmgBonus", types: ["normal"], re: /has 0 Elemental Energy, Normal Attack DMG is increased by (\d+)%/, when: { noEnergy: true } },
  ],
  "Long Night's Oath": [
    { kind: "dmgBonus", pieces: 2, types: ["plunge"], re: /Plunging Attack DMG increased by (\d+)%/ },
    // KQM's Varesa guide: she "is able to easily stack its 4pc effect".
    { kind: "dmgBonus", types: ["plunge"], re: /Plunging Attacks deal (\d+)% increased DMG for 6s/, stacks: /Max (\d+) stacks/ },
  ],
  "Vermillion Hereafter": [
    { kind: "atkPct", re: /increasing their ATK by (\d+)% for 16s/, estimate: "after their Burst" },
    { kind: "atkPct", re: /their ATK will further increase by (\d+)%/, stacks: /a maximum of (\d+) times/, when: { hpDrops: true } },
  ],
  "Obsidian Codex": [
    { kind: "dmgBonus", pieces: 2, re: /is on the field, their DMG dealt is increased by (\d+)%/, when: { nightsoul: true } },
    { kind: "critRate", re: /consumes 1 Nightsoul point while on the field, CRIT Rate increases by (\d+)%/, when: { nightsoul: true } },
  ],
  "Shimenawa's Reminiscence": [
    // Its 15 Energy cost is left out (estimate).
    { kind: "dmgBonus", types: ["normal", "charged", "plunge"], re: /Normal\/Charged\/Plunging Attack DMG is increased by (\d+)% for 10s/, estimate: "after their Skill" },
  ],
  "Husk of Opulent Dreams": [
    // Off-field "1 stack every 3s", on-field per Geo hit: taken at full stacks. DEF% of base DEF (#346): the wearer's
    // DEF-scaled hits and DEF-based buffs.
    { kind: "defPct", re: /each providing (\d+)% DEF and a \d+% Geo DMG Bonus/, stacks: /Curiosity can stack up to (\d+) times/ },
    { kind: "dmgBonus", element: "Geo", re: /each providing \d+% DEF and a (\d+)% Geo DMG Bonus/, stacks: /Curiosity can stack up to (\d+) times/ },
  ],
  "Golden Troupe": [
    { kind: "dmgBonus", pieces: 2, types: ["skill"], re: /^Increases Elemental Skill DMG by (\d+)%/ },
    { kind: "dmgBonus", types: ["skill"], re: /^Increases Elemental Skill DMG by (\d+)%/ },
    // Off-field: a sub-DPS's own Skill hits (#347: Furina's Salon Members), not the on-field carry's.
    { kind: "dmgBonus", types: ["skill"], re: /when not on the field, Elemental Skill DMG will be further increased by (\d+)%/, when: { offField: true } },
  ],
  "Gladiator's Finale": [
    { kind: "dmgBonus", types: ["normal"], re: /uses a Sword, Claymore or Polearm, increases their Normal Attack DMG by (\d+)%/, when: { weapons: ["Sword", "Claymore", "Polearm"] } },
  ],
  "Wanderer's Troupe": [
    { kind: "dmgBonus", types: ["charged"], re: /Increases Charged Attack DMG by (\d+)% if the character uses a Catalyst or a Bow/, when: { weapons: ["Catalyst", "Bow"] } },
  ],
  "Heart of Depth": [
    { kind: "dmgBonus", types: ["normal", "charged"], re: /After using Elemental Skill, increases Normal Attack and Charged Attack DMG by (\d+)%/, estimate: "after their Skill" },
  ],
  "Unfinished Reverie": [
    { kind: "dmgBonus", re: /it will increase by 10% instead until it reaches (\d+)%/, when: { reaction: "burning" } },
  ],
  // Support sets' party effects as stats in damage (#206, kit.ts partyGearStats), `scope`: party (every member, the
  // wearer too), active (the on-field carry). Triggers the model doesn't track (the wearer's Burst or Skill hitting) are
  // taken as kept up: estimate.
  "Noblesse Oblige": [{ kind: "atkPct", party: true, scope: "party", re: /increases all party members' ATK by (\d+)%/, estimate: "after the wearer's Burst" }],
  "Tenacity of the Millelith": [{ kind: "atkPct", party: true, scope: "party", re: /the ATK of all nearby party members is increased by (\d+)%/, estimate: "while the wearer's Skill hits" }],
  // "Decreases opponent's Elemental RES to the element infused in the Swirl": hits of the elements the wearer swirls.
  "Viridescent Venerer": [
    // The wearer's own Swirls (#344): score.ts transformativeLines; Stellar Swirl with the Lunar reactions.
    { kind: "reactionBonus", reactions: ["swirl"], re: /Increases Swirl reaction DMG dealt by (\d+)%/ },
    { kind: "reactionBonus", reactions: ["stellar-swirl"], re: /and Stellar Swirl reaction DMG dealt by (\d+)%/ },
    { kind: "resShred", party: true, scope: "party", re: /Elemental RES to the element infused in the Swirl by (\d+)%/, when: { swirled: true } },
    { kind: "resShred", party: true, scope: "party", element: "Cryo", re: /will also decrease their Cryo RES by (\d+)%/, when: { reaction: "stellar-swirl" } },
  ],
  // #345. Instructor: party EM once the wearer reacts (kit.ts partySetBuffs, wearerReacts; kept up: estimate).
  Instructor: [
    { kind: "em", party: true, flat: true, re: /increases all party members' Elemental Mastery by (\d+) for 8s/, when: { wearerReacts: true }, estimate: "while the wearer reacts" },
  ],
  // Celestial Gift (kit.ts partyGearStats): with the wearer's Witch's Homework done (hexerei: their Hexerei family),
  // 20% DMG to the wearer's element; with Secret Rite (two Hexerei members) "Mortal Hymn", 40% to the wearer's and the
  // on-field character's elements instead. The same name doesn't stack: one per party (the first that fits).
  "Celestial Gift": [
    { kind: "dmgBonus", party: true, scope: "party", re: /gain a (\d+)% Elemental DMG Bonus corresponding to both the equipping character and the current active/, when: { hexerei: true, secretRite: true, wearerOrActiveElement: true }, estimate: "after the wearer's Skill" },
    { kind: "dmgBonus", party: true, scope: "party", re: /All nearby party members gain a (\d+)% Elemental DMG Bonus corresponding to the equipping character's Elemental Type/, when: { hexerei: true, wearerElement: true }, estimate: "after the wearer's Skill" },
  ],
  // Heart of the Furnace: the party's Stellar Glimmer reaction DMG (kit.ts partySetBuffs `stellar`), and the wearer's
  // ATK while the team triggers a Stellar Glimmer reaction.
  "Heart of the Furnace": [
    { kind: "reactionBonus", party: true, reactions: ["stellar-swirl", "stellar-conduct"], re: /Also increases Stellar Glimmer reaction DMG dealt by all nearby party members by (\d+)%/ },
    { kind: "atkPct", re: /Increases the equipping character's ATK by (\d+)% for 12s when they trigger a Stellar Glimmer reaction/, when: { stellar: true } },
  ],
  // Healing turned into damage (#345, score.ts healSetLines; heal rates estimated, #351). Ocean-Hued Clam: a foam of
  // `value` x the healing it gathers, up to `max`; Song of Days Past: the active member's next hits gain `value` (its
  // 8% x 5 hits) x the healing recorded, up to `max`.
  "Ocean-Hued Clam": [{ kind: "healFoam", re: /based on (\d+)% of the accumulated healing/, cap: /accumulate up to ([\d,]+) HP/ }],
  "Song of Days Past": [{ kind: "healAdditive", re: /increased by (\d+)% of the total healing amount/, stacks: /taken effect (\d+) times/, cap: /record up to ([\d,]+) healing/ }],
  "Deepwood Memories": [{ kind: "resShred", party: true, scope: "party", element: "Dendro", re: /the targets' Dendro RES will be decreased by (\d+)%/, estimate: "after the wearer's Skill or Burst hits" }],
  // "Only one form of Elemental DMG Bonus can be gained in this manner at any one time": the carry's element when it
  // crystallizes, else the team's first aura element (kit.ts crystallizedElement).
  "Archaic Petra": [
    { kind: "dmgBonus", party: true, scope: "party", re: /all party members gain a (\d+)% DMG Bonus for that particular element/, when: { crystallized: true }, estimate: "with a shard picked up" },
  ],
  // "the Elemental Types involved in the elemental reaction": the wearer's element and those it reacts with in the team.
  "Scroll of the Hero of Cinder City": [
    { kind: "dmgBonus", party: true, scope: "party", re: /all nearby party members gain a (\d+)% Elemental DMG Bonus/, when: { reactionElements: true }, estimate: "once the wearer reacts" },
    { kind: "dmgBonus", party: true, scope: "party", re: /all nearby party members gain an additional (\d+)% Elemental DMG Bonus/, when: { reactionElements: true, nightsoul: true }, estimate: "once the wearer reacts" },
  ],
};
const sets = {};
for (const [name, values] of Object.entries(SETS)) {
  const a = genshindb.artifacts(name);
  if (!a || a.name !== name) throw new Error(`${name}: no such artifact set in genshin-db`);
  const texts = { 2: a.effect2Pc.replace(/\s+/g, " "), 4: a.effect4Pc.replace(/\s+/g, " ") };
  const read = (re, pieces) => {
    const m = texts[pieces].match(re);
    if (!m) throw new Error(`${name}: pattern ${re} not found in its ${pieces}pc text: ${texts[pieces]}`);
    return m;
  };
  sets[name] = values.map((v) => {
    const pieces = v.pieces ?? 4;
    const m = read(v.re, pieces);
    const stacks = typeof v.stacks === "number" ? v.stacks : v.stacks ? Number(read(v.stacks, pieces)[1]) : 1;
    const of2pc = v.of2pc ? Number(read(v.of2pc, 2)[1]) / 100 : 1;
    return {
      kind: v.kind,
      ...(pieces === 2 ? { pieces } : {}),
      ...(v.party ? { party: true } : {}),
      ...(v.effect ? { effect: read(v.effect, pieces)[1] } : {}),
      value: round((Number(m[1]) / (v.flat ? 1 : 100)) * of2pc * stacks * (v.scale ?? 1)), // scale: stacks of a % of itself
      // A stacking effect whose stack count a character's kit sets (holderStates.setStacks): the value of one stack.
      ...(v.maxStacks ? { perStack: round((Number(m[1]) / 100) * of2pc), maxStacks: Number(read(v.maxStacks, pieces)[1]) } : {}),
      ...(v.cap ? { max: Number(read(v.cap, pieces)[1].replace(/,/g, "")) / (v.kind === "dmgBonusFromEr" ? 100 : 1) } : {}),
      ...(v.types ? { types: v.types } : {}),
      ...(v.element ? { element: v.element } : {}),
      ...(v.reactions ? { reactions: v.reactions } : {}),
      ...(v.scope ? { scope: v.scope } : {}),
      ...(v.when ? { when: v.when } : {}),
      source: `${pieces}pc: "${m[0]}"${stacks > 1 ? ` x${stacks} stacks` : ""}${v.estimate ? ` (taken as up ${v.estimate}: estimate)` : ""}`,
    };
  });
}
// Per-character facts the set and weapon conditions need (#206), each checked against genshin-db's talent text:
// selfHpDrain: their kit drains their own HP (an HP change for Marechaussee; KQM: Neuvillette's "HP drain from
// Neuvillette's Charged Attack", Xiao's "HP drain", Wriothesley's "HP drain ... 4pc Marechaussee Hunter"); partyHpDrain:
// their kit drains the party's HP (Furina's Salon Members); bondOfLife: their kit gives them a Bond of Life.
const HOLDER_STATES = {
  selfHpDrain: {
    Neuvillette: /If Neuvillette's HP is above 50%, he will continuously lose HP/,
    Xiao: /In this state, Xiao will continuously lose HP/,
    Wriothesley: /it will consume a fixed amount of Wriothesley's HP/,
    "Hu Tao": /Hu Tao consumes a set portion of her HP/,
    Lyney: /he will consume a portion of his HP to obtain 1 Prop Surplus stack/,
  },
  partyHpDrain: { Furina: /the Members will increase their current attack's power based on the number of such characters, and consume said characters' HP/ },
  bondOfLife: {
    Arlecchino: /When Arlecchino has a Bond of Life/,
    Clorinde: /When her Bond of Life is equal to or greater than/,
    Sigewinne: /will grant her a Bond of Life/,
  },
};
const holderStates = {};
for (const [state, byId] of Object.entries(HOLDER_STATES)) {
  holderStates[state] = Object.entries(byId).map(([id, re]) => {
    const t = genshindb.talents(id);
    const text = ["combat1", "combat2", "combat3", "passive1", "passive2", "passive3"].map((k) => t?.[k]?.description ?? "").join(" ").replace(/\s+/g, " ");
    if (!re.test(text)) throw new Error(`${id}: ${state} pattern ${re} not found in their talents`);
    return id;
  });
}
// setStacks: a sourced stack count on a stacking set effect for one character, over the set's default (Crimson Witch: 1).
holderStates.setStacks = {
  // KQM Gaming quick guide (keqingmains.com/q/gaming-quickguide, accessed 2026-10-20): "He can easily reach max stacks
  // on the 4pc effect, since he uses his Skill at least 5 times per rotation."
  Gaming: { "Crimson Witch of Flames": 3 },
};
for (const [id, bySet] of Object.entries(holderStates.setStacks)) {
  for (const [set, n] of Object.entries(bySet)) {
    const spec = (sets[set] ?? []).find((v) => v.maxStacks);
    if (!spec || n > spec.maxStacks) throw new Error(`${id}: setStacks ${set} ${n} doesn't fit a stacking effect of that set`);
  }
}
// The 4pc set a carry without a build reads as wearing (#279, #206): their KQM quick guide's pick (accessed
// 2026-10-20), the first option whose `when` fits the team (reaction: the team triggers it; members: one of them is in
// the team; none: always). Only sets in SETS: the carries whose guide picks were missing got theirs with #383 (Itto,
// Noelle: Husk; Navia: Nighttime Whispers; Eula: Pale Flame; Klee: Rising Winds; Tartaglia: Nymph's Dream; Heizou,
// Wanderer: Viridescent Venerer; Keqing: Marechaussee with Furina, else Thundersoother; Kaveh: Deepwood Memories).
const kqmOn = (date, page, quote) => `KQM ${page.replace(/-quickguide$/, "")} quick guide (keqingmains.com/q/${page}, accessed ${date}): "${quote}"`;
const kqm = (page, quote) => kqmOn("2026-10-20", page, quote);
// genshin-builds' character pages for the characters without a KQM quick guide (#369; Jessie, 2026-10-29: search
// outside KQM): the recommended build's sets in order and its first non-5-star weapon.
const gbOn = (date, page, what) => `genshin-builds (genshin-builds.com/en/character/${page}, accessed ${date}): ${what}`;
// genshin-build.com's build pages (from prydwen.gg's guides) for characters with no KQM or genshin-builds page yet (#458).
const gbBuild = (date, page, quote) => `genshin-build.com (genshin-build.com/characters/${page}/build, from prydwen.gg's guide, accessed ${date}): "${quote}"`;
const benchmarkSets = {
  // #383: carries whose guide's set wasn't modeled before.
  "Arataki Itto": [
    { set: "Husk of Opulent Dreams", source: kqmOn("2026-10-29", "itto-quickguide", "4pc Husk of Opulent Dreams is Itto's Best-in-Slot artifact set.") },
  ],
  Navia: [
    { set: "Nighttime Whispers in the Echoing Woods", source: kqmOn("2026-10-29", "navia-quickguide", "Navia's best-in-slot artifact set provides ATK% and good Geo DMG Bonus.") },
  ],
  Noelle: [
    { set: "Husk of Opulent Dreams", source: kqmOn("2026-10-29", "noelle-quickguide", "4pc Husk of Opulent Dreams is the recommended set to farm for dedicated Noelle players.") },
  ],
  Eula: [
    { set: "Pale Flame", source: kqmOn("2026-10-29", "eula-quickguide", "Eula's Best-in-Slot artifact set, developed with her kit in mind.") },
  ],
  Klee: [
    { set: "A Day Carved From Rising Winds", source: kqmOn("2026-10-29", "klee-quickguide", "Klee's best set in almost any team.") },
  ],
  Tartaglia: [
    { set: "Nymph's Dream", source: kqmOn("2026-10-29", "tartaglia-quickguide", "Childe's new BiS artifact set.") },
  ],
  "Shikanoin Heizou": [
    { set: "Viridescent Venerer", source: kqmOn("2026-10-29", "heizou-quickguide", "4pc Viridescent Venerer is by far Heizou's most recommended set since it boosts his teammates' damage.") },
  ],
  Wanderer: [
    { set: "Viridescent Venerer", source: kqmOn("2026-10-29", "wanderer-quickguide", "4pc Viridescent Venerer (VV) is the go-to set for Wanderer in his driver playstyle since it maximizes his Swirl damage and buffs his off-field teammates' damage.") },
  ],
  Keqing: [
    { set: "Marechaussee Hunter", when: { members: ["Furina"] }, source: kqmOn("2026-10-29", "keqing-quickguide", "4pc MH is Keqing's top option in Lunar-Charged by an exceedingly large margin when there is only one Nod-Krai unit on the team.") },
    { set: "Thundersoother", source: kqmOn("2026-10-29", "keqing-quickguide", "Electro aura uptime is essentially perfect in Lunar-Charged, making 4pc Thundersoother Keqing's best traditional option.") },
  ],
  Kaveh: [
    { set: "Deepwood Memories", source: kqmOn("2026-10-29", "kaveh-quickguide", "A generalist support set for Dendro teams; Kaveh can have full uptime on the 4-piece effect by using his Skill every 6-8s.") },
    { set: "Ocean-Hued Clam", source: kqmOn("2026-10-29", "kaveh-quickguide", "If there is another consistent 4pc DM holder in the team, Kaveh can hold this set to contribute more damage.") },
    { set: "Instructor", source: kqmOn("2026-10-29", "kaveh-quickguide", "Provides a useful teamwide EM buff.") },
  ],
  Ganyu: [{ set: "Blizzard Strayer", when: { reaction: "freeze" }, source: kqm("ganyu-quickguide", "This set is Ganyu's best-in-slot against freezable enemies") }],
  Freminet: [{ set: "Blizzard Strayer", when: { reaction: "freeze" }, source: kqm("freminet-quickguide", "4pc BS is one of Freminet's best artifact sets in his Cryo Skill DPS playstyle") }],
  "Kamisato Ayaka": [{ set: "Marechaussee Hunter", when: { members: ["Furina"] }, source: kqm("ayaka-quickguide", "4pc Marechaussee Hunter is Ayaka's recommended artifact set for most content when Furina is on the team") }],
  Skirk: [
    { set: "Marechaussee Hunter", when: { members: ["Furina"] }, source: kqm("skirk-quickguide", "Marechaussee offers plenty of CRIT Rate and a Normal Attack DMG Bonus, which makes it on-field Skirk's Best-in-Slot as long as she can maintain full stacks and never uses her regular Burst — in other words, in Furina teams with no split rotations") },
    { set: "Finale of the Deep Galleries", source: kqm("skirk-quickguide", "Galleries performs less than ~2% worse than Marechaussee for Skirk's on-field playstyle ... While it's her best generalist set") },
  ],
  "Hu Tao": [{ set: "Crimson Witch of Flames", source: kqm("hu-tao-quickguide", "4pc Crimson Witch of Flames (4CW) Very strong on Hu Tao as she is able to benefit from everything it provides") }],
  Diluc: [{ set: "Crimson Witch of Flames", source: kqm("diluc-quickguide", "the difference is small enough where 4CW remains the generally recommended set") }],
  Gaming: [{ set: "Crimson Witch of Flames", source: kqm("gaming-quickguide", "4pc Crimson Witch of Flames is Gaming's best artifact set for Melt and Vaporize teams") }],
  "Raiden Shogun": [{ set: "Emblem of Severed Fate", source: kqm("raiden-quickguide", "4pc Emblem of Severed Fate (EoSF) Undisputed best-in-slot set") }],
  Alhaitham: [{ set: "Gilded Dreams", source: kqm("alhaitham-quickguide", "4pc Gilded Dreams is Alhaitham's general Best-in-Slot artifact set") }],
  "Yumemizuki Mizuki": [{ set: "Gilded Dreams", source: kqm("mizuki-quickguide", "4pc Gilded Dreams (GD) Mizuki's BiS artifact set for personal damage in SSW teams") }],
  Arlecchino: [{ set: "Fragment of Harmonic Whimsy", source: kqm("arlecchino-quickguide", "Arlecchino's general Best-in-Slot set grants DMG Bonus according to Bond of Life. She can easily maintain full stacks") }],
  Clorinde: [{ set: "Fragment of Harmonic Whimsy", source: kqm("clorinde-quickguide", "It provides her with the highest personal damage in all her teams, as she easily stacks the 4pc effect") }],
  Cyno: [{ set: "Thundering Fury", source: kqm("cyno-quickguide", "4pc Thundering Fury is Cyno's Best-in-Slot artifact set") }],
  Flins: [{ set: "Night of the Sky's Unveiling", source: kqm("flins-quickguide", "4pc Night of the Sky's Unveiling (NotSU) Flins's best artifact set") }],
  Mitya: [{ set: "Disenchantment in Deep Shadow", source: gbBuild("2026-11-28", "mitya", "Disenchantment in Deep Shadow is the best full set") }],
  Nefer: [{ set: "Night of the Sky's Unveiling", source: kqm("nefer-quickguide", "Nefer's best-in-slot set by a significant margin") }],
  Zibai: [{ set: "Night of the Sky's Unveiling", source: kqm("zibai-quickguide", "By far Zibai's best artifact set") }],
  Neuvillette: [{ set: "Marechaussee Hunter", source: kqm("neuvillette-quickguide", "Marechaussee's Charged Attack DMG% and hefty CRIT Rate make it Neuvillette's BiS by a sizable margin") }],
  Wriothesley: [{ set: "Marechaussee Hunter", source: kqm("wriothesley-quickguide", "4pc MH only performs slightly behind 4pc DiDS in Stellar-Conduct teams, but it is the Best-in-Slot in Wriothesley's other playstyles") }],
  Xiao: [{ set: "Vermillion Hereafter", source: kqm("xiao-quickguide", "4pc Vermillion Hereafter One of Xiao's best artifact sets. His Burst's HP drain stacks a buff of up to 48% ATK") }],
  Kinich: [{ set: "Obsidian Codex", source: kqm("kinich-quickguide", "4pc Obsidian Codex Kinich's best set, offering 40% CRIT Rate and 15% DMG") }],
  Mavuika: [{ set: "Obsidian Codex", source: kqm("mavuika-quickguide", "4pc Obsidian Codex is on-field Mavuika's Best-in-Slot") }],
  Mualani: [{ set: "Obsidian Codex", source: kqm("mualani-quickguide", "Easily Mualani's Best-in-Slot") }],
  Chasca: [{ set: "Obsidian Codex", source: kqm("chasca-quickguide", "4pc Obsidian Codex Chasca's best set") }],
  Varesa: [{ set: "Long Night's Oath", source: kqm("varesa-quickguide", "Varesa is able to easily stack its 4pc effect for a substantial 100% Plunge DMG Bonus. This set performs either better to around equal to 4pc Obsidian Codex") }],
  Yoimiya: [{ set: "Shimenawa's Reminiscence", source: kqm("yoimiya-quickguide", "4pc SR is the baseline recommendation for almost all of Yoimiya's possible teams") }],
  "Kamisato Ayato": [{ set: "Heart of Depth", source: kqm("ayato-quickguide", "All of these sets perform similarly ... 4pc Heart of Depth is one of Ayato's best sets") }],
  Lyney: [{ set: "Marechaussee Hunter", source: kqm("lyney-quickguide", "Marechaussee Hunter By far Lyney's best artifact set. Lyney pairs well with this set's condition") }],
  Tighnari: [{ set: "Wanderer's Troupe", source: kqm("tighnari-quickguide", "4-piece Wanderer's Troupe (4WT) Provides an unconditional buff to his Charged Shots") }],
  // Supports without a build (#338): their KQM quick guide's support set (accessed 2026-10-24), only when it is one of
  // the party sets in damage (kit.ts partyGearStats: Noblesse, Tenacity, VV, Deepwood, Archaic Petra, Scroll, Silken
  // Moon's Serenade, Night of the Sky's Unveiling), and since #347 the own-damage sets their hits read (Golden Troupe,
  // Aubade, Husk, Emblem, Gilded Dreams: score.ts subDpsLines), and the support sets #345 added (Celestial Gift, Heart
  // of the Furnace). None for Lisa: her first pick is her on-field DPS set (Thundering Fury). Jessie's
  // picks over the guide's (2026-10-24): Gorou on Husk (KQM's first pick: Scroll), Zhongli on Tenacity (KQM's first:
  // "Rainbow", 2pc HP% + 2pc HP%).
  // Later options are the guide's picks when a teammate already wears that party set (#348, kit.ts setsOf); `defer`: the
  // guide gives the first up to a teammate who wants it too ("if no one else is holding it").
  "Kaedehara Kazuha": [{ set: "Viridescent Venerer", source: kqmOn("2026-10-24", "kazuha-quickguide", "4pc Viridescent Venerer (4VV) is the artifact set that Kazuha uses in almost all of his teams") }],
  Sucrose: [{ set: "Viridescent Venerer", source: kqmOn("2026-10-24", "sucrose-quickguide", "Sucrose should generally hold 4pc VV to bolster her own damage and shred enemy Elemental RES") }, { set: "Deepwood Memories", source: kqmOn("2026-10-24", "sucrose-quickguide", "Sucrose can hold any of these sets in Dendro teams, depending on what sets other teammates already hold") }, { set: "Instructor", source: kqmOn("2026-10-24", "sucrose-quickguide", "Sucrose can hold any of these sets in Dendro teams, depending on what sets other teammates already hold") }, { set: "Silken Moon's Serenade", source: kqmOn("2026-10-24", "sucrose-quickguide", "Sucrose can hold any of these sets in Dendro teams, depending on what sets other teammates already hold") }],
  Lynette: [{ set: "Viridescent Venerer", source: kqmOn("2026-10-24", "lynette-quickguide", "It is Lynette's Best-in-Slot set in nearly all her playstyles") }, { set: "Noblesse Oblige", source: kqmOn("2026-10-24", "lynette-quickguide", "Lynette can hold 4pc Noblesse Oblige to buff both herself and her teammates") }],
  Prune: [{ set: "Viridescent Venerer", source: kqmOn("2026-10-24", "prune-quickguide", "As an Anemo character, Prune can hold 4pc VV to shred enemy RES for the Element Swirled by her Skill or Burst") }, { set: "Celestial Gift", source: kqmOn("2026-10-24", "prune-quickguide", "4pc Celestial can be used to buff units such as Venti who deal primarily Anemo damage") }, { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-24", "prune-quickguide", "In Anemo teams, if another character already holds 4pc Celestial, Prune can consider these sets instead") }, { set: "Noblesse Oblige", source: kqmOn("2026-10-24", "prune-quickguide", "In Anemo teams, if another character already holds 4pc Celestial, Prune can consider these sets instead") }],
  Xianyun: [
    { set: "Noblesse Oblige", when: { members: ["Xiao"] }, source: kqmOn("2026-10-24", "xianyun-quickguide", "In Xiao teams, you should prioritize 4pc Noblesse Oblige over 4pc Viridescent Venerer") },
    { set: "Viridescent Venerer", source: kqmOn("2026-10-24", "xianyun-quickguide", "4pc Viridescent Venerer is one of Xianyun's best artifact sets") },
    { set: "Ocean-Hued Clam", source: kqmOn("2026-10-24", "xianyun-quickguide", "4pc Ocean-Hued Clam is one of Xianyun's best options since she deals good damage with the bubble") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-24", "xianyun-quickguide", "4pc Noblesse Oblige is a great option if no one else on the team can hold it") },
  ],
  Faruzan: [{ set: "Noblesse Oblige", source: kqmOn("2026-10-24", "faruzan-quickguide", "This set is not recommended for pre-C6 Faruzan ... Bestows the whole team with a 20% ATK buff for 12s every Burst cast") }, { set: "Viridescent Venerer", source: kqmOn("2026-10-24", "faruzan-quickguide", "A staple choice for an Anemo character") }],
  Bennett: [{ set: "Noblesse Oblige", source: kqmOn("2026-10-24", "bennett-quickguide", "This is typically Bennett's best set, unless his team does not benefit from the ATK% buff") }, { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-24", "bennett-quickguide", "4pc Scroll has comparable buffing to 4pc NO on ATK-scaling damage dealers") }, { set: "Instructor", source: kqmOn("2026-10-24", "bennett-quickguide", "If another character on the team can hold 4pc NO, this option is better for overall team DPS") }],
  Chevreuse: [{ defer: true, set: "Noblesse Oblige", source: kqmOn("2026-10-24", "chevreuse-quickguide", "She should equip this set if no one else is holding it") }, { set: "Tenacity of the Millelith", source: kqmOn("2026-10-24", "chevreuse-quickguide", "This is a decent option if her teammates can snapshot the ATK% buff") }],
  Shenhe: [{ set: "Noblesse Oblige", source: kqmOn("2026-10-24", "shenhe-quickguide", "4pc Noblesse Oblige is often Shenhe's Best-in-Slot artifact set for team damage") }, { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-24", "shenhe-quickguide", "4pc Scroll of the Hero of Cinder City can be used if no Natlan holders of this set are present") }],
  Mika: [
    { set: "Noblesse Oblige", source: kqmOn("2026-10-24", "mika-quickguide", "4pc Noblesse is Mika's best option due to its strong supporting capabilities") },
    { set: "Ocean-Hued Clam", source: kqmOn("2026-10-24", "mika-quickguide", "A viable option if there is already a 4pc Noblesse holder on the team") },
  ],
  "Kujou Sara": [{ defer: true, set: "Noblesse Oblige", source: kqmOn("2026-10-24", "sara-quickguide", "Allows Sara to maximize her buffing capabilities if no one else already has this") }, { set: "Tenacity of the Millelith", source: kqmOn("2026-10-24", "sara-quickguide", "Allows players to maximize her buffing capabilities if another character already has 4 NO") }],
  Dahlia: [{ set: "Noblesse Oblige", source: kqmOn("2026-10-24", "dahlia-quickguide", "Dahlia Burst is used every rotation, so 4pc NO is a natural choice to buff ATK-scaling teammates") }, { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-24", "dahlia-quickguide", "or if another party member is already holding 4pc NO") }],
  Valeriy: [{ set: "Heart of the Furnace", source: gbBuild("2026-11-16", "valeriy", "Best Valeriy artifacts 2 sets Core set Heart of the Furnace") }, { set: "Noblesse Oblige", source: gbBuild("2026-11-16", "valeriy", "Also works Noblesse Oblige") }],
  Vodyanitsa: [{ set: "Tenacity of the Millelith", source: kqmOn("2026-10-24", "vodyanitsa-quickguide", "4pc TotM is Vodyanitsa's best support set in ATK-scaling teams") }, { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-24", "vodyanitsa-quickguide", "4pc Scroll is a good alternative for 4pc TotM if another teammate already holds it") }],
  Xilonen: [{ set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-24", "xilonen-quickguide", "Xilonen's best artifact set by far") }, { set: "Archaic Petra", source: kqmOn("2026-10-24", "xilonen-quickguide", "Xilonen can run one of them if there is another 4pc Scroll holder on your team") }, { set: "Instructor", source: kqmOn("2026-10-24", "xilonen-quickguide", "Xilonen can run one of them if there is another 4pc Scroll holder on your team") }, { set: "Noblesse Oblige", source: kqmOn("2026-10-24", "xilonen-quickguide", "Xilonen can run one of them if there is another 4pc Scroll holder on your team") }],
  Citlali: [{ defer: true, set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-24", "citlali-quickguide", "Citlali's best set, providing a 40% DMG Bonus buff whenever she triggers a reaction") }, { set: "Tenacity of the Millelith", source: kqmOn("2026-10-24", "citlali-quickguide", "it can be used when another character uses Scroll") }],
  Iansan: [{ set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-24", "iansan-quickguide", "This makes it her recommended option for the vast majority of her teams") }, { set: "Noblesse Oblige", source: kqmOn("2026-10-24", "iansan-quickguide", "A viable alternative to 4pc Scroll") }],
  Gorou: [{ set: "Husk of Opulent Dreams", source: "Jessie, 2026-10-24 (#338 review): Gorou on 4pc Husk of Opulent Dreams" }],
  // #352: the six whose party buffs come from their set (Jessie, #178 review), from their KQM guides (accessed
  // 2026-10-28). Scroll first with an on-field Anemo DPS (Wanderer, Xiao), as the guides say.
  Venti: [
    { set: "Scroll of the Hero of Cinder City", when: { members: ["Wanderer", "Xiao"] }, source: kqmOn("2026-10-28", "venti-quickguide", "In Anemo Hypercarry teams where Venti runs alongside an on-field Anemo DPS like Wanderer, he can use this set to provide 12% Anemo DMG Bonus") },
    { set: "Viridescent Venerer", source: kqmOn("2026-10-28", "venti-quickguide", "Uncontested BiS in the vast majority of scenarios") },
    { set: "Gilded Dreams", source: kqmOn("2026-10-28", "venti-quickguide", "A niche option for teams with a second Anemo who is a better holder of 4pc VV than Venti") },
  ],
  Jean: [
    // defer: her next picks are for when "4VV is redundant", another member holding it (Kazuha, Venti, Sucrose).
    { defer: true, set: "Viridescent Venerer", source: kqmOn("2026-10-28", "jean-quickguide", "a universally solid option for support Jean") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-28", "jean-quickguide", "If no one else in the team has 4NO and 4VV is redundant or unnecessary, Jean is a viable holder of 4NO") },
    { set: "Ocean-Hued Clam", source: kqmOn("2026-10-28", "jean-quickguide", "If a 4NO holder is already in the team and 4VV is redundant or unnecessary, Jean can hold 4OHC") },
  ],
  Candace: [
    // defer (estimate): her guide has Noblesse "similar or better" in ATK-scaling teams, while Kachina's "viability
    // heavily relies on her holding this set", so a Kachina or other Scroll holder keeps it.
    { defer: true, set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-28", "candace-quickguide", "4pc Scroll of the Hero of Cinder City (Scroll) is a strong set") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-28", "candace-quickguide", "4pc Noblesse Oblige is an alternative to 4pc Scroll") },
    { set: "Silken Moon's Serenade", source: kqmOn("2026-10-28", "candace-quickguide", "4pc Silken Moon's Serenade is a good set in teams that benefit from the EM buff") },
    { set: "Instructor", source: kqmOn("2026-10-28", "candace-quickguide", "4pc Instructor gives a good EM buff that is appreciated in reaction-based teams") },
  ],
  Kachina: [{ set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-28", "kachina-quickguide", "Kachina's viability heavily relies on her holding this set") }],
  "Lan Yan": [
    { set: "Scroll of the Hero of Cinder City", when: { members: ["Wanderer", "Xiao"] }, source: kqmOn("2026-10-28", "lan-yan-quickguide", "A strong option for Wanderer / Xiao teams for its 12% Anemo DMG Bonus buff") },
    { set: "Viridescent Venerer", source: kqmOn("2026-10-28", "lan-yan-quickguide", "Lan Yan's best set for almost all teams") },
  ],
  // KQM's Xinyan guide (keqingmains.com/xinyan/, "Updated for Version 3.3"; no quick guide) names no 4pc support set
  // in its list, but its role text does.
  Xinyan: [{ set: "Tenacity of the Millelith", source: 'KQM Xinyan guide (keqingmains.com/xinyan/, accessed 2026-10-28): "As a Support, Xinyan ... can also provide extra sources of utility through the Tenacity of the Millelith set"' }],
  Zhongli: [
    {
      set: "Tenacity of the Millelith",
      source: `Jessie, 2026-10-24 (#338 review): Zhongli on 4pc Tenacity; ${kqmOn("2026-10-24", "zhongli-quickguide", "if your team's DPS unit can snapshot the 4pc ATK% buff, then it can be viable")}`,
    },
  ],
  Nahida: [{ set: "Deepwood Memories", source: kqmOn("2026-10-24", "nahida-quickguide", "Nahida is often the best for this role, since she easily maintains the 4pc effect") }, { set: "Golden Troupe", source: kqmOn("2026-10-24", "nahida-quickguide", "It is best used if another teammate is already holding 4pc Deepwood") }],
  Baizhu: ["spread", "bloom", "hyperbloom", "burgeon", "lunar-bloom"].map((reaction) => ({
    defer: true,
    set: "Deepwood Memories",
    when: { reaction },
    source: kqmOn("2026-10-24", "baizhu-quickguide", "4pc DM is Baizhu's best option in Spread, Bloom, Lunar-Bloom, Hyperbloom, and Burgeon teams if no other teammate can hold it"),
  })).concat([
    {
      set: "Instructor",
      source: kqmOn("2026-10-24", "baizhu-quickguide", "If another 4pc Deepwood holder is already on the team or 4pc DM isn't necessary, then 4pc Instructor or 4pc NO may result in higher team damage"),
    },
  ]),
  Furina: [{ set: "Golden Troupe", source: kqmOn("2026-10-24", "furina-quickguide", "4pc Golden Troupe is by far Furina's best set for her personal damage") }],
  Escoffier: [{ set: "Tenacity of the Millelith", source: kqmOn("2026-10-24", "escoffier-quickguide", "Escoffier can maintain excellent uptime on 4pc TotM") }, { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-24", "escoffier-quickguide", "Escoffier usually holds 4pc NO when other teammates already use the aforementioned 4pc sets") }, { set: "Noblesse Oblige", source: kqmOn("2026-10-24", "escoffier-quickguide", "Escoffier usually holds 4pc NO when other teammates already use the aforementioned 4pc sets") }],
  Yelan: [{ set: "Emblem of Severed Fate", source: kqmOn("2026-10-24", "yelan-quickguide", "Hands-down her best set") }],
  Ineffa: [{ set: "Aubade of Morningstar and Moon", source: kqmOn("2026-10-24", "ineffa-quickguide", "making it her most recommended set") }],
  Linnea: [{ set: "Husk of Opulent Dreams", source: kqmOn("2026-10-24", "linnea-quickguide", "Husk is Linnea's general best-in-slot option") }],
  Albedo: [{ set: "Husk of Opulent Dreams", source: kqmOn("2026-10-24", "albedo-quickguide", "4pc Husk gives Albedo a lot of stats") }],
  Rosaria: [
    { set: "Gilded Dreams", when: { reaction: "melt" }, source: kqmOn("2026-10-24", "rosaria-quickguide", "one of Rosaria's best sets for Reverse Melt at lower ER requirements") },
    { set: "Emblem of Severed Fate", source: kqmOn("2026-10-24", "rosaria-quickguide", "4pc EoSF is a great generalist set") },
  ],
  Nicole: [{ set: "Celestial Gift", source: kqmOn("2026-10-24", "nicole-quickguide", "4pc Celestial is Nicole's default set for essentially all her teams") }],
  Mona: [
    {
      set: "Celestial Gift",
      when: { members: tags.filter((c) => c.id !== "Mona" && (c.families ?? []).includes("hexerei")).map((c) => c.id) },
      source: kqmOn("2026-10-24", "mona-quickguide", "4pc CG is Mona's default support set in teams with another Hexerei character"),
    },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-24", "mona-quickguide", "4pc NO is another option for Mona in teams that appreciate its teamwide ATK% buff") },
    { set: "Tenacity of the Millelith", source: kqmOn("2026-10-24", "mona-quickguide", "then Mona typically opts for either 4pc NO or 4pc TotM instead") },
  ],
  Alyosha: [
    { set: "Heart of the Furnace", when: { reaction: "stellar-conduct" }, source: kqmOn("2026-10-24", "alyosha-quickguide", "4pc Heart of the Furnace is the default set for Alyosha in Stellar-Conduct teams") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-24", "alyosha-quickguide", "Alyosha uses 4pc NO when another teammate holds 4pc Heart of the Furnace. This set can also be used in non-Stellar-Conduct teams") },
  ],
  Lauma: [{ set: "Silken Moon's Serenade", source: kqmOn("2026-10-24", "lauma-quickguide", "Overall a good supportive set for Lauma and her most common artifact set") }, { set: "Deepwood Memories", source: kqmOn("2026-10-24", "lauma-quickguide", "Lauma may use it when it isn't suitable on any other teammate") }],
  Columbina: [{ defer: true, set: "Silken Moon's Serenade", source: kqmOn("2026-10-24", "columbina-quickguide", "Columbina usually uses 4pc SMS for team DPS") }, { set: "Aubade of Morningstar and Moon", source: kqmOn("2026-10-24", "columbina-quickguide", "4pc Aubade can be used instead if there is a better holder of 4pc SMS") }],
  Illuga: [
    { set: "Silken Moon's Serenade", when: { members: ["Zibai"] }, source: kqmOn("2026-10-24", "illuga-quickguide", "4pc SMS is one of Illuga's most notable sets with Zibai") },
    { set: "Instructor", when: { members: ["Zibai"] }, source: kqmOn("2026-10-24", "illuga-quickguide", "4pc Instructor is an alternative to 4pc SMS") },
    { defer: true, set: "Noblesse Oblige", source: kqmOn("2026-10-24", "illuga-quickguide", "This is Illuga's default set for Geo DPS units if another teammate cannot hold it") },
    { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-24", "illuga-quickguide", "4pc Scroll can be used if the team already has good 4pc SMS or 4pc Instructor holders") },
  ],
  Nilou: [
    { defer: true, set: "Silken Moon's Serenade", when: { reaction: "lunar-bloom" }, source: kqmOn("2026-10-24", "nilou-quickguide", "4pc SMS is Nilou's default set in Lunar-Bloom teams if her teammates prefer other sets") },
    { set: "Instructor", when: { reaction: "lunar-bloom" }, source: kqmOn("2026-10-24", "nilou-quickguide", "Nilou can hold 4pc Instructor if another character is holding 4pc SMS") },
  ],
  // #369: the remaining supports, from their KQM quick guides' Artifact Sets (accessed 2026-10-29), in the guide's
  // order (the later ones are the next picks when a teammate holds the first, #348). A set not in SETS is skipped for
  // the next (Barbara's Maiden Beloved, which adds no damage; Kokomi's Flower of Paradise Lost came in with #383).
  // No quick guide: Yae Miko, the Anemo, Electro and Geo Travelers, Manekin and Manekina.
  Aino: [
    { set: "Silken Moon's Serenade", source: kqmOn("2026-10-29", "aino-quickguide", "As a Nod-Krai character, Aino can use 4pc SMS for its teamwide EM buff with full uptime.") },
    { set: "Instructor", source: kqmOn("2026-10-29", "aino-quickguide", "An alternative to 4pc SMS when another character is already holding it, although 4pc Instructor wants Aino to trigger a reaction while she is on-field right before swapping to the dedicated on-fielder for maximum buff uptime.") },
  ],
  Amber: [
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "amber-quickguide", "Support set for ATK-scaling damage dealers.") },
  ],
  Barbara: [
    { set: "Ocean-Hued Clam", source: kqmOn("2026-10-29", "barbara-quickguide", "Though pure healer Barbara is unable to cap out on 4OHC, it is still the better set to farm as it contributes to team damage while giving comfortable healing.") },
  ],
  Beidou: [
    { set: "Emblem of Severed Fate", source: kqmOn("2026-10-29", "beidou-quickguide", "As Beidou has relatively high ER requirements and deals most of her damage through her Burst, 4pc Emblem of Severed Fate is her general Best-in-Slot set.") },
  ],
  Charlotte: [
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "charlotte-quickguide", "Grants a teamwide ATK% buff for 12s and a marginal increase to Charlotte's personal damage.") },
    { set: "Tenacity of the Millelith", source: kqmOn("2026-10-29", "charlotte-quickguide", "While the HP% stat is wasted on Charlotte, she can provide a useful team ATK% buff due to her off-field Skill damage.") },
    { set: "Ocean-Hued Clam", source: kqmOn("2026-10-29", "charlotte-quickguide", "Provides a decent bonus to Charlotte's healing, while also converting it into additional damage via Bubble detonations.") },
  ],
  Chiori: [
    { set: "Golden Troupe", source: kqmOn("2026-10-29", "chiori-quickguide", "4pc GT is Chiori's default set for off-field playstyle.") },
  ],
  Chongyun: [
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "chongyun-quickguide", "Chongyun can use 4NO to provide a teamwide ATK% buff with his Burst.") },
    { set: "Emblem of Severed Fate", source: kqmOn("2026-10-29", "chongyun-quickguide", "One of Chongyun's best sets for personal damage.") },
  ],
  Collei: [
    { set: "Deepwood Memories", source: kqmOn("2026-10-29", "collei-quickguide", "The most important set for teams that deal mostly Dendro DMG, including all Bloom variants.") },
    { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-29", "collei-quickguide", "4pc Scroll is a useful set for buffing non-ATK scalers, even despite Collei not being able to fully activate its effect.") },
    { set: "Instructor", source: kqmOn("2026-10-29", "collei-quickguide", "4pc Instructor can be useful in teams where the Dendro damage share of the team damage profile is negligible or if you already have a Deepwood / Scroll holder.") },
  ],
  Dehya: [
    { set: "Marechaussee Hunter", when: { members: ["Furina"] }, source: kqmOn("2026-10-29", "dehya-quickguide", "4pc Marechaussee Hunter (MH) is Dehya's best set when paired with Furina.") },
    { set: "Unfinished Reverie", when: { members: ["Emilie"] }, source: kqmOn("2026-10-29", "dehya-quickguide", "4pc Unfinished Reverie is Dehya's best set in a Burning team with Emilie.") },
    { set: "Emblem of Severed Fate", source: kqmOn("2026-10-29", "dehya-quickguide", "4pc Emblem of Severed Fate (Emblem) can be Dehya's best artifact set in teams with very high ER requirements, or with a shielder.") },
  ],
  Diona: [
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "diona-quickguide", "4pc NO is Diona's default set for ATK-scaling DPS teammates if no one else on the team can hold it.") },
    { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-29", "diona-quickguide", "4pc Scroll is a viable option for teammates who care about Elemental DMG% buffs.") },
    { set: "Song of Days Past", source: kqmOn("2026-10-29", "diona-quickguide", "4pc SoDP is another option if a teammate can hold 4pc NO.") },
  ],
  Dori: [
    { set: "Gilded Dreams", source: kqmOn("2026-10-29", "dori-quickguide", "A stable set for Dori's reaction-based builds; she is able to proc the 4p effect consistently regardless of her field time thanks to its lenient condition.") },
  ],
  Durin: [
    { set: "Celestial Gift", source: kqmOn("2026-10-29", "durin-quickguide", "4pc CG is typically Durin's best support-oriented artifact set for teammates who appreciate its Elemental DMG% buff.") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "durin-quickguide", "4pc NO is Durin's default support set for ATK-scaling DPS teammates.") },
    { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-29", "durin-quickguide", "4pc Scroll is another option for PHEC (Pyro, Hydro, Electro, or Cryo) teammates if another teammate can hold 4pc Celestial Gift.") },
  ],
  Emilie: [
    { set: "Unfinished Reverie", source: kqmOn("2026-10-29", "emilie-quickguide", "Emilie's best set. 4pc Reverie grants her a permanent DMG Bonus in her preferred teams, and it can outperform 4pc Deepwood Memories even if it means losing the latter's RES Shred.") },
    { set: "Deepwood Memories", source: kqmOn("2026-10-29", "emilie-quickguide", "even if it means losing the latter's RES Shred.") },
  ],
  Fischl: [
    { set: "Golden Troupe", source: kqmOn("2026-10-29", "fischl-quickguide", "Uncontested best artifact set for off-field DPS Fischl due to the massive amount of Skill DMG% it provides.") },
  ],
  Ifa: [
    { set: "Viridescent Venerer", source: kqmOn("2026-10-29", "ifa-quickguide", "A great option in teams with strong off-field damage dealers (like Electro-Charged teams).") },
  ],
  Jahoda: [
    { set: "Viridescent Venerer", source: kqmOn("2026-10-29", "jahoda-quickguide", "As an Anemo support, Jahoda's most natural artifact option is 4pc VV.") },
    { set: "Tenacity of the Millelith", source: kqmOn("2026-10-29", "jahoda-quickguide", "Jahoda's Skill hits once every 2s in Ascendant Gleam teams, which makes her a perfect holder of the set for ATK-scaling teammates.") },
  ],
  Kaeya: [
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "kaeya-quickguide", "4pc NO is often Kaeya's preferred set for team DPS.") },
    { set: "Instructor", source: kqmOn("2026-10-29", "kaeya-quickguide", "Another buffing set to use for Kaeya's Melt support playstyle.") },
  ],
  Kirara: [
    { set: "Instructor", source: kqmOn("2026-10-29", "kirara-quickguide", "Provides a teamwide EM buff that is much appreciated in Dendro teams.") },
    { set: "Deepwood Memories", source: kqmOn("2026-10-29", "kirara-quickguide", "A must-have for teams triggering Spread or any sort of Bloom-derivative reactions.") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "kirara-quickguide", "If the team benefits from the ATK% buff and Kirara can Burst every rotation, 4NO is a viable option.") },
  ],
  "Kuki Shinobu": [
    { set: "Tenacity of the Millelith", source: kqmOn("2026-10-29", "shinobu-quickguide", "The 2-piece effect increases Shinobu's healing and survivability while the 4-piece effect allows her to buff the team with 20% ATK.") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "shinobu-quickguide", "Shinobu benefits only from the 2-piece effect and there are usually better holders for this set.") },
    { set: "Ocean-Hued Clam", source: kqmOn("2026-10-29", "shinobu-quickguide", "The 2-piece effect increases Shinobu's healing while the 4-piece effect increases her personal damage.") },
  ],
  Layla: [
    { set: "Tenacity of the Millelith", source: kqmOn("2026-10-29", "layla-quickguide", "Layla's general Best-in-Slot set.") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "layla-quickguide", "4pc Noblesse is essentially a worse 4pc Tenacity for Layla - it has less uptime on its ATK% buff, has a much weaker shield, and does not significantly improve her personal damage.") },
  ],
  Lisa: [
    { set: "Emblem of Severed Fate", source: kqmOn("2026-10-29", "lisa-quickguide", "Given that being off-field as Lisa already requires her to hold substantial ER%, 4EoSF can get tangible offensive value.") },
    { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-29", "lisa-quickguide", "Lisa can equip 4Scroll to buff teammates with a 12% DMG Bonus buff.") },
  ],
  Odette: [
    { set: "Heart of the Furnace", source: kqmOn("2026-10-29", "odette-quickguide", "Generally one of her best options if the team does not have other suitable holders.") },
  ],
  Ororon: [
    { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-29", "ororon-quickguide", "As a Natlan character, 4pc Scroll is a naturally great option for Ororon; it offers a 40% DMG Bonus to the Elements he reacts with.") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "ororon-quickguide", "An alternative option for when there is already another 4pc Scroll user in the team.") },
    { set: "Instructor", source: kqmOn("2026-10-29", "ororon-quickguide", "Similar to 4pc Noblesse Oblige, Ororon can use 4pc Instructor if there is another viable 4pc Scroll holder in the team.") },
  ],
  Qiqi: [
    { set: "Tenacity of the Millelith", source: kqmOn("2026-10-29", "qiqi-quickguide", "4pc TotM is a good buffing set with ATK-scaling teammates.") },
    { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-29", "qiqi-quickguide", "4pc Scroll gives a teamwide 12% DMG Bonus to the Element with which Qiqi triggers a reaction.") },
    { set: "Instructor", source: kqmOn("2026-10-29", "qiqi-quickguide", "4pc Instructor grants the team 120 EM for 8s if Qiqi triggers an Elemental Reaction while on-field.") },
  ],
  "Sangonomiya Kokomi": [
    { set: "Flower of Paradise Lost", when: { reaction: "bloom" }, source: kqmOn("2026-10-29", "kokomi-quickguide", "Maximizes Kokomi's Bloom damage, but comes from a highly resin-inefficient domain.") },
    { set: "Gilded Dreams", when: { reaction: "bloom" }, source: kqmOn("2026-10-29", "kokomi-quickguide", "The most recommended artifact set in double Dendro comps where Kokomi has high Bloom ownership, providing 180 EM with an easily triggered 4pc effect.") },
    { set: "Ocean-Hued Clam", source: kqmOn("2026-10-29", "kokomi-quickguide", "A good option for triple Hydro teams where Kokomi owns fewer Blooms and will benefit more from the 2pc Healing Bonus and AoE damage from the 4pc passive.") },
  ],
  Sayu: [
    { set: "Viridescent Venerer", source: kqmOn("2026-10-29", "sayu-quickguide", "For both on-field and off-field builds, 4VV is indisputably Sayu's best set , and by quite a large margin.") },
    { set: "Deepwood Memories", source: kqmOn("2026-10-29", "sayu-quickguide", "Viable if Sayu is used in a Bloom team (including Hyperbloom and Burgeon) or for an on-field Dendro DPS.") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "sayu-quickguide", "Not a bad set for the teamwide ATK% buff, although Sayu may be an inconsistent holder due to her expensive Burst.") },
  ],
  Sigewinne: [
    { set: "Ocean-Hued Clam", source: kqmOn("2026-10-29", "sigewinne-quickguide", "This set deals unconditional Physical damage, due to Sigewinne's strong healing.") },
    { set: "Song of Days Past", source: kqmOn("2026-10-29", "sigewinne-quickguide", "This set is competitive with 4pc Clam in single-target and in teams with large amounts of DMG% and/or CRIT buffs.") },
  ],
  Thoma: [
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "thoma-quickguide", "4pc Noblesse Oblige gives Thoma's team a useful ATK% buff after using his Burst.") },
  ],
  "Traveler (Dendro)": [
    { set: "Deepwood Memories", source: kqmOn("2026-10-29", "dendro-traveler-quickguide", "Main set to aim for as it is generally the Best in Slot for teams that deal a decent amount of Dendro DMG (like using a Dendro on-field DPS) or use the Bloom reaction (including Hyperbloom/Burgeon).") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "dendro-traveler-quickguide", "Mainly sees use in Aggravate teams as it can provide a useful buff for ATK-scaling teammates.") },
  ],
  "Traveler (Pyro)": [
    { set: "Scroll of the Hero of Cinder City", source: kqmOn("2026-10-29", "pyro-traveler-quickguide", "General Best-in-Slot for Pyro Traveler due to its immense 40% DMG buff that they can easily trigger and maintain.") },
    { set: "Tenacity of the Millelith", source: kqmOn("2026-10-29", "pyro-traveler-quickguide", "Viable alternative if 4pc Scroll is already used by another character.") },
    { set: "Instructor", source: kqmOn("2026-10-29", "pyro-traveler-quickguide", "Instructor can provide a strong EM buff that may be more useful than the ATK% buffs from 4pc TotM or 4pc NO.") },
  ],
  Xiangling: [
    { set: "Emblem of Severed Fate", source: kqmOn("2026-10-29", "xiangling-quickguide", "Emblem of Severed Fate is Xiangling's best set in almost every scenario, as it maximizes her Burst damage and helps fulfill her high ER requirements.") },
  ],
  Xingqiu: [
    { set: "Emblem of Severed Fate", source: kqmOn("2026-10-29", "xingqiu-quickguide", "By far, Xingqiu's Best-in-Slot artifact set that provides everything he needs - ER% and increased Burst damage.") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "xingqiu-quickguide", "Support sets for teams where the buffs are more important than Xingqiu's personal damage") },
  ],
  Yaoyao: [
    { set: "Deepwood Memories", source: kqmOn("2026-10-29", "yaoyao-quickguide", "Essential for Dendro teams.") },
    { set: "Instructor", source: kqmOn("2026-10-29", "yaoyao-quickguide", "Great for boosting reaction damage, which most Dendro teams rely on.") },
  ],
  "Yun Jin": [
    { set: "Husk of Opulent Dreams", source: kqmOn("2026-10-29", "yunjin-quickguide", "4pc Husk of Opulent Dreams (Husk) provides a solid DEF% buff.") },
    { set: "Noblesse Oblige", source: kqmOn("2026-10-29", "yunjin-quickguide", "4pc Noblesse Oblige (NO) is an alternative option to 4pc Husk that generally has similar or better performance in ATK-scaling teams.") },
  ],
  // #369, no KQM quick guide: genshin-builds.
  "Yae Miko": [
    { set: "Golden Troupe", source: gbOn("2026-10-29", "yae_miko", "OFF-FIELD DPS Build, first set: Golden Troupe (4pc)") },
    { set: "Emblem of Severed Fate", source: gbOn("2026-10-29", "yae_miko", "OFF-FIELD DPS Build, second set: Emblem of Severed Fate (4pc)") },
  ],
  "Traveler (Anemo)": [{ set: "Viridescent Venerer", source: gbOn("2026-10-29", "traveler_anemo", "ANEMO DPS Build: 4-piece Viridescent Venerer") }],
  "Traveler (Electro)": [
    { set: "Noblesse Oblige", source: gbOn("2026-10-29", "traveler_electro", "ENERGY SUPPORT build, first set: Noblesse Oblige (4-piece)") },
    { set: "Scroll of the Hero of Cinder City", source: gbOn("2026-10-29", "traveler_electro", "ENERGY SUPPORT build, second set") },
    { set: "Emblem of Severed Fate", source: gbOn("2026-10-29", "traveler_electro", "ENERGY SUPPORT build, third set") },
  ],
  "Traveler (Geo)": [
    { set: "Nighttime Whispers in the Echoing Woods", source: gbOn("2026-10-29", "traveler_geo", "GEO DPS Build, first set: Nighttime Whispers in the Echoing Woods (4-piece)") },
    { set: "Golden Troupe", source: gbOn("2026-10-29", "traveler_geo", "GEO DPS Build, second set") },
    { set: "Emblem of Severed Fate", source: gbOn("2026-10-29", "traveler_geo", "GEO DPS Build, third set") },
  ],
};
// Benchmark carries' weapons (#206, Jessie 2026-10-21: "Best 4★"; "if a best weapon is a 3 star make sure to use it"):
// the first non-5-star weapon in the carry's KQM quick guide weapon list, at the refinement it names (else R1); game8
// for carries without a KQM page (Vesna, Cryo Traveler). Only their holder passive counts (WEAPONS): the benchmark's
// generic stats stand in for the weapon's base ATK and secondary stat. A weapon whose passive does nothing in damage
// (Favonius, Sacrificial, The Viridescent Hunt's cyclones, Sacrificial Jade off-field) is listed with nothing to add.
const benchmarkWeapons = {
  Alhaitham: { weapon: "Wolf-Fang", refinement: 5, source: kqmOn("2026-10-21", "alhaitham-quickguide", "best 4-star option, performing similarly to Mistsplitter Reforged") },
  Aloy: { weapon: "Sacrificial Bow", refinement: 4, source: kqmOn("2026-10-21", "aloy-quickguide", "At high refinements (R4+), Sacrificial Bow can allow for a second Skill cast") },
  "Arataki Itto": { weapon: "Serpent Spine", refinement: 5, source: kqmOn("2026-10-21", "itto-quickguide", "Serpent Spine is a strong option for its CRIT Rate secondary stat and DMG% passive") },
  Arlecchino: { weapon: "Deathmatch", refinement: 1, source: kqmOn("2026-10-21", "arlecchino-quickguide", "A good option from the Battle Pass, particularly in single-target scenarios.") },
  Chasca: { weapon: "Flower-Wreathed Feathers", refinement: 1, source: kqmOn("2026-10-21", "chasca-quickguide", "This banner-exclusive weapon is a very strong option for Chasca, but refinements are hard to acquire.") },
  Clorinde: { weapon: "The Black Sword", refinement: 1, source: kqmOn("2026-10-21", "clorinde-quickguide", "A strong 4-star option, especially in teams where ATK buffs are plentiful") },
  Cyno: { weapon: "Ballad of the Fjords", refinement: 1, source: kqmOn("2026-10-21", "cyno-quickguide", "Ballad of the Fjords is Cyno's second-best option in Quickbloom teams, even at R1.") },
  Diluc: { weapon: "Serpent Spine", refinement: 1, source: kqmOn("2026-10-21", "diluc-quickguide", "If you can keep up the stacks on its passive, Serpent Spine is Diluc's best 4-star option.") },
  Eula: { weapon: "Serpent Spine", refinement: 1, source: kqmOn("2026-10-21", "eula-quickguide", "The quintessential 4-star Claymore, offering CRIT Rate and additional DMG% to top it off.") },
  Flins: { weapon: "Deathmatch", refinement: 1, source: kqmOn("2026-10-21", "flins-quickguide", "Flins's general best 4-star option, especially at high refinement where it can even compete with his other 5-star choices.") },
  Freminet: { weapon: "Tidal Shadow", refinement: 5, source: kqmOn("2026-10-21", "freminet-quickguide", "R5 Tidal Shadow is one of Freminet's best 4-star options") },
  Gaming: { weapon: "Fruitful Hook", refinement: 1, source: kqmOn("2026-10-21", "gaming-quickguide", "Fruitful Hook is an extremely powerful option for Gaming.") },
  Ganyu: { weapon: "Prototype Crescent", refinement: 5, source: kqmOn("2026-10-21", "ganyu-quickguide", "Its 72% ATK buff at R5 is extremely valuable in Freeze teams") },
  "Hu Tao": { weapon: "Deathmatch", refinement: 1, source: kqmOn("2026-10-21", "hu-tao-quickguide", "Deathmatch is a strong and reliable option due to the healthy amount of CRIT Rate it provides") },
  "Kamisato Ayaka": { weapon: "Finale of the Deep", refinement: 1, source: kqmOn("2026-10-21", "ayaka-quickguide", "Finale of the Deep is Ayaka's strongest free-to-play weapon.") },
  "Kamisato Ayato": { weapon: "Calamity of Eshu", refinement: 1, source: kqmOn("2026-10-21", "ayato-quickguide", "Calamity of Eshu is a strong option, beating out Black Sword in shielded teams.") },
  Kaveh: { weapon: "Favonius Greatsword", refinement: 1, source: kqmOn("2026-10-21", "kaveh-quickguide", "Favonius Greatsword shows considerable synergy with Kaveh's kit due to his high ER needs and his on-field playstyle.") },
  Keqing: { weapon: "Lion's Roar", refinement: 1, source: kqmOn("2026-10-21", "keqing-quickguide", "Keqing's trademark 4-star option.") },
  Kinich: { weapon: "Serpent Spine", refinement: 1, source: kqmOn("2026-10-21", "kinich-quickguide", "a superb option at higher refinements and with a strong shielder") },
  Klee: { weapon: "The Widsith", refinement: 1, source: kqmOn("2026-10-21", "klee-quickguide", "Klee's best generalist 4-star.") },
  Lyney: { weapon: "Song of Stillness", refinement: 1, source: kqmOn("2026-10-21", "lyney-quickguide", "Song of Stillness works well with Lyney, who needs healers in his team.") },
  Mavuika: { weapon: "Serpent Spine", refinement: 1, source: kqmOn("2026-10-21", "mavuika-quickguide", "high-refinement Serpent Spine can compete against 5-star CRIT weapons.") },
  Mualani: { weapon: "Sacrificial Jade", refinement: 1, source: kqmOn("2026-10-21", "mualani-quickguide", "Sacrificial Jade offers CRIT Rate, HP%, and EM, all stats Mualani appreciates") },
  Navia: { weapon: "Serpent Spine", refinement: 5, source: kqmOn("2026-10-21", "navia-quickguide", "An excellent choice for Navia since it provides an abundance of DMG%.") },
  Mitya: { weapon: "Dawning Frost", refinement: 5, source: gbBuild("2026-11-28", "mitya", "Best F2P weapon: Dawning Frost (R5)") },
  Nefer: { weapon: "Dawning Frost", refinement: 5, source: kqmOn("2026-10-21", "nefer-quickguide", "Dawning Frost is a banner-exclusive weapon.") },
  Neuvillette: { weapon: "Sacrificial Jade", refinement: 5, source: kqmOn("2026-10-21", "neuvillette-quickguide", "Obtained from the Battle Pass, it is Neuvillette's second-best weapon.") },
  Ningguang: { weapon: "Solar Pearl", refinement: 1, source: kqmOn("2026-10-21", "ningguang-quickguide", "The most consistent 4-star option.") },
  Noelle: { weapon: "Serpent Spine", refinement: 1, source: kqmOn("2026-10-21", "noelle-quickguide", "It performs well at R1 and benefits from refinements.") },
  "Raiden Shogun": { weapon: "\"The Catch\"", refinement: 5, source: kqmOn("2026-10-21", "raiden-quickguide", "Refinement Rank 5 is worth the pain of fishing.") },
  Razor: { weapon: "Serpent Spine", refinement: 1, source: kqmOn("2026-10-21", "razor-quickguide", "Razor's best 4-star option, especially with high refinements.") },
  Sethos: { weapon: "Slingshot", refinement: 1, source: kqmOn("2026-10-21", "sethos-quickguide", "Slingshot is a powerhouse on Sethos, as it provides CRIT Rate and a huge amount of Charged Attack DMG%.") },
  "Shikanoin Heizou": { weapon: "The Widsith", refinement: 1, source: kqmOn("2026-10-21", "heizou-quickguide", "The Widsith is Heizou's best 4-star weapon.") },
  Skirk: { weapon: "Calamity of Eshu", refinement: 1, source: kqmOn("2026-10-21", "skirk-quickguide", "Eshu is an excellent free-to-play option for Skirk if she can activate the passive.") },
  Tartaglia: { weapon: "The Viridescent Hunt", refinement: 1, source: kqmOn("2026-10-21", "tartaglia-quickguide", "One of the strongest 4* options for Childe") },
  Tighnari: { weapon: "The Viridescent Hunt", refinement: 1, source: kqmOn("2026-10-21", "tighnari-quickguide", "Stat sticks; their passives offer little.") },
  "Traveler (Cryo)": { weapon: "Wolf-Fang", refinement: 1, source: `game8 Traveler (Cryo) best builds (https://game8.co/games/Genshin-Impact/archives/613906, accessed 2026-10-21): "Good generalist option from the battlepass that improves the Traveler's Elemental Skill performance."` },
  "Traveler (Hydro)": { weapon: "Wolf-Fang", refinement: 1, source: kqmOn("2026-10-21", "hydro-traveler-quickguide", "A powerful Battle Pass option with a CRIT Rate secondary stat and buffs to Hydro Traveler's Skill and Burst.") },
  Varesa: { weapon: "The Widsith", refinement: 1, source: kqmOn("2026-10-21", "varesa-quickguide", "At high refinements, this weapon performs similarly to Kagura's Verity.") },
  Vesna: { weapon: "Emberwell", refinement: 1, source: `game8 Vesna best builds (https://game8.co/games/Genshin-Impact/archives/606901, accessed 2026-10-21): "Vesna's best F2P option."` },
  Wanderer: { weapon: "The Widsith", refinement: 1, source: kqmOn("2026-10-21", "wanderer-quickguide", "he sadly doesn't benefit from the EM buff as much as other Catalyst users do.") },
  Wriothesley: { weapon: "Clash of Kings", refinement: 5, source: kqmOn("2026-10-21", "wriothesley-quickguide", "Clash of Kings is Wriothesley's best 4-star weapon") },
  Xiao: { weapon: "Deathmatch", refinement: 1, source: kqmOn("2026-10-21", "xiao-quickguide", "A Battle Pass weapon and Xiao's best 4-star option.") },
  Yanfei: { weapon: "The Widsith", refinement: 1, source: kqmOn("2026-10-21", "yanfei-quickguide", "Yanfei's strongest 4-star option, and often surpassing many of her 5-star options at high refinements.") },
  Yoimiya: { weapon: "Slingshot", refinement: 1, source: kqmOn("2026-10-21", "yoimiya-quickguide", "Slingshot is a 3-star Bow that performs better than every 4-star Bow") },
  "Yumemizuki Mizuki": { weapon: "The Widsith", refinement: 1, source: kqmOn("2026-10-21", "mizuki-quickguide", "Mizuki's best accessible option in general.") },
  Zibai: { weapon: "Harbinger of Dawn", refinement: 1, source: kqmOn("2026-10-21", "zibai-quickguide", "Her best non-5-star weapon, provided its passive CRIT Rate buff remains active.") },
  // Supports without a build (#349): the first non-5-star weapon in their KQM quick guide weapon list (accessed
  // 2026-10-24), else Favonius of their weapon type (Jessie, 2026-10-24: "most supports are fine to use fav or sac, as
  // they need the energy for their skills and bursts"). Only their passive counts, as for the carries.
  "Kaedehara Kazuha": { weapon: "Favonius Sword", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Sucrose: { weapon: "Sacrificial Fragments", refinement: 1, source: "Jessie, 2026-10-24 (#349 review): Sucrose on Sacrificial Fragments" },
  Lynette: { weapon: "Favonius Sword", refinement: 1, source: kqmOn("2026-10-24", "lynette-quickguide", "Favonius Sword") },
  Prune: { weapon: "Favonius Codex", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Xianyun: { weapon: "Favonius Codex", refinement: 1, source: kqmOn("2026-10-24", "xianyun-quickguide", "Favonius Codex") },
  Faruzan: { weapon: "Favonius Warbow", refinement: 1, source: kqmOn("2026-10-24", "faruzan-quickguide", "Favonius Warbow") },
  Bennett: { weapon: "Favonius Sword", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Chevreuse: { weapon: "Favonius Lance", refinement: 1, source: kqmOn("2026-10-24", "chevreuse-quickguide", "Favonius Lance") },
  Shenhe: { weapon: "Favonius Lance", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Mika: { weapon: "Favonius Lance", refinement: 1, source: kqmOn("2026-10-24", "mika-quickguide", "Favonius Lance") },
  "Kujou Sara": { weapon: "Favonius Warbow", refinement: 1, source: kqmOn("2026-10-24", "sara-quickguide", "Favonius Warbow") },
  Dahlia: { weapon: "Fleuve Cendre Ferryman", refinement: 1, source: kqmOn("2026-10-24", "dahlia-quickguide", "Fleuve Cendre Ferryman") },
  Valeriy: { weapon: "Finale of the Deep", refinement: 5, source: gbBuild("2026-11-16", "valeriy", "Best in slot Finale of the Deep 565 ATK 27.6% ATK R5 tested") },
  Vodyanitsa: { weapon: "Favonius Codex", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Xilonen: { weapon: "Favonius Sword", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Citlali: { weapon: "Favonius Codex", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Iansan: { weapon: "Favonius Lance", refinement: 1, source: kqmOn("2026-10-24", "iansan-quickguide", "Favonius Lance") },
  Gorou: { weapon: "Favonius Warbow", refinement: 1, source: kqmOn("2026-10-24", "gorou-quickguide", "Favonius Warbow") },
  Zhongli: { weapon: "Favonius Lance", refinement: 1, source: kqmOn("2026-10-24", "zhongli-quickguide", "Favonius Lance") },
  Nahida: { weapon: "Sacrificial Fragments", refinement: 1, source: kqmOn("2026-10-24", "nahida-quickguide", "Sacrificial Fragments") },
  Baizhu: { weapon: "Favonius Codex", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Furina: { weapon: "Favonius Sword", refinement: 1, source: kqmOn("2026-10-24", "furina-quickguide", "Favonius Sword") },
  Escoffier: { weapon: "Prospector's Drill", refinement: 1, source: kqmOn("2026-10-24", "escoffier-quickguide", "Prospector's Drill") },
  Yelan: { weapon: "Favonius Warbow", refinement: 1, source: kqmOn("2026-10-24", "yelan-quickguide", "Favonius Warbow") },
  Ineffa: { weapon: "Deathmatch", refinement: 1, source: kqmOn("2026-10-24", "ineffa-quickguide", "Deathmatch") },
  Linnea: { weapon: "Snare Hook", refinement: 1, source: "Jessie, 2026-10-24 (#349 review): Linnea on Snare Hook" },
  Albedo: { weapon: "Cinnabar Spindle", refinement: 1, source: kqmOn("2026-10-24", "albedo-quickguide", "Cinnabar Spindle") },
  Rosaria: { weapon: "Favonius Lance", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Nicole: { weapon: "Royal Grimoire", refinement: 1, source: kqmOn("2026-10-24", "nicole-quickguide", "Royal Grimoire") },
  Mona: { weapon: "Favonius Codex", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Alyosha: { weapon: "Favonius Lance", refinement: 1, source: kqmOn("2026-10-24", "alyosha-quickguide", "Favonius Lance") },
  Lauma: { weapon: "Favonius Codex", refinement: 1, source: "Jessie, 2026-10-24 (#349): Favonius for a support without a guide pick" },
  Columbina: { weapon: "Sacrificial Jade", refinement: 1, source: kqmOn("2026-10-24", "columbina-quickguide", "Sacrificial Jade") },
  Illuga: { weapon: "Dragon's Bane", refinement: 1, source: kqmOn("2026-10-24", "illuga-quickguide", "Dragon's Bane") },
  Nilou: { weapon: "The Dockhand's Assistant", refinement: 1, source: kqmOn("2026-10-24", "nilou-quickguide", "The Dockhand's Assistant") },
  // #369: the rest, by the #349 rule (the first non-5-star weapon in their KQM quick guide's weapon list, accessed
  // 2026-10-29, R1), carries without one too (Lohen, Sandrone, Varka). No quick guide: Yae Miko, the Anemo, Electro and
  // Geo Travelers, Manekin, Manekina.
  Aino: { weapon: "Favonius Greatsword", refinement: 1, source: kqmOn("2026-10-29", "aino-quickguide", "Best option for general use.") },
  Amber: { weapon: "Favonius Warbow", refinement: 1, source: kqmOn("2026-10-29", "amber-quickguide", "Ensures Amber meets her ER requirement and reduces teammates' ER needs; build CRIT Rate on Amber to reliably trigger the passive.") },
  Barbara: { weapon: "Prototype Amber", refinement: 1, source: kqmOn("2026-10-29", "barbara-quickguide", "F2P weapon that mirrors the Everlasting Moonglow.") },
  Beidou: { weapon: "Serpent Spine", refinement: 1, source: kqmOn("2026-10-29", "beidou-quickguide", "A fully stacked Serpent Spine can be Beidou's best weapon, especially at high refinements, with Bennett, or in Aggravate.") },
  Candace: { weapon: "Favonius Lance", refinement: 1, source: kqmOn("2026-10-29", "candace-quickguide", "Favonius Lance is the go-to option for Candace as it reduces ER requirements for the whole team.") },
  Charlotte: { weapon: "Prototype Amber", refinement: 1, source: kqmOn("2026-10-29", "charlotte-quickguide", "Charlotte's best weapon for healing by a large margin.") },
  Chiori: { weapon: "Cinnabar Spindle", refinement: 1, source: kqmOn("2026-10-29", "chiori-quickguide", "Cinnabar Spindle and Flute of Ezpitzal perform very similarly.") },
  Chongyun: { weapon: "Serpent Spine", refinement: 1, source: kqmOn("2026-10-29", "chongyun-quickguide", "Serpent Spine") },
  Collei: { weapon: "Favonius Warbow", refinement: 1, source: kqmOn("2026-10-29", "collei-quickguide", "One can be acquired for free by completing Mondstadt's story quest.") },
  Dehya: { weapon: "Akuoumaru", refinement: 1, source: kqmOn("2026-10-29", "dehya-quickguide", "Akuoumaru is a strong weapon with variable performance based on refinements.") },
  Diona: { weapon: "Favonius Warbow", refinement: 1, source: kqmOn("2026-10-29", "diona-quickguide", "Favonius Warbow is Diona's default weapon option.") },
  Dori: { weapon: "Favonius Greatsword", refinement: 1, source: kqmOn("2026-10-29", "dori-quickguide", "[Flexible] One of Dori's most competitive options for all of her playstyles thanks to its battery capabilities.") },
  Durin: { weapon: "Xiphos' Moonlight", refinement: 1, source: kqmOn("2026-10-29", "durin-quickguide", "Xiphos' Moonlight is a gacha-exclusive Sword that leads to higher personal DPS than Favonius Sword.") },
  Emilie: { weapon: "Deathmatch", refinement: 1, source: kqmOn("2026-10-29", "emilie-quickguide", "Emilie's best 4-star option.") },
  Fischl: { weapon: "Alley Hunter", refinement: 1, source: kqmOn("2026-10-29", "fischl-quickguide", "A strong 4-star option for off-field DPS builds due to its easily obtainable stacks.") },
  Ifa: { weapon: "The Widsith", refinement: 1, source: kqmOn("2026-10-29", "ifa-quickguide", "Best 4-star Catalyst with averaged buffs, and can outperform the lower-tier 5-star options at R5.") },
  Jahoda: { weapon: "Favonius Warbow", refinement: 1, source: kqmOn("2026-10-29", "jahoda-quickguide", "Default option due to its advantageous Energy generation passive, which helps many teammates.") },
  Jean: { weapon: "Favonius Sword", refinement: 1, source: kqmOn("2026-10-29", "jean-quickguide", "Favonius practically meets all of Jean's ER requirements while lowering the ER requirements for the rest of the team.") },
  Kachina: { weapon: "Favonius Lance", refinement: 1, source: kqmOn("2026-10-29", "kachina-quickguide", "Due to Kachina's low personal damage, the particles provided by Favonius Lance yield the most utility for her team.") },
  Kaeya: { weapon: "Moonweaver's Dawn", refinement: 1, source: kqmOn("2026-10-29", "kaeya-quickguide", "Moonweaver's Dawn is a freely obtained weapon from a Nod-Krai World Quest, and its copies are only obtained from exclusive weapon banners.") },
  Kirara: { weapon: "Favonius Sword", refinement: 1, source: kqmOn("2026-10-29", "kirara-quickguide", "Kirara's most recommended option.") },
  "Kuki Shinobu": { weapon: "The Dockhand's Assistant", refinement: 1, source: kqmOn("2026-10-29", "shinobu-quickguide", "The Dockhand's Assistant") },
  "Lan Yan": { weapon: "Thrilling Tales of Dragon Slayers", refinement: 1, source: kqmOn("2026-10-29", "lan-yan-quickguide", "(TTDS) Her best general option, providing a strong 48% ATK buff.") },
  Layla: { weapon: "The Dockhand's Assistant", refinement: 1, source: kqmOn("2026-10-29", "layla-quickguide", "The next best option for Layla's shield.") },
  Lisa: { weapon: "The Widsith", refinement: 1, source: kqmOn("2026-10-29", "lisa-quickguide", "Widsith often will be Lisa's best-in-slot 4-star weapon; it can be similar to 5-star weapons as well.") },
  Lohen: { weapon: "Deathmatch", refinement: 1, source: kqmOn("2026-10-29", "lohen-quickguide", "Deathmatch is Lohen's default 4-star option.") },
  Odette: { weapon: "Finale of the Deep", refinement: 1, source: kqmOn("2026-10-29", "odette-quickguide", "The best 4 star weapon for Odette if you can clear the BoL, and remains one of her best 4-star weapons even if BoL cannot be cleared.") },
  Ororon: { weapon: "Favonius Warbow", refinement: 1, source: kqmOn("2026-10-29", "ororon-quickguide", "Favonius Warbow reduces Ororon's and his teammates' ER requirements.") },
  Qiqi: { weapon: "Favonius Sword", refinement: 1, source: kqmOn("2026-10-29", "qiqi-quickguide", "Favonius Sword is the best option for decreasing both Qiqi's and her teammates' ER requirements.") },
  Sandrone: { weapon: "Forged by the Golden Melody", refinement: 1, source: kqmOn("2026-10-29", "sandrone-quickguide", "Forged by the Golden Melody is a Battle Pass-exclusive Claymore released in Version 7.0.") },
  "Sangonomiya Kokomi": { weapon: "Sacrificial Fragments", refinement: 1, source: kqmOn("2026-10-29", "kokomi-quickguide", "Not only does Sacrificial Fragments have an EM secondary stat, it also allows Kokomi to reposition her Bake-Kurage via extra Skill casts to maintain Hydro application.") },
  Sayu: { weapon: "Favonius Greatsword", refinement: 1, source: kqmOn("2026-10-29", "sayu-quickguide", "Although Favonius requires Sayu to build some CRIT Rate, it makes Bursting every rotation significantly more achievable and is one of her best choices for off-field Burst support.") },
  Sigewinne: { weapon: "Recurve Bow", refinement: 1, source: kqmOn("2026-10-29", "sigewinne-quickguide", "The HP% secondary stat is very useful for Sigewinne's damage and buff, even though the passive is useless.") },
  Thoma: { weapon: "Favonius Lance", refinement: 1, source: kqmOn("2026-10-29", "thoma-quickguide", "Favonius as a useful ER% main stat.") },
  "Traveler (Dendro)": { weapon: "Favonius Sword", refinement: 1, source: kqmOn("2026-10-29", "dendro-traveler-quickguide", "Generally DMC's BiS for most situations due to their massive Energy Recharge requirements across various team archetypes, even when intentionally building for personal damage.") },
  "Traveler (Pyro)": { weapon: "Favonius Sword", refinement: 1, source: kqmOn("2026-10-29", "pyro-traveler-quickguide", "Pyro Traveler's best general-use weapon, providing them with a high ER secondary stat and a useful passive to help with meeting team ER requirements 4\u2605 Sacrificial Sword At R5, Sacrificial ...") },
  Varka: { weapon: "Serpent Spine", refinement: 1, source: kqmOn("2026-10-29", "varka-quickguide", "Varka's best 4-star option.") },
  Venti: { weapon: "The Stringless", refinement: 1, source: kqmOn("2026-10-29", "venti-quickguide", "Unconditional EM stat stick that also gives a massive Skill and Burst DMG Bonus.") },
  Xiangling: { weapon: "Favonius Lance", refinement: 1, source: kqmOn("2026-10-29", "xiangling-quickguide", "Favonius Lance is a great option when Xiangling and her teammates have high ER requirements.") },
  Xingqiu: { weapon: "Favonius Sword", refinement: 1, source: kqmOn("2026-10-29", "xingqiu-quickguide", "One of Xingqiu's best 4-star weapon choices.") },
  Xinyan: { weapon: "Prototype Rancour", refinement: 1, source: kqmOn("2026-10-29", "xinyan2-quickguide", "Prototype Rancour") },
  Yaoyao: { weapon: "Dialogues of the Desert Sages", refinement: 1, source: kqmOn("2026-10-29", "yaoyao-quickguide", "Yaoyao can reliably proc the Energy passive twice per rotation with her constant healing from her Radishes and A4 Passive's healing over time.") },
  "Yun Jin": { weapon: "Footprint of the Rainbow", refinement: 1, source: kqmOn("2026-10-29", "yunjin-quickguide", "Footprint of the Rainbow is a craftable weapon and the only DEF% Polearm.") },
  // #369, no KQM quick guide: genshin-builds' first non-5-star weapon in the recommended build.
  "Yae Miko": { weapon: "Oathsworn Eye", refinement: 1, source: gbOn("2026-10-29", "yae_miko", "OFF-FIELD DPS Build weapons: Oathsworn Eye, the first non-5-star (7th)") },
  "Traveler (Anemo)": { weapon: "Sacrificial Sword", refinement: 1, source: gbOn("2026-10-29", "traveler_anemo", "ANEMO DPS Build weapons: Sacrificial Sword, the first non-5-star (4th)") },
  "Traveler (Electro)": { weapon: "Favonius Sword", refinement: 1, source: gbOn("2026-10-29", "traveler_electro", "ENERGY SUPPORT build weapons: Favonius Sword (1st)") },
  "Traveler (Geo)": { weapon: "Wolf-Fang", refinement: 1, source: gbOn("2026-10-29", "traveler_geo", "GEO DPS Build weapons: Wolf-Fang, the first non-5-star (9th)") },
};
// A benchmark weapon's level 90 (ascended) base ATK and substat (#412), for builds without one: genshin-db's
// weapon stats; the substat is a fraction (EM flat), keyed as the benchmark builds read it.
const WEAPON_SUBSTAT = {
  FIGHT_PROP_CRITICAL: "critRate",
  FIGHT_PROP_CRITICAL_HURT: "critDmg",
  FIGHT_PROP_CHARGE_EFFICIENCY: "er",
  FIGHT_PROP_ELEMENT_MASTERY: "em",
  FIGHT_PROP_ATTACK_PERCENT: "atkPct",
  FIGHT_PROP_HP_PERCENT: "hpPct",
  FIGHT_PROP_DEFENSE_PERCENT: "defPct",
  FIGHT_PROP_PHYSICAL_ADD_HURT: "physicalDmg",
};
for (const [id, b] of Object.entries(benchmarkWeapons)) {
  const w = genshindb.weapons(b.weapon);
  if (!w || w.name !== b.weapon) throw new Error(`${id}: benchmark weapon ${b.weapon} isn't in genshin-db`);
  if (Number(w.rarity) >= 5) throw new Error(`${id}: benchmark weapon ${b.weapon} is ${w.rarity}-star`);
  if (!tags.some((c) => c.id === id)) throw new Error(`${id}: a benchmark weapon for a character not in tags.json`);
  const s = w.stats(90, "+");
  const stat = WEAPON_SUBSTAT[w.mainStatType];
  if (!stat) throw new Error(`${id}: benchmark weapon ${b.weapon} has substat ${w.mainStatType}, not read`);
  b.baseAtk = Math.round(s.attack * 10) / 10;
  b.substat = { stat, value: Math.round(s.specialized * 10000) / 10000 };
}
for (const [id, options] of Object.entries(benchmarkSets)) {
  for (const b of options) if (!sets[b.set]) throw new Error(`${id}: benchmark set ${b.set} isn't in SETS`);
  if (!tags.some((c) => c.id === id)) throw new Error(`${id}: a benchmark set for a character not in tags.json`);
}

// Weapon passives on the holder's own hits (#40, #206), read from genshin-db's passive text at each refinement (R1-R5):
// `values` per refinement. A team-conditional one has `when`: energy (the value is per point of the party's combined
// max Energy, capped at `max`), teammatesSkill (another member uses their Skill), geo (a member deals Geo DMG while
// active), hpChanges (party HP goes up or down: a healer in the team). Static stats a weapon gives (Uraku's DEF) are on
// the character screen, so an imported build already has them; DMG bonuses by type aren't.
const WATATSUMI = [
  {
    kind: "dmgBonus", types: ["burst"], when: { energy: true },
    re: /combined maximum Energy capacity, the Elemental Burst DMG of the character equipping this weapon is increased by ([\d.]+)%/,
    max: /A maximum of ([\d.]+)% increased Elemental Burst DMG/,
  },
];
const WIDSITH_UPTIME = /a random theme song for (\d+)s\. This can only occur once every (\d+)s/;
const MILLENNIAL = /for (\d+)s\. "Millennial Movement: [^"]+" increases [^.]+\. Once this effect is triggered, you will not gain Sigils of \w+ for (\d+)s/;
const WEAPONS = {
  Akuoumaru: WATATSUMI,
  "Mouun's Moon": WATATSUMI,
  "Wavebreaker's Fin": WATATSUMI,
  "Mountain-Bracing Bolt": [
    { kind: "dmgBonus", types: ["skill"], re: /and increases Elemental Skill DMG by ([\d.]+)%/ },
    { kind: "dmgBonus", types: ["skill"], when: { teammatesSkill: true }, re: /Elemental Skill DMG will also increase by ([\d.]+)% for/ },
  ],
  "Uraku Misugiri": [
    { kind: "dmgBonus", types: ["normal"], re: /Normal Attack DMG is increased by ([\d.]+)%/ },
    { kind: "dmgBonus", types: ["skill"], re: /Elemental Skill DMG is increased by ([\d.]+)%/ },
    // "the aforementioned effects increase by 100%": the same values again.
    { kind: "dmgBonus", types: ["normal"], when: { geo: true }, re: /Normal Attack DMG is increased by ([\d.]+)%(?=.*increase by 100%)/ },
    { kind: "dmgBonus", types: ["skill"], when: { geo: true }, re: /Elemental Skill DMG is increased by ([\d.]+)%(?=.*increase by 100%)/ },
  ],
  "Splendor of Tranquil Waters": [
    // Each "for 6s. Max N stacks", taken at full stacks while the team's HP keeps changing (estimate).
    { kind: "dmgBonus", types: ["skill"], when: { hpChanges: true }, re: /Elemental Skill DMG dealt will be increased by ([\d.]+)% for 6s/, stacks: /for 6s\. Max (\d+) stacks/ },
    { kind: "hpPct", when: { hpChanges: true }, re: /Max HP will be increased by ([\d.]+)% for 6s/, stacks: /Max HP will be increased by [\d.]+% for 6s\. Max (\d+) stacks/ },
  ],
  // More passives on the holder's own damage (#206): DMG bonus by hit type (no `types`: every hit), atkPct (of base
  // ATK), atkFromEm (of the holder's EM). Only what the character screen doesn't show: the static ATK%, HP%, CRIT and
  // "All Elemental DMG Bonus" parts (Haran's, Calamity Queller's 12%) are in an import's final stats. Conditions:
  // teammatesSkill, hpChanges (as above, or the holder's HP drain: kit.json holderStates), bondOfLife (their kit gives
  // them a Bond of Life), aura (a member applies one of these elements), reactions (the team triggers one). Stacks
  // gained by the holder's own hits or casts (a Skill, Normal Attacks) are taken as full (estimate, `full`).
  "Haran Geppaku Futsu": [
    { kind: "dmgBonus", types: ["normal"], when: { teammatesSkill: true }, re: /each stack of Wavespike consumed will increase Normal Attack DMG by ([\d.]+)%/, stacks: /Max (\d+) stacks/ },
  ],
  "Kagura's Verity": [
    { kind: "dmgBonus", types: ["skill"], full: true, re: /increasing the wielding character's Elemental Skill DMG by ([\d.]+)%/, stacks: /Max (\d+) stacks/ },
    { kind: "dmgBonus", full: true, re: /gain a ([\d.]+)% All Elemental DMG Bonus when they possess 3 stacks/ },
  ],
  "Calamity Queller": [
    // On-field: its off-field doubling is left out.
    { kind: "atkPct", full: true, re: /causing ATK to increase by ([\d.]+)% per second/, stacks: /maximum of (\d+) stacks/ },
  ],
  "Tome of the Eternal Flow": [
    { kind: "dmgBonus", types: ["charged"], when: { hpChanges: true }, re: /Charged Attack DMG will be increased by ([\d.]+)% for 4s/, stacks: /Max (\d+) stacks/ },
  ],
  "Crimson Moon's Semblance": [
    // The second part needs a Bond of Life of 30% Max HP or more (Arlecchino's Masque; estimate for other holders).
    { kind: "dmgBonus", when: { bondOfLife: true }, re: /when the equipping character has a Bond of Life, they gain a ([\d.]+)% DMG Bonus/ },
    { kind: "dmgBonus", when: { bondOfLife: true }, re: /then gain an additional ([\d.]+)% DMG Bonus/ },
  ],
  Absolution: [
    { kind: "dmgBonus", when: { bondOfLife: true }, re: /increases the DMG the equipping character deals by ([\d.]+)% for 6s/, stacks: /Max (\d+) stacks/ },
  ],
  "Thundering Pulse": [
    { kind: "dmgBonus", types: ["normal"], full: true, re: /Thunder Emblem increases Normal Attack DMG by [\d.]+\/[\d.]+\/([\d.]+)%/ },
  ],
  "Aqua Simulacra": [{ kind: "dmgBonus", re: /the DMG dealt by the wielder of this weapon is increased by ([\d.]+)%/ }],
  "Polar Star": [
    { kind: "dmgBonus", types: ["skill", "burst"], re: /Elemental Skill and Elemental Burst DMG increased by ([\d.]+)%/ },
    { kind: "atkPct", full: true, re: /ATK is increased by [\d.]+\/[\d.]+\/[\d.]+\/([\d.]+)%/ },
  ],
  '"The Catch"': [{ kind: "dmgBonus", types: ["burst"], re: /Increases Elemental Burst DMG by ([\d.]+)%/ }], // its Burst CRIT Rate: left out
  Rust: [
    { kind: "dmgBonus", types: ["normal"], re: /Increases Normal Attack DMG by ([\d.]+)%/ },
    { kind: "dmgBonus", types: ["charged"], negative: true, re: /decreases Charged Attack DMG by ([\d.]+)%/ },
  ],
  Hamayumi: [
    // Doubled at full Energy: left out.
    { kind: "dmgBonus", types: ["normal"], re: /Increases Normal Attack DMG by ([\d.]+)%/ },
    { kind: "dmgBonus", types: ["charged"], re: /and Charged Attack DMG by ([\d.]+)%/ },
  ],
  "Kitain Cross Spear": [{ kind: "dmgBonus", types: ["skill"], re: /Increases Elemental Skill DMG by ([\d.]+)%/ }],
  "Wolf-Fang": [{ kind: "dmgBonus", types: ["skill", "burst"], re: /DMG dealt by Elemental Skill and Elemental Burst is increased by ([\d.]+)%/ }],
  "Dragon's Bane": [{ kind: "dmgBonus", when: { aura: ["Hydro", "Pyro"] }, re: /affected by Hydro or Pyro by ([\d.]+)%/ }],
  "Lion's Roar": [{ kind: "dmgBonus", when: { aura: ["Pyro", "Electro"] }, re: /affected by Pyro or Electro by ([\d.]+)%/ }],
  Rainslasher: [{ kind: "dmgBonus", when: { aura: ["Hydro", "Electro"] }, re: /affected by Hydro or Electro by ([\d.]+)%/ }],
  "Iron Sting": [{ kind: "dmgBonus", full: true, re: /increases all DMG by ([\d.]+)% for 6s/, stacks: /Max (\d+) stacks/ }],
  "Fang of the Mountain King": [
    // Full stacks with a Burning or Burgeon in the team (3 stacks a trigger); its Skill-hit stacks alone: left out.
    { kind: "dmgBonus", types: ["skill", "burst"], when: { reactions: ["burning", "burgeon"] }, re: /Elemental Skill and Burst DMG is increased by ([\d.]+)% for 6s/, stacks: /Max (\d+) stacks/ },
  ],
  "Staff of the Scarlet Sands": [
    { kind: "atkFromEm", full: true, re: /gain ([\d.]+)% of their Elemental Mastery as bonus ATK\. Max/, stacks: /Max (\d+) stacks/ },
  ],
  "Primordial Jade Winged-Spear": [
    { kind: "atkPct", full: true, re: /On hit, increases ATK by ([\d.]+)% for 6s/, stacks: /Max (\d+) stacks/ },
    { kind: "dmgBonus", full: true, re: /While in possession of the maximum possible stacks, DMG dealt is increased by ([\d.]+)%/ },
  ],
  "Lumidouce Elegy": [
    { kind: "dmgBonus", when: { reactions: ["burning"] }, re: /the DMG dealt is increased by ([\d.]+)%/, stacks: /max (\d+) stacks/ },
  ],
  "Fruitful Hook": [
    { kind: "dmgBonus", types: ["normal", "charged", "plunge"], full: true, re: /Normal, Charged, and Plunging Attack DMG increased by ([\d.]+)% for 10s/ },
  ],
  // Zibai Premium's weapons (#306). New kinds: critRate, em (flat). Conditions: hpKept (a teammate heals or shields the
  // holder and nothing drains their HP: holderStates), holderReacts (the holder triggers one of the team's reactions),
  // ascendantGleam (two Moonsign members). `uptime`: a share of the time read from the text, over `songs` outcomes.
  // "When HP is above 90%": KQM Illuga quick guide (keqingmains.com/q/illuga-quickguide, accessed 2026-10-21): "a
  // shielder usually prevents Zibai's HP from decreasing, which allows her to make full use of R5 Harbinger of Dawn";
  // KQM Linnea quick guide: "If your team requires consistent healing to maintain passives (like Harbinger of Dawn)".
  "Harbinger of Dawn": [{ kind: "critRate", when: { hpKept: true }, re: /When HP is above 90%, increases CRIT Rate by ([\d.]+)%/ }],
  // "Upon causing an Elemental Reaction ... can be triggered even if the equipping character is off-field" (Linnea's
  // Lunar-Crystallize hits; KQM Linnea quick guide: "a passive that increases EM after triggering an Elemental
  // Reaction"): its 12s taken as kept up (estimate).
  "Snare Hook": [
    { kind: "em", flat: true, when: { holderReacts: true }, re: /Upon causing an Elemental Reaction, increases Elemental Mastery by ([\d.]+) for 12s/ },
    { kind: "em", flat: true, when: { holderReacts: true, ascendantGleam: true }, re: /Elemental Mastery from this effect is further increased by ([\d.]+)/ },
  ],
  // "When the character takes the field, they will gain a random theme song for 10s. This can only occur once every
  // 30s": each of the 3 songs a third of the time, up 10s of every 30s (the holder taken as taking the field at least
  // once every 30s: estimate). Recitative's ATK is of base ATK; Aria's "all Elemental DMG" doesn't reach Lunar hits.
  // KQM Columbina quick guide (accessed 2026-10-21): "While the ATK% buff is useless, Columbina can use the other 2 buffs".
  "The Widsith": [
    { kind: "atkPct", uptime: WIDSITH_UPTIME, songs: 3, re: /Recitative: ATK is increased by ([\d.]+)%/ },
    { kind: "dmgBonus", uptime: WIDSITH_UPTIME, songs: 3, re: /Aria: Increases all Elemental DMG by ([\d.]+)%/ },
    { kind: "em", flat: true, uptime: WIDSITH_UPTIME, songs: 3, re: /Interlude: Elemental Mastery is increased by ([\d.]+)/ },
  ],
  // Support weapons' party effects as stats in damage (#206, kit.ts partyGearStats); `scope` as for SETS: party, others
  // (every member but the holder), active (the on-field carry, not the holder). "Millennial Movement" buffs of the same
  // type don't stack (`group`); each is up 12s, then no Sigils for 20s: 12s of every 20s, the Sigils taken as quick to
  // gather (estimate).
  "Elegy for the End": [
    { kind: "atkPct", party: true, scope: "party", group: "Millennial Movement", uptime: MILLENNIAL, songs: 1, re: /"Millennial Movement: Farewell Song" increases Elemental Mastery by \d+ and increases ATK by ([\d.]+)%/ },
  ],
  "Freedom-Sworn": [
    { kind: "atkPct", party: true, scope: "party", group: "Millennial Movement", uptime: MILLENNIAL, songs: 1, when: { holderReacts: true }, re: /Plunging Attack DMG by [\d.]+% and increases ATK by ([\d.]+)%/ },
    { kind: "dmgBonus", party: true, scope: "party", group: "Millennial Movement", types: ["normal", "charged", "plunge"], uptime: MILLENNIAL, songs: 1, when: { holderReacts: true }, re: /increases Normal, Charged and Plunging Attack DMG by ([\d.]+)%/ },
  ],
  "Song of Broken Pines": [
    { kind: "atkPct", party: true, scope: "party", group: "Millennial Movement", uptime: MILLENNIAL, songs: 1, re: /increases Normal ATK SPD by [\d.]+% and increases ATK by ([\d.]+)%/ },
  ],
  // "the new character taking the field": the carry the holder swaps to, 10s of every 20s.
  "Thrilling Tales of Dragon Slayers": [
    { kind: "atkPct", party: true, scope: "active", uptime: /ATK increased by [\d.]+% for (\d+)s\. This effect can only occur once every (\d+)s/, songs: 1, re: /the new character taking the field has their ATK increased by ([\d.]+)%/ },
  ],
  // The Leaf goes to whoever picks it up: the on-field carry, 12s of every 20s, after the holder's Dendro reaction.
  Moonpiercer: [
    { kind: "atkPct", party: true, scope: "active", uptime: /grant the character [\d.]+% ATK for (\d+)s\. Only 1 Leaf can be generated this way every (\d+)s/, songs: 1, when: { holderReacts: true }, re: /When picked up, the Leaf will grant the character ([\d.]+)% ATK/ },
  ],
  // "The equipping character will gain 24% of their Elemental Mastery as bonus ATK for 12s, with nearby party members
  // gaining 30% of this buff", every 10s: always up. Flat ATK from the holder's EM.
  "Makhaira Aquamarine": [{ kind: "atkFromHolderEm", party: true, scope: "others", ofShare: /nearby party members gaining (\d+)% of this buff/, re: /gain ([\d.]+)% of their Elemental Mastery as bonus ATK/ }],
  "Wandering Evenstar": [{ kind: "atkFromHolderEm", party: true, scope: "others", ofShare: /nearby party members gaining (\d+)% of this buff/, re: /gain ([\d.]+)% of their Elemental Mastery as bonus ATK/ }],
  // At 2 Ode to Flowers stacks (the holder's Normal or Plunging Attacks: kept up, estimate): 8% per 1,000 DEF, capped.
  "Peak Patrol Song": [
    { kind: "dmgBonusPerDef", party: true, scope: "party", re: /All Elemental DMG Bonus by ([\d.]+)% for every 1,000 DEF/, max: /up to a maximum of ([\d.]+)%/ },
  ],
  // "nearby party members of an Elemental Type involved in the elemental reaction" of the holder's.
  "Hakushin Ring": [{ kind: "dmgBonus", party: true, scope: "party", when: { reactionElements: true }, re: /receive a ([\d.]+)% Elemental DMG Bonus for their element/ }],
  // With Moondrifts (Lunar-Crystallize) "all other nearby party members": Geo DMG (its Lunar-Crystallize part is Reaction
  // Bonus, still effects.json points).
  "Golden Frostbound Oath": [
    { kind: "dmgBonus", party: true, scope: "others", elements: ["Geo"], when: { reactions: ["lunar-crystallize"] }, re: /Frost Fae's Mischief effect: Geo DMG dealt increases by ([\d.]+)%/ },
  ],
  // Benchmark carries' guide weapons (#206, benchmarkWeapons below): their holder passives. Kept up where the carry's
  // rotation does what they need (`full`: estimate). Left out: Calamity of Eshu's and "The Catch"'s CRIT Rate (only
  // on some hit types), Finale of the Deep's flat ATK from a cleared Bond of Life, Emberwell's Stellar reaction DMG.
  Deathmatch: [{ kind: "atkPct", re: /If there are fewer than 2 opponents nearby, ATK is increased by ([\d.]+)%/ }], // one opponent
  // "lasts 6s and can trigger once every 12s", "extended by 6s if the equipping character hits an opponent with a
  // Charged Attack": up throughout with a Charged Attack in each window (estimate).
  "Clash of Kings": [
    { kind: "atkPct", full: true, re: /increases their ATK by ([\d.]+)% and their Elemental Mastery/ },
    { kind: "em", flat: true, full: true, re: /and their Elemental Mastery by ([\d.]+)\. This effect lasts/ },
  ],
  // "will be reduced by 1 stack when the character takes DMG": full stacks taken as kept (estimate; KQM: "with a strong shielder").
  "Serpent Spine": [{ kind: "dmgBonus", full: true, re: /they will deal ([\d.]+)% more DMG/, stacks: /maximum of (\d+) stacks/ }],
  "Calamity of Eshu": [{ kind: "dmgBonus", types: ["normal", "charged"], when: { shielded: true }, re: /DMG dealt by Normal and Charged Attacks is increased by ([\d.]+)%/ }],
  "Dawning Frost": [
    { kind: "em", flat: true, full: true, re: /after a Charged Attack hits an opponent, Elemental Mastery is increased by ([\d.]+)/ },
    { kind: "em", flat: true, full: true, re: /after an Elemental Skill hits an opponent, Elemental Mastery is increased by ([\d.]+)/ },
  ],
  "The Black Sword": [{ kind: "dmgBonus", types: ["normal", "charged"], re: /Increases DMG dealt by Normal and Charged Attacks by ([\d.]+)%/ }],
  "Finale of the Deep": [{ kind: "atkPct", full: true, re: /When using an Elemental Skill, ATK will be increased by ([\d.]+)%/ }],
  "Song of Stillness": [{ kind: "dmgBonus", when: { healed: true }, re: /they will deal ([\d.]+)% more DMG for 8s/ }],
  // Normal Attacks and Skill/Burst hits each turn on the other's bonus: both kept up in a mixed rotation (estimate).
  "Solar Pearl": [
    { kind: "dmgBonus", types: ["skill", "burst"], full: true, re: /Normal Attack hits increase Elemental Skill and Elemental Burst DMG by ([\d.]+)%/ },
    { kind: "dmgBonus", types: ["normal"], full: true, re: /Elemental Burst hits increase Normal Attack DMG by ([\d.]+)%/ },
  ],
  // "hits a target within 0.3s of being fired": close range (KQM's Yoimiya and Sethos picks; estimate).
  Slingshot: [{ kind: "dmgBonus", types: ["normal", "charged"], full: true, re: /within 0\.3s of being fired, increases DMG by ([\d.]+)%/ }],
  "Prototype Crescent": [{ kind: "atkPct", full: true, re: /Charged Attack hits on weak points increase Movement SPD by [\d.]+% and ATK by ([\d.]+)%/ }],
  "Ballad of the Fjords": [{ kind: "em", flat: true, when: { elementTypes: 3 }, re: /Elemental Mastery will be increased by ([\d.]+)/ }],
  "Flower-Wreathed Feathers": [{ kind: "dmgBonus", types: ["charged"], full: true, re: /the DMG dealt by Charged Attacks increases by ([\d.]+)% every/, stacks: /stack up to (\d+) times/ }],
  "Tidal Shadow": [{ kind: "atkPct", when: { healed: true }, re: /After the wielder is healed, ATK will be increased by ([\d.]+)%/ }],
  Emberwell: [{ kind: "atkPct", when: { holderReacts: true }, re: /Triggering an Elemental Reaction increases the equipping character's ATK by ([\d.]+)%/ }],
  '"The Catch"': [{ kind: "dmgBonus", types: ["burst"], re: /Increases Elemental Burst DMG by ([\d.]+)%/ }],
  "Crane's Echoing Call": [{ kind: "dmgBonus", party: true, scope: "party", types: ["plunge"], re: /all nearby party members' Plunging Attacks will deal ([\d.]+)% increased DMG/ }],
  // #385: the benchmark weapons and Jessie's built characters' weapons that had no entry. Passives with no damage
  // effect (Energy, ER, a Skill cooldown reset, healing, slimes) are accounted for with none. Left out for a hit kind
  // of their own: The Viridescent Hunt's Cyclone, Sword of Narzissenkreuz's energy blast, Skyward Atlas' clouds,
  // Luxurious Sea-Lord's tuna, Skyward Blade's extra DMG; Fleuve Cendre Ferryman's Skill CRIT Rate (by hit type);
  // Sapwood Blade's Leaf (EM for whoever picks it up).
  "Favonius Sword": [],
  "Favonius Lance": [],
  "Favonius Warbow": [],
  "Favonius Codex": [],
  "Favonius Greatsword": [],
  "Sacrificial Sword": [],
  "Sacrificial Bow": [],
  "Sacrificial Greatsword": [],
  "Sacrificial Fragments": [],
  "Prototype Amber": [],
  "Recurve Bow": [],
  "Oathsworn Eye": [],
  "Xiphos' Moonlight": [],
  "Dialogues of the Desert Sages": [],
  "Amenoma Kageuchi": [],
  "Black Tassel": [],
  "The Stringless": [{ kind: "dmgBonus", types: ["skill", "burst"], re: /Increases Elemental Skill and Elemental Burst DMG by ([\d.]+)%/ }],
  "White Tassel": [{ kind: "dmgBonus", types: ["normal"], re: /Increases Normal Attack DMG by ([\d.]+)%/ }],
  "Luxurious Sea-Lord": [{ kind: "dmgBonus", types: ["burst"], re: /Increases Elemental Burst DMG by ([\d.]+)%/ }],
  "Moonweaver's Dawn": [
    { kind: "dmgBonus", types: ["burst"], re: /Increases Elemental Burst DMG by ([\d.]+)%/ },
    // The 60-Energy step; a 40-cost Burst's larger one is left out (no 40-cost holder yet).
    { kind: "dmgBonus", types: ["burst"], when: { burstCostAtMost: 60 }, re: /increased by an additional ([\d.]+)%\/[\d.]+%/ },
  ],
  "Ibis Piercer": [{ kind: "em", flat: true, full: true, re: /Elemental Mastery will increase by (\d+)/, stacks: /Max (\d+) stacks/ }],
  "Etherlight Spindlelute": [{ kind: "em", flat: true, full: true, re: /Elemental Mastery is increased by (\d+)/ }],
  "Footprint of the Rainbow": [{ kind: "defPct", full: true, re: /Using an Elemental Skill increases DEF by ([\d.]+)%/ }],
  "Prototype Rancour": [
    { kind: "atkPct", full: true, re: /increase ATK and DEF by ([\d.]+)%/, stacks: /Max (\d+) stacks/ },
    { kind: "defPct", full: true, re: /increase ATK and DEF by ([\d.]+)%/, stacks: /Max (\d+) stacks/ },
  ],
  "Cinnabar Spindle": [
    // "no more than once every 1.5s": every Skill hit (estimate; Albedo's Transient Blossoms come every 2s).
    { kind: "flatFromDef", types: ["skill"], full: true, re: /Elemental Skill DMG is increased by ([\d.]+)% of DEF/ },
  ],
  "Sacrificial Jade": [
    { kind: "hpPct", when: { offField: true }, re: /Max HP will be increased by ([\d.]+)%/ },
    { kind: "em", flat: true, when: { offField: true }, re: /Elemental Mastery will be increased by (\d+)/ },
  ],
  "Alley Hunter": [{ kind: "dmgBonus", when: { offField: true }, re: /every second up to a max of ([\d.]+)%/ }],
  // "When the wielder is healed or heals others ... up to a maximum of 3 Symbols", spent on the next Skill or Burst:
  // full while the team's HP keeps changing (estimate).
  "The Dockhand's Assistant": [{ kind: "em", flat: true, full: true, when: { hpChanges: true }, re: /For each Symbol consumed, gain (\d+) Elemental Mastery/, stacks: /up to a maximum of (\d+) Symbols/ }],
  "Prospector's Drill": [
    { kind: "atkPct", full: true, when: { hpChanges: true }, re: /For each Symbol consumed, gain ([\d.]+)% ATK/, stacks: /up to a maximum of (\d+) Symbols/ },
    { kind: "dmgBonus", full: true, when: { hpChanges: true }, re: /ATK and ([\d.]+)% All Elemental DMG Bonus/, stacks: /up to a maximum of (\d+) Symbols/ },
  ],
  "Flowing Purity": [
    { kind: "dmgBonus", full: true, re: /All Elemental DMG Bonus will be increased by ([\d.]+)% for 15s/ },
    // The Bond of Life it grants, cleared by healing: its cap with a healer in the team (estimate).
    { kind: "dmgBonus", full: true, when: { hpChanges: true }, re: /up to a maximum of ([\d.]+)%/ },
  ],
  // "A CRIT Hit removes all stacks": about one stack on average at a carry's crit rate (estimate).
  "Royal Grimoire": [{ kind: "critRate", full: true, re: /increases CRIT Rate by ([\d.]+)%/ }],
  // "Every 10s ... in the following order: ATK > Elemental Mastery > Stellar Glimmer reaction DMG. Each ... lasts 10s":
  // each a third of the time (its extra Stellar Glimmer instance left out).
  "Forged by the Golden Melody": [
    { kind: "atkPct", uptime: /(?=.*lasts (\d+)s)Every (\d+)s/, songs: 3, re: /\+([\d.]+)% ATK/ },
    { kind: "em", flat: true, uptime: /(?=.*lasts (\d+)s)Every (\d+)s/, songs: 3, re: /\+(\d+) Elemental Mastery/ },
    { kind: "reactionBonus", reactions: ["stellar-conduct", "stellar-swirl"], uptime: /(?=.*lasts (\d+)s)Every (\d+)s/, songs: 3, re: /\+([\d.]+)% Stellar Glimmer reaction DMG/ },
  ],
  "Prospector's Shovel": [
    { kind: "reactionBonus", reactions: ["electrocharged"], re: /Electro-Charged DMG is increased by ([\d.]+)%/ },
    { kind: "reactionBonus", reactions: ["lunar-charged"], re: /and Lunar-Charged DMG is increased by ([\d.]+)%/ },
    { kind: "reactionBonus", reactions: ["lunar-charged"], when: { ascendantGleam: true }, re: /Lunar-Charged DMG is increased by an additional ([\d.]+)%/ },
  ],
  "Blackmarrow Lantern": [
    { kind: "reactionBonus", reactions: ["bloom"], re: /Bloom DMG is increased by ([\d.]+)%, and/ },
    { kind: "reactionBonus", reactions: ["lunar-bloom"], re: /and Lunar-Bloom DMG is increased by ([\d.]+)%/ },
    { kind: "reactionBonus", reactions: ["lunar-bloom"], when: { ascendantGleam: true }, re: /Lunar-Bloom DMG is increased by an additional ([\d.]+)%/ },
  ],
};
const weapons = {};
for (const [name, specs] of Object.entries(WEAPONS)) {
  const w = genshindb.weapons(name);
  if (!w || w.name !== name) throw new Error(`${name}: no such weapon in genshin-db`);
  const texts = [w.r1, w.r2, w.r3, w.r4, w.r5].map((r) => r.description.replace(/\s+/g, " "));
  const read = (re, text) => {
    const m = text.match(re);
    if (!m) throw new Error(`${name}: pattern ${re} not found in its passive text: ${text}`);
    return Number(m[1]);
  };
  weapons[name] = specs.map((s) => {
    const stacks = s.stacks ? read(s.stacks, texts[0]) : 1;
    // `uptime` (#306): seconds up over seconds between triggers, split over `songs` outcomes (The Widsith).
    const up = s.uptime ? texts[0].match(s.uptime) : null;
    if (s.uptime && !up) throw new Error(`${name}: uptime pattern ${s.uptime} not found in its passive text: ${texts[0]}`);
    const share = up ? Number(up[1]) / Number(up[2]) / s.songs : 1;
    // `ofShare`: the party gets that share of the holder's own buff (Makhaira's 30%).
    const of = (t) => (s.ofShare ? read(s.ofShare, t) / 100 : 1);
    return {
      kind: s.kind,
      ...(s.types ? { types: s.types } : {}),
      values: texts.map((t) => round((read(s.re, t) / (s.flat ? 1 : 100)) * stacks * share * of(t) * (s.negative ? -1 : 1))),
      ...(s.max ? { max: texts.map((t) => round(read(s.max, t) / 100)) } : {}),
      ...(s.party ? { party: true, scope: s.scope } : {}),
      ...(s.group ? { group: s.group } : {}),
      ...(s.elements ? { elements: s.elements } : {}),
      ...(s.reactions ? { reactions: s.reactions } : {}),
      ...(s.when ? { when: s.when } : {}),
      source: `R1: "${texts[0].match(s.re)[0]}"${stacks > 1 ? ` x${stacks} stacks` : ""}${s.full ? " (taken at full stacks / up throughout: estimate)" : ""}${up ? ` x ${up[1]}s/${up[2]}s / ${s.songs} songs (estimate)` : ""}`,
    };
  });
}

// Level 90 base HP/ATK/DEF (character only), for a sub-DPS's benchmark build when the player has none (#158), and the
// level 90 ascension stat (#166: genshin-db substatType and its value; EM is flat, the rest are fractions).
// genshin-db matches names loosely, so the name is checked; the Traveler's base stats are Lumine's.
function baseStatsOf(id) {
  const db = genshindb.characters(id.startsWith("Traveler (") ? "Lumine" : id);
  if (!db || (db.name !== id && !id.startsWith("Traveler ("))) return null;
  const s = db.stats(90);
  const ascension = { stat: db.substatType, value: Math.round(s.specialized * 10000) / 10000 };
  return { hp: Math.round(s.hp), atk: Math.round(s.attack), def: Math.round(s.defense), ascension };
}

// Their own stats off field from a passive (#482), read from its text:
//   emFromAtk: { re, max } EM from a share of their own ATK, capped (Cryo Traveler's passive 2)
const OWN_STATS = {
  // "The Traveler's Elemental Mastery is increased by 8% of their ATK. Up to 160 Elemental Mastery can be gained"
  "Traveler (Cryo)": [{ kind: "emFromAtk", from: "passive2", re: /increased by (\d+)% of their ATK/, max: /Up to (\d+) Elemental Mastery/ }],
};
const ownStatsOf = (id) =>
  OWN_STATS[id]?.map((b) => {
    const text = genshindb.talents(id)[b.from].description.replace(/\s+/g, " ");
    const read = (re) => {
      const m = text.match(re);
      if (!m) throw new Error(`${id}: pattern ${re} not found in ${b.from}`);
      return Number(m[1]);
    };
    return { kind: b.kind, value: read(b.re) / 100, max: read(b.max) };
  });
const subDps = {};
for (const [id, spec] of Object.entries(SUBDPS)) {
  subDps[id] = { base: baseStatsOf(id), ...readSubDps(id, spec) };
  if (lunarBase[id]?.reactions.some((r) => r.startsWith("lunar-"))) subDps[id].lunarBaseBonus = lunarBase[id];
  if (OWN_STATS[id]) subDps[id].ownStats = ownStatsOf(id);
}
for (const id of Object.keys(OWN_STATS)) if (!subDps[id]) throw new Error(`${id}: OWN_STATS needs a sub-DPS entry`);

// Every Stellar member needs a STELLAR entry, so a new one (or new Radiance text) can't be missed.
const stellar = {};
for (const c of tags.filter((c) => (c.families ?? []).includes("stellar"))) {
  if (!STELLAR[c.id]) throw new Error(`${c.id} is Stellar in tags.json but has no STELLAR entry`);
  stellar[c.id] = readStellar(c.id, STELLAR[c.id]);
}

// Shields and heals (#177). Each healer/shielder's effects that keep the team up: a shield, or healing over time.
// Scored by coverage: the share of the rotation an effect is up, duration / cooldown (capped at 1), both from the
// talent tables; a character's effects combine as 1 - product(1 - uptime). Sizes (absorption, healing per tick) are
// kept for review and a later size check; they aren't scored yet (Jessie's call, #177).
//   talent, value: the table row with the size; duration: a table label, a number, or { from, re } in the text;
//   cd: a table label (of `talent`, or { talent, label }); paws: Diona's Hold fires this many Icy Paws, each adds
//   the "per Paw" duration; from + re (instead of talent + value): a passive's sentence with the size
//   missing: no duration or cooldown to read; the scorer then counts the member as covering the rotation, as the
//   flat healer/shielder tag did
// Instant heals (Barbara's and Jean's Burst, Baizhu's Skill) top HP up once; they add no coverage and are left out.
//   every / ticks (heals, #351): seconds between heals, or heals per cast (spread over the duration), from the wiki's
//   talent notes; without either, one heal a second (estimate: Jahoda, Linnea, Vodyanitsa, Kokomi's Burst). targets:
//   "party" when each heal reaches every party member, else the active character only. Used by the healing sets.
const SUSTAIN = {
  // #418: Tugarin "will quickly move close to an opponent and maul them every 2s" for his Burst's Duration (kit text),
  // and passive 1 heals the active character each time; gcsim alyosha/burst.go and asc.go (read 2026-12-11): a field
  // tick every 118 frames over 14s, Tugarin's attack 39 frames after each, healing at 120% ATK.
  Alyosha: [{ kind: "heal", every: 2, from: "passive1", re: /restore HP to nearby active characters at (\d+)% of Alyosha's ATK/, duration: { talent: "burst", label: "Duration" }, cd: { talent: "burst", label: "CD" } }],
  Baizhu: [{ kind: "shield", talent: "burst", value: "Seamless Shield DMG Absorption", duration: "Pulsing Clarity Duration", cd: "CD" }],
  // wiki: "ticks once on Barbara herself upon activation then every 5 seconds for 4 heals in total".
  Barbara: [{ kind: "heal", talent: "skill", value: "Continuous Regeneration", duration: "Duration", cd: "CD", ticks: 4 }],
  // Mitigation (#418): Stormbreaker's Thunderbeast's Targe, "DMG Reduction" for its Duration, which "persists when
  // changing to another character in the team and continue[s] to affect the active character" (wiki Stormbreaker,
  // fetched 2026-10-31). Her Hold shield only lasts while she holds her Skill ("can be held for up to 3s", wiki
  // Tidecaller), so it never covers the carry and isn't counted; Candace's and Yun Jin's are the same, so they are no
  // longer shielders (Jessie, 2026-10-31).
  Beidou: [{ kind: "mitigation", talent: "burst", value: "DMG Reduction", duration: "Duration", cd: "CD" }],
  // wiki: "first activates 1s after casting and every second afterwards for a total of 12 activations".
  Bennett: [{ kind: "heal", talent: "burst", value: "Continuous Regeneration Per Sec", duration: "Duration", cd: "CD", every: 1 }],
  // Newsflash Field Duration is the field's own; the wiki gives no longer duration for Kamera's regeneration.
  // wiki: "Newsflash Field's DMG and healing effects activate a total of 8 times".
  Charlotte: [{ kind: "heal", talent: "burst", value: "Kamera Continuous Regeneration", duration: "Newsflash Field Duration", cd: "CD", ticks: 8 }],
  // wiki: "first activates 2s after casting and every 2s afterwards for a total of 6 activations".
  Chevreuse: [{ kind: "heal", talent: "skill", value: "HP Regeneration Over Time", duration: "Healing Duration", cd: "CD", every: 2 }],
  Citlali: [{ kind: "shield", talent: "skill", value: "Shield DMG Absorption", duration: "Shield Duration", cd: "CD" }],
  Dahlia: [{ kind: "shield", talent: "burst", value: "Shield of Sacred Favor DMG Absorption", duration: "Favonian Favor Duration", cd: "CD" }],
  Diona: [
    { kind: "shield", talent: "skill", value: "Base Shield DMG Absorption", duration: "Duration", paws: 5, cd: "Hold CD" },
    // wiki: Drunken Mist "first activates 2s after casting and every 2s afterwards for a total of 6 activations".
    { kind: "heal", talent: "burst", value: "HP Regeneration Over Time", duration: "Duration", cd: "CD", every: 2 },
  ],
  // Mitigation (#113): the share of the DMG taken it takes away. Dehya's Fiery Sanctum moves it into Redmane's Blood
  // (up to 200% of her Max HP stored, well above one Abyss hit, so not a limit here).
  Dehya: [{ kind: "mitigation", talent: "skill", value: "Mitigation", duration: "Field Duration", cd: "CD" }],
  // wiki: "The Healing and Energy restoration effects occur every 2 seconds".
  Dori: [{ kind: "heal", talent: "burst", value: "Continuous Healing", duration: "Duration", cd: "CD", every: 2 }],
  Escoffier: [{ kind: "heal", every: 1, from: "passive1", re: /Rehab Diet effect for (\d+)s: Restores HP for nearby active characters every 1s based on ([\d.]+)% of Escoffier's ATK/, cd: { talent: "burst", label: "CD" } }],
  // wiki: "The Singer of Many Waters will heal nearby active characters every 2s".
  Furina: [{ kind: "heal", talent: "skill", value: "Singer of Many Waters Healing", duration: "Duration", cd: "CD", every: 2 }],
  // wiki: "This effect can be triggered once every 2.8s" (taken as triggered whenever it can: estimate).
  Iansan: [{ kind: "heal", every: 2.8, from: "passive2", re: /she will heal your current active character for (\d+)% of her ATK/, duration: { talent: "burst", label: "Duration" }, cd: { talent: "burst", label: "CD" } }],
  // #418: still missing. His Tonicshots heal only from his own Normal Attacks while on field in Nightsoul's Blessing,
  // so his coverage is his field time, which the model doesn't give supports yet (#404).
  Ifa: { missing: "his Tonicshots heal only from his own Normal Attacks on field in Nightsoul's Blessing: coverage needs supports' field time (#404)" },
  Ineffa: [{ kind: "shield", talent: "skill", value: "Shield DMG Absorption", duration: "Shield Duration", cd: "CD" }],
  Jahoda: [{ kind: "heal", talent: "burst", value: "Purrsonal Coordinated Assistance Robot Healing", duration: "Purrsonal Coordinated Assistance Robot Duration", cd: "CD" }],
  // Not in the tables; wiki Dandelion Breeze (fetched 2026-10-31): "The Dandelion Field lasts for 10 seconds. The
  // Dandelion Field will heal active characters within it ... once every second for a total of 10 times" (#418).
  Jean: [{ kind: "heal", talent: "burst", value: "Continuous Regeneration", duration: 10, cd: "CD", every: 1 }],
  Kirara: [{ kind: "shield", talent: "skill", value: "Shield DMG Absorption", duration: "Shield Duration", cd: "CD" }],
  // wiki: "every 1.5s and restores HP for the active character(s) within the ring's AoE".
  "Kuki Shinobu": [{ kind: "heal", talent: "skill", value: "Grass Ring of Sanctification Healing", duration: "Duration", cd: "CD", every: 1.5 }],
  "Lan Yan": [{ kind: "shield", talent: "skill", value: "Shield DMG Absorption", duration: "Shield Duration", cd: "CD" }],
  Layla: [{ kind: "shield", talent: "skill", value: "Base Shield DMG Absorption", duration: "Shield Duration", cd: "CD" }],
  Linnea: [{ kind: "heal", talent: "burst", value: "Continuous Healing", duration: "Healing Duration", cd: "CD" }],
  // wiki table: "Eagleplume Healing Interval" 2.5s (on the active character's Normal Attack hits).
  Mika: [{ kind: "heal", talent: "burst", value: "Eagleplume Healing", duration: "Eagleplume Duration", cd: "CD", every: 2.5 }],
  Nicole: [{ kind: "shield", talent: "skill", value: "Shield DMG Absorption", duration: "Shield Duration", cd: "CD" }],
  Noelle: [{ kind: "shield", talent: "skill", value: "DMG Absorption", duration: "Duration", cd: "CD" }],
  Qiqi: [
    // wiki: Herald of Frost "Heals a total of 4 times"; the Talisman's healing "can only occur once every second".
    { kind: "heal", talent: "skill", value: "Continuous Regeneration", duration: "Duration", cd: "CD", ticks: 4 },
    { kind: "heal", talent: "burst", value: "Healing", duration: "Duration", cd: "CD", every: 1 },
  ],
  "Sangonomiya Kokomi": [
    // wiki: "The Bake-Kurage ticks every 2 seconds". Her Burst heals "all nearby party members" per Normal or Charged
    // Attack hit; the hit rate isn't sourced, so one a second (estimate, #351).
    { kind: "heal", talent: "skill", value: "Regeneration", duration: "Duration", cd: "CD", every: 2 },
    { kind: "heal", talent: "burst", value: "HP Regeneration Per Hit", duration: "Duration", cd: "CD", targets: "party" },
  ],
  // wiki: the Daruma heals "7 more times (once per ~1.7 seconds)" after the cast.
  Sayu: [{ kind: "heal", talent: "burst", value: "Muji-Muji Daruma Healing", duration: "Duration", cd: "CD", every: 1.7 }],
  // #418: the Bubblebalm "will restore HP to all nearby party members except Sigewinne herself" on each bounce, "After
  // bouncing 5 times" it ends (kit text); gcsim sigewinne/skill.go and sigewinne.go (read 2026-12-11): a bounce every
  // 107 frames, 5 bounces (her C1 adds 3, left out), so 5 heals over 8.9s per Skill. Its final heal is hers alone.
  Sigewinne: [{ kind: "heal", talent: "skill", value: "Bolstering Bubblebalm Healing", duration: 8.9, durationFrom: "gcsim", cd: "CD", ticks: 5, targets: "party" }],
  Thoma: [
    { kind: "shield", talent: "skill", value: "Shield DMG Absorption", duration: "Shield Duration", cd: "CD" },
    { kind: "shield", talent: "burst", value: "Shield DMG Absorption", duration: "Scorching Ooyoroi Duration", cd: "CD" },
  ],
  Vodyanitsa: [{ kind: "heal", talent: "skill", value: "Song of Ages Past Healing", duration: "Duration", cd: "Skill CD" }],
  Valeriy: [{ kind: "shield", talent: "skill", value: "Shield DMG Absorption", duration: "Shield Duration", cd: "CD" }],
  // wiki: Starwicker "periodically heals all nearby party members"; "The healing interval is 2.5 seconds".
  Xianyun: [{ kind: "heal", talent: "burst", value: "Continuous Healing", duration: "Duration", cd: "CD", every: 2.5, targets: "party" }],
  // wiki: "Healing occurs once every 1.5s for a total of 8 instances".
  Xilonen: [{ kind: "heal", talent: "burst", value: "Continuous Healing", duration: "Ebullient Rhythm Duration", cd: "CD", every: 1.5 }],
  // Mitigation (#113): Rain Swords "reducing the amount of DMG taken" while his Skill's swords last.
  Xingqiu: [{ kind: "mitigation", talent: "skill", value: "Damage Reduction Ratio", duration: "Duration", cd: "CD" }],
  Xinyan: [{ kind: "shield", talent: "skill", value: "Shield Level 3 DMG Absorption", duration: "Shield Duration", cd: "CD" }],
  // wiki: "throws 1 radish every second for a total of 10 radishes over the full duration".
  Yaoyao: [{ kind: "heal", talent: "skill", value: "White Jade Radish Healing", duration: "Yuegui: Throwing Mode Duration", cd: "CD", every: 1 }],
  // wiki: "Yumemi Style Special Snack is created every 1.5 second" (each taken as picked up: estimate).
  "Yumemizuki Mizuki": [{ kind: "heal", talent: "burst", value: "Snack Pick-Up HP Regeneration", duration: "Duration", cd: "CD", every: 1.5 }],
  Zhongli: [{ kind: "shield", talent: "skill", value: ["Shield Base Absorption", "Additional Shield Absorption"], duration: "Shield Duration", cd: "Hold CD" }],
};

// A shield's or heal's size from table rows like "{p}% Max HP+{q}": { hp: p, flat: q } (a bare number is flat).
function sizeOf(attrs, labels, id) {
  const out = {};
  for (const label of [labels].flat()) {
    const entry = attrs.labels.find((l) => l.split("|")[0].trim() === label);
    if (!entry) throw new Error(`${id}: no talent label "${label}" (labels: ${attrs.labels.join("; ")})`);
    for (const [, key, words] of entry.slice(entry.indexOf("|") + 1).matchAll(/\{(param\d+):[^}]*\}\s*([^{+]*)/g)) {
      const stat = STAT_WORDS.find(([re]) => re.test(words.trim()))?.[1] ?? "flat";
      out[stat] = round((out[stat] ?? 0) + attrs.parameters[key][TALENT_LEVEL - 1]);
    }
  }
  return out;
}

// A heal's interval (seconds between heals) and targets (#351), when sourced.
const rate = (e, duration) => ({
  ...(e.every || e.ticks ? { interval: e.every ?? round(duration / e.ticks) } : {}),
  ...(e.targets ? { targets: e.targets } : {}),
});

function readSustain(id, spec) {
  if (spec.missing) return { effects: [], coverage: null, missing: spec.missing };
  const talents = talentsOf(id);
  const effects = spec.map((e) => {
    const attrsOf = (t) => talents[COMBAT[t]].attributes;
    const label = (x, t) => (typeof x === "string" ? tableValue(attrsOf(t), x, id) : tableValue(attrsOf(x.talent), x.label, id));
    if (e.from) {
      const text = talents[e.from].description.replace(/\s+/g, " ");
      const m = text.match(e.re);
      if (!m) throw new Error(`${id}: pattern ${e.re} not found in ${e.from}: ${text}`);
      // Escoffier's sentence holds the duration first, then the % of ATK; Iansan's only the %.
      const duration = e.duration ? label(e.duration) : Number(m[1]);
      const cd = label(e.cd);
      return { kind: e.kind, size: { atk: Number(m[m.length - 1]) / 100 }, source: `${e.from}: "${m[0]}"`, duration, cd, uptime: uptime(duration, cd), ...rate(e, duration) };
    }
    const duration = typeof e.duration === "number" ? e.duration : label(e.duration, e.talent) * (e.paws ?? 1);
    const cd = label(e.cd, e.talent);
    const values = [e.value].flat();
    return {
      kind: e.kind,
      // A mitigation's size is its ratio of the DMG taken (#113), not an amount.
      size: e.kind === "mitigation" ? { ratio: tableValue(attrsOf(e.talent), e.value, id) } : sizeOf(attrsOf(e.talent), values, id),
      source: `${e.talent} talent ${values.map((v) => `"${v}"`).join(" + ")}, ${typeof e.duration === "number" ? `${e.duration}s (${e.durationFrom ?? "wiki"})` : `"${typeof e.duration === "string" ? e.duration : e.duration.label}"`}${e.paws ? ` x ${e.paws} Icy Paws (Hold)` : ""} / "${typeof e.cd === "string" ? e.cd : e.cd.label}", level ${TALENT_LEVEL}`,
      duration,
      cd,
      uptime: uptime(duration, cd),
      ...rate(e, duration),
    };
  });
  return { effects, coverage: round(1 - effects.reduce((a, e) => a * (1 - e.uptime), 1)) };
}

// Every healer, shielder and mitigator needs a SUSTAIN entry, so a new one can't be missed.
const sustain = {};
for (const c of tags.filter((c) => ["healer", "shielder", "mitigation"].some((r) => c.roles.includes(r)))) {
  if (!SUSTAIN[c.id]) throw new Error(`${c.id} heals, shields or mitigates in tags.json but has no SUSTAIN entry`);
  sustain[c.id] = readSustain(c.id, SUSTAIN[c.id]);
}
for (const id of Object.keys(SUSTAIN)) if (!sustain[id]) throw new Error(`SUSTAIN: ${id} isn't a healer, shielder or mitigator in tags.json`);

// Constellation team buffs with a fixed value (#410), read from each effect's in-game text in data/effects.json, so a
// changed sentence fails here. `seconds`: how long it lasts, as a share of a 20 s rotation, at most 1 (estimate). Scope:
// "team" every member's hits, "active" the on-field carry's, "others" every member but the holder. Left out, scoring
// nothing until modeled: conditional or scaling ones (#450).
const CONSTELLATION_BUFFS = [
  { id: "Albedo", c: 4, kind: "byHit", types: ["plunge"], re: /Plunging Attack DMG increased by (\d+)%/, seconds: 30, scope: "active" },
  { id: "Amber", c: 6, kind: "atkPct", re: /ATK by (\d+)%/, seconds: 10, scope: "team" },
  { id: "Arataki Itto", c: 4, kind: "atkPct", re: /(\d+)% ATK/, seconds: 10, scope: "team" },
  { id: "Baizhu", c: 4, kind: "em", re: /Elemental Mastery by (\d+)/, seconds: 15, scope: "team" },
  { id: "Barbara", c: 2, kind: "dmgBonus", elements: ["Hydro"], re: /(\d+)% Hydro DMG Bonus/, seconds: 15, scope: "active" },
  { id: "Bennett", c: 6, kind: "dmgBonus", elements: ["Pyro"], weapons: ["Sword", "Claymore", "Polearm"], re: /(\d+)% Pyro DMG Bonus/, seconds: 12, scope: "active" },
  { id: "Chevreuse", c: 6, kind: "dmgBonus", elements: ["Pyro", "Electro"], re: /(\d+)% Pyro DMG Bonus/, seconds: 8, scope: "team" },
  { id: "Diona", c: 6, kind: "em", re: /increased by (\d+) when HP/, seconds: 12, scope: "active" },
  { id: "Ganyu", c: 1, kind: "resShred", elements: ["Cryo"], re: /Cryo RES by (\d+)%/, seconds: 6, scope: "team" },
  { id: "Iansan", c: 2, kind: "atkPct", re: /ATK by (\d+)%/, seconds: 10, scope: "active" },
  { id: "Jean", c: 4, kind: "resShred", elements: ["Anemo"], re: /Anemo RES decreased by (\d+)%/, seconds: 10, scope: "team" },
  { id: "Kaedehara Kazuha", c: 2, kind: "em", re: /Elemental Mastery of characters within the field by (\d+)/, seconds: 12, scope: "active" },
  { id: "Kinich", c: 2, kind: "resShred", elements: ["Dendro"], re: /Dendro RES by (\d+)%/, seconds: 6, scope: "team" },
  { id: "Kirara", c: 6, kind: "dmgBonus", re: /(\d+)% All Elemental DMG Bonus/, seconds: 15, scope: "team" },
  { id: "Klee", c: 6, kind: "dmgBonus", elements: ["Pyro"], re: /(\d+)% Pyro DMG Bonus/, seconds: 25, scope: "team" },
  { id: "Lan Yan", c: 4, kind: "em", re: /increases by (\d+)/, seconds: 12, scope: "team" },
  { id: "Lyney", c: 4, kind: "resShred", elements: ["Pyro"], re: /Pyro RES will be decreased by (\d+)%/, seconds: 6, scope: "team" },
  { id: "Navia", c: 4, kind: "resShred", elements: ["Geo"], re: /Geo RES will be decreased by (\d+)%/, seconds: 8, scope: "team" },
  { id: "Nilou", c: 2, kind: "resShred", elements: ["Hydro"], re: /Hydro RES will be decreased by (\d+)%/, seconds: 10, scope: "team" },
  { id: "Ororon", c: 6, kind: "atkPct", re: /ATK is increased by (\d+)%/, seconds: 9, scope: "active" },
  { id: "Raiden Shogun", c: 4, kind: "atkPct", re: /(\d+)% bonus ATK/, seconds: 10, scope: "others" },
  { id: "Shenhe", c: 2, kind: "critDmg", elements: ["Cryo"], re: /(\d+)% increased Cryo CRIT DMG/, seconds: 12, scope: "active" },
  { id: "Sigewinne", c: 2, kind: "resShred", elements: ["Hydro"], re: /Hydro RES will be decreased by (\d+)%/, seconds: 8, scope: "team" },
  { id: "Thoma", c: 6, kind: "byHit", types: ["normal", "charged", "plunge"], re: /increased by (\d+)%/, seconds: 6, scope: "team" },
  { id: "Tighnari", c: 4, kind: "em", re: /gain (\d+) Elemental Mastery/, seconds: 8, scope: "team" },
  { id: "Traveler (Anemo)", c: 6, kind: "resShred", elements: ["Anemo"], re: /Anemo RES decreased by (\d+)%/, seconds: 10, scope: "team" },
  { id: "Traveler (Electro)", c: 2, kind: "resShred", elements: ["Electro"], re: /Electro RES by (\d+)%/, seconds: 8, scope: "team" },
  { id: "Traveler (Geo)", c: 1, kind: "critRate", re: /CRIT Rate increased by (\d+)%/, seconds: 15, scope: "team" },
  { id: "Traveler (Pyro)", c: 1, kind: "dmgBonus", re: /(\d+)% increased DMG/, seconds: 15, scope: "active" },
  { id: "Venti", c: 2, kind: "resShred", elements: ["Anemo"], re: /Anemo RES and Physical RES by (\d+)%/, seconds: 10, scope: "team" },
  { id: "Venti", c: 6, kind: "resShred", elements: ["Anemo"], re: /Anemo RES decreased by (\d+)%/, seconds: 8, scope: "team" },
  { id: "Xiangling", c: 1, kind: "resShred", elements: ["Pyro"], re: /Pyro RES reduced by (\d+)%/, seconds: 6, scope: "team" },
  { id: "Xiangling", c: 6, kind: "dmgBonus", elements: ["Pyro"], re: /(\d+)% Pyro DMG Bonus/, seconds: 10, scope: "team" },
  { id: "Yae Miko", c: 4, kind: "dmgBonus", elements: ["Electro"], re: /Electro DMG Bonus of all nearby party members is increased by (\d+)%/, seconds: 5, scope: "team" },
  { id: "Yaoyao", c: 1, kind: "dmgBonus", elements: ["Dendro"], re: /(\d+)% Dendro DMG Bonus/, seconds: 8, scope: "active" },
  { id: "Yelan", c: 4, kind: "hpPct", re: /Max HP by (\d+)%/, seconds: 25, scope: "team" },
  { id: "Yun Jin", c: 2, kind: "byHit", types: ["normal"], re: /Normal Attack DMG is increased by (\d+)%/, seconds: 12, scope: "team" },
];
const EFFECTS = JSON.parse(readFileSync(new URL("../data/effects.json", import.meta.url), "utf8"));
const constellationBuffs = CONSTELLATION_BUFFS.map(({ re, seconds, id, c, kind, ...rest }) => {
  const e = EFFECTS.find((x) => x.source === "constellation" && x.id === id && x.requires === c);
  const m = e?.notes?.match(re);
  if (!m) throw new Error(`Constellation buff unread: ${id} C${c}: ${re}`);
  const value = Number(m[1]) / (kind === "em" ? 1 : 100);
  return { id, constellation: c, kind, value, uptime: Math.min(1, seconds / 20), ...rest, source: m[0] };
});

const out = new URL("../data/kit.json", import.meta.url);
writeFileSync(
  out,
  JSON.stringify({ source: `genshin-db ${version}`, talentLevel: TALENT_LEVEL, baseStatsLevel: 90, characters, constellationBuffs, ascendantGleam, secretRite,
      nightsoulBurst: {
        // Seconds between Nightsoul Bursts by the number of Natlanese members; the top count means "or more".
        cooldownByNatlanese: nightsoulRule.cooldownSecondsByNatlanMembers,
        // Nightsoul characters who aren't Natlanese, so don't count toward triggering it.
        notNatlanese: ["Traveler (Pyro)"],
        source: nightsoulRule.source,
        characters: nightsoulBurst,
      },
      fightingSpirit,
      stellar,
      lunarBase,
      sets,
      benchmarkSets,
      benchmarkWeapons: Object.fromEntries(Object.entries(benchmarkWeapons).map(([id, { weapon, refinement, baseAtk, substat, source }]) => [id, { weapon, refinement, baseAtk, substat, source }])),
      holderStates,
      weapons,
      subDps,
      sustain,
      carries,
      carriesTodo }, null, 2) + "\n",
);
const missingCarryHits = Object.entries(carries).flatMap(([id, d]) => (d.missing ?? []).map((m) => `${id} ${m.split(" (")[0]}`));
if (missingCarryHits.length) console.log(`carry hits with no count yet (kit-overrides.json hitRates "carry: ..."): ${missingCarryHits.join(", ")}`);
const missingHits = Object.entries(subDps).flatMap(([id, d]) => (d.missing ?? []).map((m) => `${id} ${m.split(":")[0]}`));
if (missingHits.length) console.log(`sub-DPS hits with no rate yet (kit-overrides.json hitRates): ${missingHits.join(", ")}`);
const empty = Object.entries(OVERRIDES.characters).flatMap(([id, c]) => c.slots.filter((s) => !s.text.trim()).map((s) => `${id} ${s.talent || "(talent?)"}`));
const nightsoul = OVERRIDES.rules.nightsoulBurst.whoCanTrigger.trim() ? 0 : 1;
if (empty.length + nightsoul > 0) {
  console.log(`kit-overrides.json: ${empty.length + nightsoul} empty: ${[...empty, ...(nightsoul ? ["rules.nightsoulBurst"] : [])].join(", ")}`);
}
console.log(
  `Wrote ${Object.keys(characters).length} buffers (${Object.values(characters).filter((c) => c.missing).length} without a readable value), ${Object.keys(ascendantGleam).length} Ascendant Gleam upgrades, ${Object.keys(secretRite).length} Secret Rite effects, ${Object.keys(nightsoulBurst).length} Nightsoul Burst effects, ${Object.keys(stellar).length} Stellar members, ${Object.keys(subDps).length} sub-DPS, ${Object.keys(sustain).length} healers/shielders (${Object.values(sustain).filter((s) => s.missing).length} without a coverage), ${Object.keys(carries).length} carries (${carriesTodo.length} to do)`,
);
