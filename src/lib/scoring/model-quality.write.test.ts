// Writes the outlier list for the Model quality page (#406): the top 1% of the model checks' teams by score, with
// each team's largest line. Run by `npm run quality` (scripts/model-quality.mjs), which merges it with the model
// checks' results into data/model-quality.json. Kept out of `npm test` by its name.
import { mkdirSync, writeFileSync } from "node:fs";
import { test } from "vitest";
import referenceJson from "../../../data/team-reference.json";
import { checkTeams, outlierCeiling } from "./check-teams";
import { loadScoringCharacters } from "./load";
import { scoreTeam } from "./score";

test("write .compare/model-quality-outliers.json", () => {
  const teams = checkTeams(loadScoringCharacters());
  const ceiling = outlierCeiling(referenceJson);
  const scored = teams.map((t) => scoreTeam(t)).sort((a, b) => b.score - a.score);
  const top = scored.slice(0, Math.ceil(scored.length / 100)).map((s) => {
    const line = [...s.breakdown].sort((a, b) => Math.abs(b.points) - Math.abs(a.points))[0];
    return {
      members: s.members,
      mainDps: s.mainDps,
      onField: s.onField,
      score: Math.round(s.score * 10) / 10,
      largestLine: line ? { rule: line.rule, points: Math.round(line.points * 10) / 10, reason: line.reason } : null,
    };
  });
  mkdirSync(".compare", { recursive: true });
  writeFileSync(
    ".compare/model-quality-outliers.json",
    `${JSON.stringify({ teams: teams.length, ceiling: Math.round(ceiling * 10) / 10, top }, null, 2)}\n`,
  );
  console.log(`${teams.length} teams; top ${top.length} from ${top[0]?.score} down; ceiling ${ceiling.toFixed(1)}`);
});
