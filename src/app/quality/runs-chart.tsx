"use client";

import { useState } from "react";
import type { Run } from "./history";

// Carries whose guide (or meta) team is in our top 100, per compare run: one series, so no legend. Runs sit evenly
// spaced in order. A hollow point is a count a PR reported before runs were recorded (2026-10-08 to 10-31); a solid
// one was recorded by compare-report.mjs. A recorded run that moved a carry in or out is labelled with them where the
// label has room; hover or focus any run for its commit and what moved it.
const W = 960;
const H = 220;
const PAD = { top: 28, right: 56, bottom: 40, left: 36 };
const MIN_TICK_GAP = 44; // px between date labels
const LABEL_CHAR_W = 6.2; // average width of an 11px label character, in viewBox px

export default function RunsChart({ runs, title, repo }: { runs: Run[]; title: string; repo: string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!runs.length) return <p className="text-sm text-zinc-600 dark:text-zinc-400">No runs recorded yet.</p>;

  const total = Math.max(...runs.map((r) => r.total));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const step = runs.length > 1 ? plotW / (runs.length - 1) : 0;
  const x = (i: number) => PAD.left + (runs.length > 1 ? i * step : plotW / 2);
  const y = (v: number) => PAD.top + plotH - (v / total) * plotH;
  const ticks = [0, Math.round(total / 2), total];
  const last = runs.length - 1;
  const band = runs.length > 1 ? step : plotW;
  const shown = hover ?? last;
  const run = runs[shown];
  const hasReported = runs.some((r) => r.reported);

  // A date label where the date changes, if it clears the label before it.
  const dateTicks: number[] = [];
  runs.forEach((r, i) => {
    const prev = dateTicks.at(-1);
    if (prev === undefined || (runs[prev].date !== r.date && x(i) - x(prev) >= MIN_TICK_GAP)) dateTicks.push(i);
  });

  // A "+carry, −carry" label above a run that moved one, if it clears the label drawn before it (runs that flip the
  // same carry in and out sit close together); hover or focus shows every run's change.
  const changeOf = (r: Run) => [...r.gained.map((c) => `+${c}`), ...r.lost.map((c) => `−${c}`)].join(", ");
  const labelled: { i: number; left: number; right: number }[] = [];
  runs.forEach((r, i) => {
    const text = changeOf(r);
    if (!text) return;
    const half = (text.length * LABEL_CHAR_W) / 2;
    const cx = Math.min(Math.max(x(i), PAD.left + half), W - half);
    const prev = labelled.at(-1);
    if (!prev || cx - half >= prev.right + 6) labelled.push({ i, left: cx - half, right: cx + half });
  });

  return (
    <figure className="min-w-0">
      <figcaption className="text-sm font-medium">{title}</figcaption>
      {hasReported && (
        <p className="mt-0.5 flex items-center gap-4 text-xs text-zinc-600 dark:text-zinc-400">
          <span className="inline-flex items-center gap-1.5">
            <svg width="12" height="12" aria-hidden>
              <circle cx="6" cy="6" r="4" strokeWidth={2} className="fill-white stroke-[#257de0] dark:fill-zinc-950 dark:stroke-[#338ced]" />
            </svg>
            Reported in a PR
          </span>
          <span className="inline-flex items-center gap-1.5">
            <svg width="12" height="12" aria-hidden>
              <circle cx="6" cy="6" r="4" className="fill-[#257de0] dark:fill-[#338ced]" />
            </svg>
            Recorded run
          </span>
        </p>
      )}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="mt-2 w-full"
        role="img"
        aria-label={`${title}: ${runs.map((r) => `${r.date} ${r.found} of ${r.total}`).join("; ")}`}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="stroke-zinc-200 dark:stroke-zinc-800" strokeWidth={1} />
            <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-zinc-500 text-[11px] tabular-nums">
              {t}
            </text>
          </g>
        ))}
        {dateTicks.map((i) => (
          <text key={i} x={x(i)} y={H - PAD.bottom + 18} textAnchor="middle" className="fill-zinc-500 text-[11px] tabular-nums">
            {runs[i].date.slice(5)}
          </text>
        ))}
        {hover !== null && (
          <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH} className="stroke-zinc-400 dark:stroke-zinc-600" strokeWidth={1} />
        )}
        <polyline
          points={runs.map((r, i) => `${x(i)},${y(r.found)}`).join(" ")}
          fill="none"
          strokeWidth={2}
          strokeLinejoin="round"
          className="stroke-[#257de0] dark:stroke-[#338ced]"
        />
        {runs.map((r, i) => (
          <circle
            key={`${r.commit}-${i}`}
            cx={x(i)}
            cy={y(r.found)}
            r={hover === i ? 5 : 4}
            strokeWidth={2}
            className={
              r.reported
                ? "fill-white stroke-[#257de0] dark:fill-zinc-950 dark:stroke-[#338ced]"
                : "fill-[#257de0] stroke-white dark:fill-[#338ced] dark:stroke-zinc-950"
            }
          />
        ))}
        {labelled.map(({ i, left, right }) => (
          <text
            key={`l${runs[i].commit}-${i}`}
            x={(left + right) / 2}
            y={y(runs[i].found) - 12}
            textAnchor="middle"
            className="fill-zinc-700 text-[11px] dark:fill-zinc-300"
          >
            {changeOf(runs[i])}
          </text>
        ))}
        <text x={x(last) + 10} y={y(runs[last].found)} dy="0.32em" className="fill-zinc-900 text-[12px] font-medium tabular-nums dark:fill-zinc-100">
          {runs[last].found}/{runs[last].total}
        </text>
        {runs.map((r, i) => (
          <rect
            key={`h${r.commit}-${i}`}
            x={x(i) - band / 2}
            y={PAD.top}
            width={band}
            height={plotH}
            fill="transparent"
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
            tabIndex={0}
            aria-label={`${r.date}, ${r.commit}: ${r.found} of ${r.total}${r.reported ? `, ${r.reported.change}` : ""}`}
          />
        ))}
      </svg>
      <p className="mt-1 min-h-[2.5rem] text-xs text-zinc-600 dark:text-zinc-400" aria-live="polite">
        {hover === null ? "Latest: " : ""}
        <span className="tabular-nums">{run.date}</span>,{" "}
        <a href={`${repo}/commit/${run.commit}`} className="font-mono underline underline-offset-2">
          {run.commit}
        </a>
        {run.dirty ? " (uncommitted changes)" : ""}: {run.found} of {run.total}
        {run.reported ? (
          <>
            . {run.reported.change} (
            <a href={run.reported.source.url} className="underline underline-offset-2">
              {run.reported.source.label}
            </a>
            )
          </>
        ) : (
          <>
            {run.gained.length ? `; in: ${run.gained.join(", ")}` : ""}
            {run.lost.length ? `; out: ${run.lost.join(", ")}` : ""}
            {shown > 0 && !runs[shown - 1].reported && !run.gained.length && !run.lost.length ? "; no carry moved in or out" : ""}
          </>
        )}
      </p>
    </figure>
  );
}
