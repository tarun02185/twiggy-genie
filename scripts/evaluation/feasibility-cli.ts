import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadDataset } from "./dataset";
import { classify } from "./feasibility";

// Writes or verifies the frozen feasibility record (evaluation/feasibility.v1.json).
// --check fails if the recomputed classification differs from the frozen file.
const { values } = parseArgs({ options: { check: { type: "boolean" }, print: { type: "boolean" } } });
const target = resolve("evaluation", "feasibility.v1.json");

async function main() {
  const data = await loadDataset();
  const record = { schema: 1, dataset_checksum: data.checksum, frozen_before_benchmark: true, cases: data.cases.map((c) => classify(data.oracle, c)) };
  const text = JSON.stringify(record, null, 2) + "\n";
  if (values.print) for (const c of record.cases) console.log(c.id, c.classes.join("+"), c.feasible ? "feasible" : "INFEASIBLE", JSON.stringify(c.facts), JSON.stringify(c.exercisable));
  if (values.check) {
    const frozen = await readFile(target, "utf8");
    if (frozen.replace(/\r\n/g, "\n") !== text) { console.error("Feasibility record differs from the frozen file."); process.exitCode = 1; return; }
    console.log("Feasibility record matches the frozen file.");
    return;
  }
  await mkdir(resolve("evaluation"), { recursive: true });
  await writeFile(target, text);
  console.log("Wrote " + target);
}
void main();
