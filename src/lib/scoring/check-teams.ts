// The teams the model checks (#201) run on, shared with the Model quality page's outlier list (#406) so both look at
// the same teams: every guide and meta team, plus 600 sampled from every character at benchmark builds.
import { KNOWN_TEAMS } from "./known-teams";
import { META_TEAMS } from "./meta-teams";
import type { ScoringCharacter } from "./types";

export const teamKey = (ids: readonly string[]) => [...ids].sort().join("|");

// A fixed pseudo-random sequence (mulberry32), so the sampled teams are the same on every run.
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sampleTeams(pool: readonly ScoringCharacter[], count: number, seed: number): ScoringCharacter[][] {
  const next = random(seed);
  const out = new Map<string, ScoringCharacter[]>();
  while (out.size < count) {
    const picked = new Set<ScoringCharacter>();
    while (picked.size < 4) picked.add(pool[Math.floor(next() * pool.length)]);
    out.set(teamKey([...picked].map((c) => c.id)), [...picked]);
  }
  return [...out.values()];
}

// The guide and meta teams, then 600 sampled teams.
export function checkTeams(all: readonly ScoringCharacter[]): ScoringCharacter[][] {
  const byId = new Map(all.map((c) => [c.id, c]));
  const guideTeams = new Map<string, ScoringCharacter[]>();
  for (const ids of [...KNOWN_TEAMS.flatMap((k) => k.teams), ...META_TEAMS.flatMap((m) => [m.topPick, ...m.teams])]) {
    guideTeams.set(teamKey(ids), ids.map((id) => byId.get(id)!));
  }
  return [...guideTeams.values(), ...sampleTeams(all, 600, 201)];
}

// The score above which a team is an outlier: 1.5x the best guide team of any carry, on the score scale.
export function outlierCeiling(reference: { median: number; carries: Record<string, { value: number }> }): number {
  const best = Math.max(...Object.values(reference.carries).map((c) => c.value));
  return (1.5 * 100 * best) / reference.median;
}
