import { describe, expect, test } from "vitest";
import { carryRows, parseRank, runsOf, type EarlyEntry, type HistoryEntry } from "./history";

const entry = (commit: string, rows: [string, boolean, string][], report = "known-teams"): HistoryEntry => ({
  report,
  commit,
  dirty: false,
  date: "2026-12-01",
  found: rows.filter((r) => r[1]).length,
  total: rows.length,
  columns: "",
  rows: rows.map(([carry, found, row]) => ({ carry, found, row })),
});

describe("parseRank", () => {
  test("reads a known-teams rank and score", () => {
    expect(parseRank("known-teams", "Hu Tao | #25 (128.53) | Citlali, Furina, Yelan | 153.4 | x | unranked")).toEqual({ rank: 25, score: 128.53 });
  });
  test("a team outside the top 100 has no rank", () => {
    expect(parseRank("known-teams", "Alhaitham | >100 (97.85) | Yae Miko | 113.6 | x | unranked")).toEqual({ rank: null, score: 97.85 });
  });
  test("reads the meta report's best meta team column", () => {
    const row = "Sandrone | yes | >100 (77.36): Yae Miko, Odette, Alyosha | #63 (86.5): Yae Miko, Odette, Escoffier | 113.6: x | 1/4 | Game8";
    expect(parseRank("meta-teams", row)).toEqual({ rank: 63, score: 86.5 });
  });
  test("an unreadable cell gives nulls", () => {
    expect(parseRank("meta-teams", "Vesna | yes | x")).toEqual({ rank: null, score: null });
  });
});

describe("runsOf and carryRows", () => {
  const history = [
    entry("a1", [["Hu Tao", true, "Hu Tao | #30 (1)"], ["Alhaitham", true, "Alhaitham | #99 (1)"]]),
    entry("m1", [["Zibai", true, "Zibai | yes | x | #1 (1): a"]], "meta-teams"),
    entry("b2", [["Hu Tao", true, "Hu Tao | #25 (1)"], ["Alhaitham", false, "Alhaitham | >100 (1)"]]),
  ];

  test("names the carries a run gained or lost, per report", () => {
    const runs = runsOf(history, "known-teams");
    expect(runs.map((r) => r.commit)).toEqual(["a1", "b2"]);
    expect(runs[0].lost).toEqual([]);
    expect(runs[1]).toMatchObject({ found: 1, gained: [], lost: ["Alhaitham"] });
  });

  test("lists misses first, then ranks nearest the cut-off, with the places moved", () => {
    const rows = carryRows(runsOf(history, "known-teams"));
    expect(rows.map((r) => r.carry)).toEqual(["Alhaitham", "Hu Tao"]);
    expect(rows[0]).toMatchObject({ ranks: [99, null], change: null });
    expect(rows[1]).toMatchObject({ ranks: [30, 25], change: 5 });
  });

  test("puts the early reported runs first, and names no carries moved against them", () => {
    const early: EarlyEntry[] = [
      { report: "known-teams", commit: "e0", date: "2026-10-08", found: 3, total: 2, change: "First run", source: { label: "PR #44", url: "u" } },
      { report: "meta-teams", commit: "e1", date: "2026-10-12", found: 9, total: 13, change: "First meta", source: { label: "PR #138", url: "u" } },
    ];
    const runs = runsOf(history, "known-teams", early);
    expect(runs.map((r) => r.commit)).toEqual(["e0", "a1", "b2"]);
    expect(runs[0].reported?.change).toBe("First run");
    expect(runs[1]).toMatchObject({ gained: [], lost: [] });
    expect(runs[2].lost).toEqual(["Alhaitham"]);
    expect(carryRows(runs)[1].ranks).toEqual([30, 25]);
  });
});
