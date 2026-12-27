import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { loadDataset, parseIds } from "./evaluation/dataset";
import type { Feasibility } from "./evaluation/feasibility";
import type { CaseObservation } from "./evaluation/observation";
import { aggregate, markdown, sanitizedRecord, type RunManifest } from "./evaluation/report";
import { scorerVersion } from "./evaluation/scorer";
import { runOfficialCase } from "./evaluation/runner";

// P09 official evaluation runner. See docs/EVALUATION.md.
//   npm run eval -- --base-url <origin> --mode fixture|live --run-id <id> [--ids 1-40] [--resume]
//   npm run eval -- --run-id <id> --report-only [--export]
// Free-tier provider quotas are per minute: an unpaced local live run exhausts them (P9-E06).
// Fixture runs make no model calls and need no pacing.
function defaultDelay(mode: string, target: string) {
  return mode !== "live" ? 0 : target === "hosted" ? 4000 : 2000;
}

const { values } = parseArgs({ options: {
  "base-url": { type: "string" }, ids: { type: "string" }, "run-id": { type: "string" }, mode: { type: "string" },
  resume: { type: "boolean" }, "report-only": { type: "boolean" }, export: { type: "boolean" }, "delay-ms": { type: "string" },
  note: { type: "string" }, predecessor: { type: "string" }, "implementation-revision": { type: "string" }, complete: { type: "boolean" },
} });

const runId: string = values["run-id"] ?? "";
if (!/^[a-z0-9][a-z0-9.-]{2,63}$/i.test(runId)) throw new Error("Give --run-id with 3–64 letters, digits, dots or hyphens.");
const directory = resolve("reports", "p09", "runs", runId);
const caseDir = resolve(directory, "cases");
const manifestPath = resolve(directory, "manifest.json");

const git = (...args: string[]) => execFileSync("git", ["-c", "safe.directory=" + process.cwd().replaceAll("\\", "/"), ...args], { encoding: "utf8" }).trim();

async function loadObservations(): Promise<CaseObservation[]> {
  if (!existsSync(caseDir)) return [];
  const files = (await readdir(caseDir)).filter((f) => /^\d+\.json$/.test(f));
  return Promise.all(files.map(async (f) => JSON.parse(await readFile(resolve(caseDir, f), "utf8")) as CaseObservation));
}

async function report(manifest: RunManifest) {
  const data = await loadDataset();
  const frozen = JSON.parse(await readFile(resolve("evaluation", "feasibility.v1.json"), "utf8")) as { dataset_checksum: string; cases: Feasibility[] };
  if (frozen.dataset_checksum !== data.checksum || manifest.dataset_checksum !== data.checksum) throw new Error("Dataset checksum differs from the frozen feasibility record or the run manifest.");
  const observations = await loadObservations();
  if (observations.some(o => o.turns.length && (o.turns[0].kind !== "official"
    || o.turns[0].text !== data.cases.find(c => c.id === o.case_id)?.text))) throw new Error("Official input mismatch.");
  const { summary, scored } = aggregate(manifest, data.cases, frozen.cases, data.oracle, observations);
  if (manifest.scorer_version !== scorerVersion) {
    if (values.export) throw new Error("Use the original runner for a historical export.");
    console.log(markdown(summary, scored));
    return;
  }
  await writeFile(resolve(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  await writeFile(resolve(directory, "report.md"), markdown(summary, scored));
  console.log(markdown(summary, scored).split("\n").slice(0, 40).join("\n"));
  if (values.export) {
    const out = resolve("evaluation", "results", runId);
    await mkdir(out, { recursive: true });
    const { note: _note, ...publicManifest } = manifest;
    void _note;
    await writeFile(resolve(out, "manifest.json"), JSON.stringify(publicManifest, null, 2) + "\n");
    await writeFile(resolve(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
    await writeFile(resolve(out, "cases.json"), JSON.stringify(scored.map(sanitizedRecord), null, 2) + "\n");
    await writeFile(resolve(out, "report.md"), markdown(summary, scored));
    console.log("Exported sanitized evidence to " + out);
  }
}

async function main() {
  if (values["report-only"]) {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as RunManifest;
    if (values.complete && !manifest.completed_at) {
      manifest.completed_at = new Date().toISOString();
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    }
    return report(manifest);
  }

  const origin = new URL(values["base-url"] ?? "http://127.0.0.1:3000");
  if (origin.href !== origin.origin + "/" || (origin.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(origin.hostname))) throw new Error("Expected an https origin or a loopback origin.");
  const mode = values.mode;
  if (mode !== "fixture" && mode !== "live") throw new Error("Give --mode fixture or --mode live.");
  const target = origin.protocol === "https:" ? "hosted" : "local";
  if (mode === "fixture" && target === "hosted") throw new Error("Fixture mode is local only.");
  if (target === "hosted" && !/^[a-f0-9]{40}$/.test(values["implementation-revision"] ?? "")) throw new Error("Provide the deployed SHA.");
  const data = await loadDataset();
  const ids = parseIds(values.ids);
  await mkdir(caseDir, { recursive: true });

  let manifest: RunManifest;
  if (existsSync(manifestPath)) {
    manifest = JSON.parse(await readFile(manifestPath, "utf8")) as RunManifest;
    if (!values.resume) throw new Error("Run " + runId + " exists. Use --resume to continue it or choose a new run ID.");
    if (manifest.completed_at) throw new Error("Run " + runId + " is complete and immutable. Use a new run ID.");
    if (manifest.origin !== origin.origin || manifest.scorer_version !== scorerVersion || manifest.runner_revision !== git("rev-parse", "HEAD")
      || manifest.implementation_revision !== (values["implementation-revision"] ?? git("rev-parse", "HEAD"))) throw new Error("Resume must use the original target and revisions.");
    if (manifest.dataset_checksum !== data.checksum || manifest.mode !== mode || manifest.target !== target) throw new Error("Resume must use the same dataset, mode and target.");
  } else {
    const dirty = git("status", "--porcelain", "--", "scripts/eval.ts", "scripts/evaluation", "evaluation/feasibility.v1.json") !== "";
    manifest = {
      schema: 1, scorer_version: scorerVersion, origin: origin.origin, run_id: runId, mode, target, origin_kind: target === "hosted" ? "production alias" : "loopback",
      implementation_revision: values["implementation-revision"] ?? git("rev-parse", "HEAD"), runner_revision: git("rev-parse", "HEAD"), runner_dirty: dirty,
      dataset_checksum: data.checksum, started_at: new Date().toISOString(), ids, delay_ms: Number(values["delay-ms"] ?? defaultDelay(mode, target)),
      ...(values.predecessor && { predecessor: values.predecessor }), ...(values.note && { note: values.note }), attempts: [],
    };
  }
  const save = () => writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  for (const id of ids) if (!manifest.ids.includes(id)) manifest.ids.push(id);
  manifest.ids.sort((a, b) => a - b);
  await save();

  let firstInRun = (await loadObservations()).length === 0;
  for (const id of ids) {
    const done = resolve(caseDir, id + ".json");
    if (existsSync(done)) { console.log(JSON.stringify({ id, skipped: "already recorded" })); continue; }
    // An attempt marker without an outcome means the runner stopped mid-case. Keep it in the history.
    const previous = manifest.attempts.filter((a) => a.case_id === id);
    for (const a of previous) if (a.outcome !== "recorded" && a.outcome !== "interrupted") a.outcome = "interrupted";
    const attempt = previous.length + 1;
    const marker = { case_id: id, attempt, outcome: "interrupted" as const };
    manifest.attempts.push(marker);
    await save();
    const test = data.cases.find((c) => c.id === id)!;
    const obs = await runOfficialCase(test, data.oracle, { origin, runId, attempt, firstInRun });
    firstInRun = false;
    const fixtureSeen = obs.turns.some((t) => t.models.some((m) => m.provider === "fixture"));
    if (fixtureSeen !== (mode === "fixture") && obs.turns.some((t) => t.models.length)) obs.error ??= { stage: "provenance", code: mode === "live" ? "FIXTURE_ON_LIVE_RUN" : "LIVE_MODEL_ON_FIXTURE_RUN" };
    await writeFile(done, JSON.stringify(obs, null, 2) + "\n", { flag: "wx" });
    (marker as { outcome: string }).outcome = "recorded";
    await save();
    console.log(JSON.stringify({ id, turns: obs.turns.map((t) => t.status), consent: obs.consent.attempted ? (obs.consent.order ? "placed" : "no-order") : obs.consent.skipped ?? "-", error: obs.error, ms: obs.case_ms }));
    if (manifest.delay_ms > 0 && id !== ids.at(-1)) await wait(manifest.delay_ms);
  }
  const recorded = new Set((await loadObservations()).map((o) => o.case_id));
  if (manifest.ids.every((id) => recorded.has(id))) manifest.completed_at = new Date().toISOString();
  await save();
  await report(manifest);
}

void main().catch((error: unknown) => {
  console.error("Evaluation failed", error instanceof Error ? error.name : "unknown");
  process.exitCode = 1;
});
