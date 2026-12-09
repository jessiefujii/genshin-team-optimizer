import type { Metadata } from "next";
import earlyJson from "../../../data/compare-history-early.json";
import historyJson from "../../../data/compare-history.json";
import qualityJson from "../../../data/model-quality.json";
import { carryRows, NEAR_CUTOFF, runsOf, type CarryRow, type EarlyEntry, type HistoryEntry, type Run } from "./history";
import RunsChart from "./runs-chart";

export const metadata: Metadata = {
  title: "Model quality",
  description: "How far the team rankings can be trusted: compare and meta runs, model checks and outliers",
};

const REPO = "https://github.com/jessiefujii/genshin-team-optimizer";

interface Quality {
  commit: string;
  dirty: boolean;
  date: string;
  checks: { group: string; name: string; status: string; failure?: string }[];
  outliers: {
    teams: number;
    ceiling: number;
    top: { members: string[]; mainDps: string | null; onField: string | null; score: number; largestLine: { rule: string; points: number; reason: string } | null }[];
  };
}

const history = historyJson as HistoryEntry[];
const early = earlyJson as EarlyEntry[];
const quality = qualityJson as Quality;

function Tile({ label, runs, note }: { label: string; runs: Run[]; note: string }) {
  const r = runs.at(-1);
  return (
    <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="text-sm text-zinc-600 dark:text-zinc-400">{label}</div>
      <div className="mt-1 text-3xl font-semibold tabular-nums">{r ? `${r.found} of ${r.total}` : "–"}</div>
      <div className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{r ? `${r.date}, ${r.commit}. ${note}` : "Not run yet"}</div>
    </div>
  );
}

function Status({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span aria-hidden className={`font-bold ${ok ? "text-[#0aac23]" : "text-[#dc3c3d]"}`}>
        {ok ? "✓" : "✗"}
      </span>
      {label}
    </span>
  );
}

function RankTable({ rows, runs, what }: { rows: CarryRow[]; runs: Run[]; what: string }) {
  const shown = runs.slice(-6);
  const offset = runs.length - shown.length;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="mb-2 text-left text-xs text-zinc-600 dark:text-zinc-400">
          Rank of each carry&apos;s best {what} among their teams, per run (oldest left); &ldquo;out&rdquo; = not in our top 100.
          Misses first, then the ranks nearest the cut-off.
        </caption>
        <thead>
          <tr className="border-b border-zinc-200 text-left text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
            <th className="py-1.5 pr-4 font-medium">Carry</th>
            {shown.map((r) => (
              <th key={r.commit} className="py-1.5 pr-4 text-right font-medium tabular-nums" title={r.commit}>
                {r.date.slice(5)}
                {/* Two runs on one day: name the commit so the columns can be told apart. */}
                {shown.filter((s) => s.date === r.date).length > 1 && (
                  <span className="block font-mono text-[11px] font-normal">{r.commit.slice(0, 7)}</span>
                )}
              </th>
            ))}
            <th className="py-1.5 pr-4 text-right font-medium">Change</th>
            <th className="py-1.5 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const rank = row.latest.rank;
            const near = rank !== null && rank > NEAR_CUTOFF;
            return (
              <tr key={row.carry} className="border-b border-zinc-100 dark:border-zinc-900">
                <td className="py-1.5 pr-4">{row.carry}</td>
                {row.ranks.slice(offset).map((v, i) => (
                  <td key={i} className="py-1.5 pr-4 text-right tabular-nums">
                    {v === undefined ? "–" : v === null ? "out" : `#${v}`}
                  </td>
                ))}
                <td className="py-1.5 pr-4 text-right tabular-nums">
                  {row.change === null || row.change === 0 ? "–" : row.change > 0 ? `▲${row.change}` : `▼${-row.change}`}
                </td>
                <td className="py-1.5">
                  {rank === null ? <Status ok={false} label="Missed" /> : near ? <Status ok label={`Near the cut-off`} /> : <Status ok label="In" />}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function QualityPage() {
  const known = runsOf(history, "known-teams", early);
  const meta = runsOf(history, "meta-teams", early);
  const knownRecorded = known.filter((r) => !r.reported);
  const metaRecorded = meta.filter((r) => !r.reported);
  const failed = quality.checks.filter((c) => c.status === "failed");
  const groups = [...new Set(quality.checks.map((c) => c.group))];

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight">Model quality</h1>
      <p className="mt-1 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">
        How far the rankings can be trusted. The model checks catch bugs: rules every team must obey. The compares
        measure taste: whether teams from guides and meta tier lists rank in our top 100 for their carry.
      </p>

      <section className="mt-6 grid gap-4 sm:grid-cols-3">
        <Tile label="Guide teams in our top 100" runs={knownRecorded} note="KQM and genshin-builds teams." />
        <Tile label="Meta teams in our top 100" runs={metaRecorded} note="Carries rated top tier in 2+ sources." />
        <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
          <div className="text-sm text-zinc-600 dark:text-zinc-400">Model checks passing</div>
          <div className="mt-1 text-3xl font-semibold tabular-nums">
            {quality.checks.length - failed.length} of {quality.checks.length}
          </div>
          <div className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
            {quality.date}, {quality.commit}
            {quality.dirty ? " (uncommitted changes)" : ""}.
          </div>
        </div>
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Compare runs over time</h2>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          One point per <code className="font-mono">npm run compare</code> or <code className="font-mono">npm run meta</code>{" "}
          run on main. Solid points are runs recorded in <code className="font-mono">data/compare-history.json</code> since
          2026-11-03; hollow ones are counts PRs reported before then, copied into{" "}
          <code className="font-mono">data/compare-history-early.json</code> with a link to each. Hover a point for what moved it.
        </p>
        <div className="mt-4 grid gap-8">
          <RunsChart runs={known} title="Guide teams in our top 100" repo={REPO} />
          <RunsChart runs={meta} title="Meta teams in our top 100" repo={REPO} />
        </div>
      </section>

      <section className="mt-10 grid gap-8 lg:grid-cols-2">
        <div>
          <h2 className="text-lg font-semibold">Guide teams by carry</h2>
          <div className="mt-3">
            <RankTable rows={carryRows(known)} runs={knownRecorded} what="guide team" />
          </div>
        </div>
        <div>
          <h2 className="text-lg font-semibold">Meta teams by carry</h2>
          <div className="mt-3">
            <RankTable rows={carryRows(meta)} runs={metaRecorded} what="meta team" />
          </div>
        </div>
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Model checks</h2>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          From <code className="font-mono">src/lib/scoring/model-checks.test.ts</code>, run by{" "}
          <code className="font-mono">npm run quality</code> on {quality.commit} ({quality.date}).
        </p>
        <div className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
          {groups.map((g) => (
            <div key={g}>
              <h3 className="text-sm font-medium capitalize">{g}</h3>
              <ul className="mt-1.5 space-y-1 text-sm">
                {quality.checks
                  .filter((c) => c.group === g)
                  .map((c) => (
                    <li key={c.name}>
                      <Status ok={c.status !== "failed"} label={c.status === "failed" ? "Fail" : c.status === "passed" ? "Pass" : c.status} />
                      <span className="ml-2 text-zinc-700 dark:text-zinc-300">{c.name}</span>
                      {c.failure && <div className="ml-6 text-xs text-zinc-600 dark:text-zinc-400">{c.failure}</div>}
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Outliers for review</h2>
        <p className="mt-1 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">
          The top 1% of the {quality.outliers.teams} teams the model checks score (every guide and meta team, plus 600
          sampled), with each team&apos;s largest line. A team above {quality.outliers.ceiling} (1.5x the best guide
          team) fails the outlier sweep.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-left text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
                <th className="py-1.5 pr-4 text-right font-medium">Score</th>
                <th className="py-1.5 pr-4 text-right font-medium">Of ceiling</th>
                <th className="py-1.5 pr-4 font-medium">Team</th>
                <th className="py-1.5 pr-4 font-medium">Main DPS</th>
                <th className="py-1.5 font-medium">Largest line</th>
              </tr>
            </thead>
            <tbody>
              {quality.outliers.top.map((t) => (
                <tr key={t.members.join("|")} className="border-b border-zinc-100 align-top dark:border-zinc-900">
                  <td className="py-1.5 pr-4 text-right tabular-nums">{t.score}</td>
                  <td className="py-1.5 pr-4 text-right tabular-nums">{Math.round((100 * t.score) / quality.outliers.ceiling)}%</td>
                  <td className="py-1.5 pr-4">{t.members.join(", ")}</td>
                  <td className="py-1.5 pr-4">{t.mainDps ?? "–"}</td>
                  <td className="py-1.5 text-zinc-700 dark:text-zinc-300">
                    {t.largestLine ? `${t.largestLine.rule} ${t.largestLine.points}: ${t.largestLine.reason}` : "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
