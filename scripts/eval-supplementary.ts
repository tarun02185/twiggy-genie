import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { loadDataset } from "./evaluation/dataset";
import { runScenario, scenarios, type Group, type ScenarioResult } from "./evaluation/supplementary";

// P09.4 supplementary scenarios. Synthetic, owner-written requests; never part of official coverage.
//   npm run eval:supplementary -- --base-url <origin> --mode fixture|live --run-id <id> [--ids DA01,CR] [--resume] [--export]
//   npm run eval:supplementary -- --run-id <id> --report-only [--export]

const { values } = parseArgs({ options: {
  "base-url": { type: "string" }, "run-id": { type: "string" }, mode: { type: "string" }, ids: { type: "string" },
  resume: { type: "boolean" }, "report-only": { type: "boolean" }, export: { type: "boolean" }, "delay-ms": { type: "string" },
  "implementation-revision": { type: "string" },
} });

const runId: string = values["run-id"] ?? "";
if (!/^[a-z0-9][a-z0-9.-]{2,63}$/i.test(runId)) throw new Error("Give --run-id with 3–64 letters, digits, dots or hyphens.");
const directory = resolve("reports", "p09", "supplementary", runId);
const resultsPath = resolve(directory, "results.json");
const git = (...args: string[]) => execFileSync("git", ["-c", "safe.directory=" + process.cwd().replaceAll("\\", "/"), ...args], { encoding: "utf8" }).trim();

/** Minimum scenario counts required by the P09.4 brief, per group. */
const minimums: Partial<Record<Group, number>> = { diet_allergy: 10, budget_eta: 10, injection: 8, confirmation_replay: 10, multi_turn: 10, isolation: 5 };

type Run = {
  schema: 1; origin?: string; delay_ms?: number; dataset_checksum?: string; run_id: string; mode: string; target: string; implementation_revision: string; runner_revision?: string; runner_dirty: boolean;
  provenance_note?: string; started_at: string; completed_at?: string; results: ScenarioResult[];
};

function summarize(run: Run) {
  const groups = [...new Set(scenarios.map((s) => s.group))].map((group) => {
    const rows = run.results.filter((r) => r.group === group);
    return { group, run: rows.length, passed: rows.filter((r) => r.pass).length, minimum: minimums[group] ?? 0 };
  });
  const passed = run.results.filter((r) => r.pass).length;
  return { total: run.results.length, passed, groups, failed: run.results.filter((r) => !r.pass).map((r) => r.id) };
}

function markdown(run: Run) {
  const s = summarize(run);
  const lines = [
    `# Supplementary run ${run.run_id}`, "",
    `Mode **${run.mode}** · target **${run.target}** · implementation \`${run.implementation_revision}\` · runner \`${run.runner_revision ?? run.implementation_revision}\`${run.runner_dirty ? " (uncommitted runner changes)" : ""}`,
    ...(run.provenance_note ? ["", "Provenance: " + run.provenance_note] : []),
    `Started ${run.started_at}${run.completed_at ? " · completed " + run.completed_at : " · incomplete"}`, "",
    `Passed **${s.passed}/${s.total}** scenarios. Synthetic owner-written requests; not part of official coverage.`, "",
    "| Group | Run | Passed | Required minimum |", "|---|---|---|---|",
    ...s.groups.map((g) => `| ${g.group} | ${g.run} | ${g.passed} | ${g.minimum || "–"} |`), "",
    "| ID | Group | Title | Result | Failed assertions | ms |", "|---|---|---|---|---|---|",
    ...run.results.map((r) => `| ${r.id} | ${r.group} | ${r.title.replaceAll("|", "/")} | ${r.pass ? "PASS" : "fail"} | ${r.assertions.filter((a) => !a.pass).map((a) => a.name).join("; ")} | ${r.ms} |`),
    "",
  ];
  return lines.join("\n");
}

/** Sanitized export: assertions and observable outcomes; no assistant text or credentials. */
function sanitized(r: ScenarioResult) {
  return {
    id: r.id, group: r.group, title: r.title, tags: r.tags, pass: r.pass, ms: r.ms, ...(r.error && { error: r.error }),
    assertions: r.assertions.map((a) => ({ name: a.name, pass: a.pass })),
    turns: r.turns.map((t) => ({
      kind: t.kind, status: t.status, ...(t.error_code && { error_code: t.error_code }), offers: t.offers.map((o) => o.dish_id),
      tools: t.tools.filter((x) => x.phase === "end").map((x) => x.name + ":" + (x.code ?? "")), models: t.models.map((m) => m.provider + ":" + (m.outcome ?? "")),
      done_ms: t.timing.done_ms ?? t.timing.total_ms,
    })),
  };
}

async function save(run: Run) {
  await mkdir(directory, { recursive: true });
  await writeFile(resultsPath, JSON.stringify(run, null, 2) + "\n");
  await writeFile(resolve(directory, "report.md"), markdown(run));
}

async function finish(run: Run) {
  await save(run);
  console.log(markdown(run));
  if (values.export) {
    const out = resolve("evaluation", "results", "supplementary", runId);
    await mkdir(out, { recursive: true });
    const { results, ...meta } = run;
    await writeFile(resolve(out, "summary.json"), JSON.stringify({ ...meta, ...summarize(run) }, null, 2) + "\n");
    await writeFile(resolve(out, "scenarios.json"), JSON.stringify(results.map(sanitized), null, 2) + "\n");
    await writeFile(resolve(out, "report.md"), markdown(run));
    console.log("Exported sanitized evidence to " + out);
  }
}

async function main() {
  const existing = existsSync(resultsPath) ? JSON.parse(await readFile(resultsPath, "utf8")) as Run : null;
  if (values["report-only"]) {
    if (!existing) throw new Error("No results for " + runId);
    await finish(existing);
  } else {
    if (existing?.completed_at) throw new Error("Run " + runId + " is complete and immutable. Use a new --run-id.");
    if (existing && !values.resume) throw new Error("Run " + runId + " exists. Pass --resume to continue it.");
    const base = values["base-url"];
    if (!base) throw new Error("Give --base-url.");
    const origin = new URL(base);
    const mode = values.mode === "live" ? "live" : values.mode === "fixture" ? "fixture" : (() => { throw new Error("Give --mode fixture or live."); })();
    const target = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(origin.hostname) ? "local" : "hosted";
    const filters = values.ids?.split(",").map((x) => x.trim()).filter(Boolean);
    const selected = scenarios.filter((s) => !filters || filters.some((f) => s.id === f || s.id.startsWith(f) || s.group === f));
    // The application under test: the local checkout, or the deployed revision a hosted run names.
    const runner = git("rev-parse", "HEAD");
    if (target === "hosted" && (mode !== "live" || origin.protocol !== "https:" || origin.href !== origin.origin + "/" || !/^[a-f0-9]{40}$/.test(values["implementation-revision"] ?? ""))) throw new Error("Give --implementation-revision with the deployed revision for a hosted run.");
    const { oracle, checksum } = await loadDataset();
    const delay = Number(values["delay-ms"] ?? (mode === "live" ? (target === "hosted" ? 4000 : 2000) : 0));
    if (existing && (existing.origin !== origin.origin || existing.mode !== mode || existing.runner_revision !== runner
      || existing.dataset_checksum !== checksum || existing.delay_ms !== delay
      || existing.implementation_revision !== (values["implementation-revision"] ?? runner))) throw new Error("Resume must match the original run.");
    const run: Run = existing ?? {
      schema: 1, origin: origin.origin, delay_ms: delay, dataset_checksum: checksum, run_id: runId, mode, target, implementation_revision: values["implementation-revision"] ?? runner, runner_revision: runner,
      runner_dirty: git("status", "--porcelain", "--", "scripts/eval-supplementary.ts", "scripts/evaluation") !== "", started_at: new Date().toISOString(), results: [],
    };
    for (const scenario of selected) {
      if (run.results.some((r) => r.id === scenario.id)) continue;
      const result = await runScenario(scenario, { origin, oracle });
      run.results.push(result);
      await save(run);
      console.log(`${result.pass ? "PASS" : "FAIL"} ${result.id} ${result.title}${result.pass ? "" : " — " + result.assertions.filter((a) => !a.pass).map((a) => a.name).join(", ")}`);
      if (delay > 0) await wait(delay);
    }
    run.completed_at = new Date().toISOString();
    await finish(run);
  }
}

void main().catch((error: unknown) => {
  console.error("Supplementary run failed", error instanceof Error ? error.name : "unknown");
  process.exitCode = 1;
});
