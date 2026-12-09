// Shapes data/compare-history.json (#409) for the Model quality page (#406): one run per report and commit, the
// carries each run gained or lost against the one before, and each carry's best guide or meta team rank per run.
// Runs before that file existed (2026-10-08 to 10-31) come from data/compare-history-early.json: the counts PRs
// reported on main, hand-copied with a link to where each was written. They have totals only, no per-carry rows.

export type ReportKind = "known-teams" | "meta-teams";

export interface HistoryEntry {
  report: string;
  commit: string;
  dirty: boolean;
  date: string;
  found: number;
  total: number;
  columns: string;
  rows: { carry: string; found: boolean; row: string }[];
}

export interface EarlyEntry {
  report: string;
  commit: string;
  date: string;
  found: number;
  total: number;
  change: string; // what moved the count, as the PR described it
  source: { label: string; url: string };
}

export interface CarryResult {
  carry: string;
  found: boolean;
  rank: number | null; // the best guide or meta team's rank among the carry's teams; null = not in the top 100
  score: number | null;
}

export interface Run {
  commit: string;
  dirty: boolean;
  date: string;
  found: number;
  total: number;
  gained: string[]; // carries whose team entered our top 100 since the run before
  lost: string[]; // and those whose team left it
  carries: CarryResult[]; // empty for a reported run
  reported?: { change: string; source: { label: string; url: string } }; // set for a run from the early file
}

// The rank cell: known teams' second column ("#25 (128.5)"), meta teams' fourth ("#63 (86.5): Yae Miko, ...").
// A team outside the top 100 reads ">100 (97.8)".
export function parseRank(kind: ReportKind, row: string): { rank: number | null; score: number | null } {
  const cell = row.split(" | ")[kind === "known-teams" ? 1 : 3] ?? "";
  const m = cell.match(/^(?:#(\d+)|>100) \(([\d.]+)\)/);
  if (!m) return { rank: null, score: null };
  return { rank: m[1] ? Number(m[1]) : null, score: Number(m[2]) };
}

// The history in run order (oldest first): the early reported runs, then the recorded ones. A commit recorded twice
// keeps its later entry, as compare-report.mjs does. Carries moved in or out are named only between two recorded runs.
export function runsOf(history: readonly HistoryEntry[], kind: ReportKind, early: readonly EarlyEntry[] = []): Run[] {
  const runs: Run[] = early
    .filter((e) => e.report === kind)
    .map((e) => ({
      commit: e.commit,
      dirty: false,
      date: e.date,
      found: e.found,
      total: e.total,
      gained: [],
      lost: [],
      carries: [],
      reported: { change: e.change, source: e.source },
    }));
  for (const e of history.filter((h) => h.report === kind)) {
    const prev = runs.at(-1);
    const compared = prev !== undefined && !prev.reported;
    const was = new Set(prev?.carries.filter((c) => c.found).map((c) => c.carry) ?? []);
    const carries = e.rows.map((r) => ({ carry: r.carry, found: r.found, ...parseRank(kind, r.row) }));
    const now = new Set(carries.filter((c) => c.found).map((c) => c.carry));
    runs.push({
      commit: e.commit,
      dirty: e.dirty,
      date: e.date,
      found: e.found,
      total: e.total,
      gained: compared ? [...now].filter((c) => !was.has(c)) : [],
      lost: compared ? [...was].filter((c) => !now.has(c)) : [],
      carries,
    });
  }
  return runs;
}

// One row per carry in the latest run, misses first, then the ranks closest to the cut-off (rank 100).
export interface CarryRow {
  carry: string;
  ranks: (number | null | undefined)[]; // per run, oldest first; undefined = not in that run
  latest: CarryResult;
  change: number | null; // places moved since the run before (positive = up); null when either run missed
}

export function carryRows(allRuns: readonly Run[]): CarryRow[] {
  const runs = allRuns.filter((r) => !r.reported);
  const latest = runs.at(-1);
  if (!latest) return [];
  const prev = runs.at(-2);
  return latest.carries
    .map((c) => {
      const before = prev?.carries.find((p) => p.carry === c.carry)?.rank ?? null;
      return {
        carry: c.carry,
        ranks: runs.map((r) => {
          const hit = r.carries.find((p) => p.carry === c.carry);
          return hit ? hit.rank : undefined;
        }),
        latest: c,
        change: before !== null && c.rank !== null ? before - c.rank : null,
      };
    })
    .sort((a, b) => (b.latest.rank ?? 1000) - (a.latest.rank ?? 1000) || a.carry.localeCompare(b.carry));
}

export const NEAR_CUTOFF = 75; // a found team ranked below this is one model change from dropping out
