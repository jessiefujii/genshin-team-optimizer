// `npm run quality`: runs the model checks (src/lib/scoring/model-checks.test.ts) and the outlier list
// (model-quality.write.test.ts), then writes data/model-quality.json for the Model quality page (#406).
// A failing check is recorded as failed, not an error: the page shows it. Run it with the compare, on the same commit.
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(process.cwd(), ".compare");
const checksFile = join(dir, "model-checks.json");
const outliersFile = join(dir, "model-quality-outliers.json");
mkdirSync(dir, { recursive: true });
for (const f of [checksFile, outliersFile]) rmSync(f, { force: true });

try {
  execSync(
    "npx vitest run src/lib/scoring/model-checks.test.ts src/lib/scoring/model-quality.write.test.ts " +
      `--reporter=default --reporter=json --outputFile.json=${JSON.stringify(checksFile)}`,
    { stdio: "inherit" },
  );
} catch {
  // A failing check: its result is in the JSON report.
}
if (!existsSync(checksFile) || !existsSync(outliersFile)) {
  console.error("model-quality: the test run left no report in .compare/; nothing written");
  process.exit(1);
}

const report = JSON.parse(readFileSync(checksFile, "utf8"));
const checks = report.testResults
  .filter((f) => f.name.replaceAll("\\", "/").endsWith("model-checks.test.ts"))
  .flatMap((f) => f.assertionResults)
  .map((a) => ({
    group: a.ancestorTitles.join(" > "),
    name: a.title,
    status: a.status, // passed | failed | skipped | pending | todo
    ...(a.failureMessages?.length ? { failure: a.failureMessages[0].split("\n")[0].slice(0, 300) } : {}),
  }));

const git = (args) => execSync(`git ${args}`, { encoding: "utf8" }).trim();
const out = {
  commit: git("rev-parse --short HEAD"),
  dirty: git("status --porcelain --untracked-files=no -- src data/kit.json data/tags.json").length > 0,
  date: new Date().toISOString().slice(0, 10),
  checks,
  outliers: JSON.parse(readFileSync(outliersFile, "utf8")),
};
writeFileSync(join(process.cwd(), "data", "model-quality.json"), `${JSON.stringify(out, null, 2)}\n`);
const failed = checks.filter((c) => c.status === "failed").length;
console.log(`data/model-quality.json: ${checks.length - failed} of ${checks.length} checks pass, ${out.outliers.top.length} outliers listed`);
