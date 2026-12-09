import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkSources, politeFetcher, USER_AGENT, type FileCheck } from "../lib/data/sourceUpdates/checkSources";
import { parseGeostatCalendar } from "../lib/data/sourceUpdates/geostat";
import { readUpdateRegister } from "../lib/data/sourceUpdates/register";
import { renderReportMarkdown } from "../lib/data/sourceUpdates/report";
import { loadReviewedSourceManifest, type ValidatedSourceManifestRow } from "../lib/methodology/sourceManifest";
import { LIVE_METHODOLOGY_IDS } from "../lib/methodology/types";
import { runAsCli } from "../lib/runAsCli";

const CALENDAR_URL = "https://www.geostat.ge/en/calendar";

/**
 * `npm run data:check-sources -- --out <dir> [--dataset <id>]...`: asks every publisher whether the official files
 * fiscal.ge archived have changed and writes report.json and report.md into <dir>. Read-only for the repository.
 * Spec: docs/superpowers/specs/2026-12-09-automatic-data-updates-design.md §5.2.
 */
export async function main(args: readonly string[]) {
  const outIndex = args.indexOf("--out");
  const out = outIndex >= 0 ? args[outIndex + 1] : undefined;
  if (!out) throw new Error("Usage: check-source-updates.ts --out <dir> [--dataset <id>]...");
  const only = args.flatMap((arg, i) => (arg === "--dataset" ? [args[i + 1]] : []));
  const unknown = only.filter(id => !(LIVE_METHODOLOGY_IDS as readonly string[]).includes(id));
  if (unknown.length) throw new Error(`Unknown dataset: ${unknown.join(", ")}. Known: ${LIVE_METHODOLOGY_IDS.join(", ")}`);

  // Node's fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 is set at start-up (cloud sessions sit behind one).
  if ((process.env.HTTPS_PROXY || process.env.https_proxy) && process.env.NODE_USE_ENV_PROXY !== "1") {
    const child = spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, NODE_USE_ENV_PROXY: "1" } });
    process.exitCode = child.status ?? 1;
    return;
  }

  const root = path.resolve(process.cwd(), "../..");
  const register = (await readUpdateRegister(root)).filter(row => only.length === 0 || only.includes(row.dataset_id));
  const archives = new Map<string, ValidatedSourceManifestRow[]>();
  for (const row of register) archives.set(row.dataset_id, await loadReviewedSourceManifest(root, row.dataset_id));
  const fetcher = politeFetcher(fetch, { minGapMs: 1_000, timeoutMs: 30_000 });
  const today = new Date().toISOString().slice(0, 10);

  let calendar: ReturnType<typeof parseGeostatCalendar> = [];
  let calendarWarning = "";
  try {
    const response = await fetcher(CALENDAR_URL, { headers: { "User-Agent": USER_AGENT } });
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    calendar = parseGeostatCalendar(new TextDecoder().decode(await response.bytes()), Number(today.slice(0, 4)));
  } catch (error) {
    calendarWarning = `Geostat's release calendar could not be read (${error instanceof Error ? error.message : String(error)}), so planned releases are not listed.`;
  }

  const report = await checkSources({ register, archives, calendar, fetcher, today });
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  const markdown = renderReportMarkdown(report);
  await writeFile(path.join(out, "report.md"), calendarWarning ? markdown.replace("\n\n", `\n\n${calendarWarning}\n\n`) : markdown, "utf8");

  const files: FileCheck[] = report.datasets.flatMap(d => d.files);
  const count = (status: FileCheck["status"]) => files.filter(f => f.status === status).length;
  console.log(JSON.stringify({
    status: "done",
    datasets: report.datasets.length,
    new: report.datasets.filter(d => d.summary === "new").map(d => d.dataset_id),
    attention: report.datasets.filter(d => d.summary === "attention").map(d => d.dataset_id),
    files: { changed: count("changed"), unchanged: count("unchanged"), not_listed: count("not_listed"), unreachable: count("unreachable"), needs_device: count("needs_device"), not_checked: count("not_checked") },
  }));
}

runAsCli(import.meta.url, main);
