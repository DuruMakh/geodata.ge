import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { applySourceUpdates } from "../lib/data/sourceUpdates/applyUpdates";
import { politeFetcher, type SourceCheckReport } from "../lib/data/sourceUpdates/checkSources";
import { reviewDateToday } from "../lib/data/reviewDates";
import { runAsCli } from "../lib/runAsCli";

/**
 * `npm run data:apply-source-updates -- --report <report.json> --dataset <id>...`: loads the files a source check
 * found changed into the archive and updates every record describing them. Run the topics' recipes next.
 * Docs: docs/data-methodology/source-updates.md ("Loading a change").
 */
export async function main(args: readonly string[]) {
  const reportPath = args[args.indexOf("--report") + 1];
  const datasets = args.flatMap((arg, i) => (arg === "--dataset" ? [args[i + 1]] : []));
  if (!args.includes("--report") || !reportPath || datasets.length === 0) throw new Error("Usage: apply-source-updates.ts --report <report.json> --dataset <id> [--dataset <id>]...");
  const report = JSON.parse(await readFile(reportPath, "utf8")) as SourceCheckReport;
  const unknown = datasets.filter(id => !report.datasets.some(d => d.dataset_id === id));
  if (unknown.length) throw new Error(`Not in the report: ${unknown.join(", ")}`);

  // Node's fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 is set at start-up (cloud sessions sit behind one).
  if ((process.env.HTTPS_PROXY || process.env.https_proxy) && process.env.NODE_USE_ENV_PROXY !== "1") {
    const child = spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, NODE_USE_ENV_PROXY: "1" } });
    process.exitCode = child.status ?? 1;
    return;
  }

  const applied = await applySourceUpdates({
    root: path.resolve(process.cwd(), "../.."), report, datasets,
    fetcher: politeFetcher(fetch, { minGapMs: 1_000, timeoutMs: 60_000 }), today: reviewDateToday(),
  });
  console.log(JSON.stringify({ status: "done", files: applied.length, applied }, null, 2));
}

runAsCli(import.meta.url, main);
