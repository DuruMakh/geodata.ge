import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, expect, test } from "vitest";
import { applySourceUpdates } from "../../../lib/data/sourceUpdates/applyUpdates";
import type { Fetcher, FileCheck, SourceCheckReport } from "../../../lib/data/sourceUpdates/checkSources";

const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const OLD = "old workbook bytes";
const NEW = "new workbook bytes, one more year";
const ARCHIVE_HEADER = "source_id,dataset_id,year,official_filename,official_url_or_archive_url,repository_source_path,byte_size,sha256,retrieved_at,retrieved_at_basis,notes";
const SHARED_PATH = "docs/Raw Data/Demo/pkg/official/01-population.xlsx";
const OTHER_PATH = "docs/Raw Data/Demo/pkg/official/02-other.xlsx";
const OLD_URL = "https://www.geostat.ge/media/100/01-population.xlsx";
const NEW_URL = "https://www.geostat.ge/media/200/01-population.xlsx";

let root: string;
const read = (relative: string) => fs.readFileSync(path.join(root, relative), "utf8");
const write = (relative: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
  fs.writeFileSync(path.join(root, relative), content);
};
const archiveRow = (sourceId: string, dataset: string, file: string, url: string, content: string, notes = "") =>
  `${sourceId},${dataset},2004-2025,${path.basename(file)},${url},${file},${Buffer.byteLength(content)},${sha(content)},2026-10-01,source_manifest,${notes}`;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "apply-updates-"));
  write(SHARED_PATH, OLD);
  write(OTHER_PATH, "other");
  write("data/methodology/source-archives/demography.csv", `﻿${ARCHIVE_HEADER}\n${archiveRow("source.population", "demography", SHARED_PATH, OLD_URL, OLD, "\"Served, with a comma\"")}\n${archiveRow("source.other", "demography", OTHER_PATH, "https://www.geostat.ge/media/101/02-other.xlsx", "other")}\n`);
  write("data/methodology/source-archives/social-protection.csv", `﻿${ARCHIVE_HEADER}\r\n${archiveRow("source.population", "social-protection", SHARED_PATH, OLD_URL, OLD)}\r\n`);
  write("docs/Raw Data/Demo/pkg/source-manifest.json", `[\n {\n  "source_id": "population",\n  "retrieved_file_url": "https://geostat.ge/media/100/01-population.xlsx",\n  "retrieved_at": "2026-10-01T05:38:45Z",\n  "local_file": "official/01-population.xlsx",\n  "sha256": "${sha(OLD).toUpperCase()}",\n  "bytes": ${OLD.length},\n  "years": [2004, 2025]\n },\n {\n  "source_id": "other",\n  "sha256": "${sha("other").toUpperCase()}",\n  "bytes": 5\n }\n]\n`);
  write("docs/Raw Data/Demo/pkg/source-manifest.csv", `﻿source_id,retrieved_file_url,retrieved_at,local_file,sha256,bytes\npopulation,https://geostat.ge/media/100/01-population.xlsx,2026-10-01,official/01-population.xlsx,${sha(OLD).toUpperCase()},${OLD.length}\nother,https://geostat.ge/media/101/02-other.xlsx,2026-10-01,official/02-other.xlsx,${sha("other").toUpperCase()},5\n`);
  write("data/sources/source-documents.csv", `﻿source_id,source_name,source_url_or_file,last_reviewed_at\nsource.population,Population,${SHARED_PATH},2026-10-01\nsource.other,Other,${OTHER_PATH},2026-10-01\n`);
});

const file = (dataset: string, status: FileCheck["status"], extra: Partial<FileCheck> = {}): FileCheck => ({
  dataset_id: dataset, source_id: "source.population", official_filename: "01-population.xlsx", archived_url: OLD_URL, current_url: NEW_URL,
  status, detail: "", ...(status === "changed" ? { new_sha256: sha(NEW), new_byte_size: NEW.length } : {}), ...extra,
});
const report = (...files: FileCheck[]): SourceCheckReport => ({
  checked_at: "2026-12-10",
  datasets: [...new Set(files.map(f => f.dataset_id))].map(id => ({ dataset_id: id, topic_en: id, summary: "new", releases: [], files: files.filter(f => f.dataset_id === id) })),
});
const fetcherServing = (body: string): Fetcher & { calls: string[] } => {
  const calls: string[] = [];
  return Object.assign(async (url: string) => {
    calls.push(url);
    return { status: 200, headers: new Headers({ "content-type": "application/octet-stream" }), bytes: async () => new TextEncoder().encode(body) };
  }, { calls });
};
const NOW = new Date("2026-12-10T06:00:00Z");

test("a changed file is written and every archive row naming it is updated", async () => {
  const applied = await applySourceUpdates({
    root, report: report(file("demography", "changed"), file("social-protection", "changed")), datasets: ["demography", "social-protection"],
    fetcher: fetcherServing(NEW), today: "2026-12-10", now: NOW,
  });
  expect(applied).toEqual([{ repository_source_path: SHARED_PATH, datasets: ["demography", "social-protection"], old_sha256: sha(OLD), new_sha256: sha(NEW), url: NEW_URL }]);
  expect(read(SHARED_PATH)).toBe(NEW);
  const demography = read("data/methodology/source-archives/demography.csv").split("\n");
  expect(demography[1]).toBe(`source.population,demography,2004-2025,01-population.xlsx,${NEW_URL},${SHARED_PATH},${NEW.length},${sha(NEW)},2026-12-10,exact,"Served, with a comma"`);
  expect(demography[2]).toBe(archiveRow("source.other", "demography", OTHER_PATH, "https://www.geostat.ge/media/101/02-other.xlsx", "other"));
  expect(read("data/methodology/source-archives/social-protection.csv")).toBe(
    `﻿${ARCHIVE_HEADER}\r\nsource.population,social-protection,2004-2025,01-population.xlsx,${NEW_URL},${SHARED_PATH},${NEW.length},${sha(NEW)},2026-12-10,exact,\r\n`);
  // Review dates move only when a recipe finds changed figures, not when a file is re-uploaded
  expect(read("data/sources/source-documents.csv")).toContain(`source.population,Population,${SHARED_PATH},2026-10-01`);
});

test("the package manifest json and csv are updated in place, keeping their layout", async () => {
  await applySourceUpdates({ root, report: report(file("demography", "changed"), file("social-protection", "changed")), datasets: ["demography", "social-protection"], fetcher: fetcherServing(NEW), today: "2026-12-10", now: NOW });
  expect(read("docs/Raw Data/Demo/pkg/source-manifest.json")).toBe(`[\n {\n  "source_id": "population",\n  "retrieved_file_url": "${NEW_URL}",\n  "retrieved_at": "2026-12-10T06:00:00Z",\n  "local_file": "official/01-population.xlsx",\n  "sha256": "${sha(NEW).toUpperCase()}",\n  "bytes": ${NEW.length},\n  "years": [2004, 2025]\n },\n {\n  "source_id": "other",\n  "sha256": "${sha("other").toUpperCase()}",\n  "bytes": 5\n }\n]\n`);
  expect(read("docs/Raw Data/Demo/pkg/source-manifest.csv").split("\n").slice(1, 3)).toEqual([
    `population,${NEW_URL},2026-12-10,official/01-population.xlsx,${sha(NEW).toUpperCase()},${NEW.length}`,
    `other,https://geostat.ge/media/101/02-other.xlsx,2026-10-01,official/02-other.xlsx,${sha("other").toUpperCase()},5`]);
});

test("a download whose hash differs from the report stops before writing", async () => {
  await expect(applySourceUpdates({ root, report: report(file("demography", "changed"), file("social-protection", "changed")), datasets: ["demography", "social-protection"], fetcher: fetcherServing("something else"), today: "2026-12-10", now: NOW }))
    .rejects.toThrow(/hash/);
  expect(read(SHARED_PATH)).toBe(OLD);
  expect(read("data/methodology/source-archives/demography.csv")).toContain(sha(OLD));
});

test("unchanged, not_listed and needs_device files are left alone", async () => {
  const fetcher = fetcherServing(NEW);
  const applied = await applySourceUpdates({
    root, report: report(file("demography", "unchanged"), file("demography", "not_listed", { source_id: "source.other" }), file("social-protection", "needs_device")),
    datasets: ["demography", "social-protection"], fetcher, today: "2026-12-10", now: NOW,
  });
  expect(applied).toEqual([]);
  expect(fetcher.calls).toEqual([]);
  expect(read(SHARED_PATH)).toBe(OLD);
});

test("a file another dataset also archives is refused unless that dataset is named too", async () => {
  await expect(applySourceUpdates({ root, report: report(file("demography", "changed")), datasets: ["demography"], fetcher: fetcherServing(NEW), today: "2026-12-10", now: NOW }))
    .rejects.toThrow(/social-protection/);
  expect(read(SHARED_PATH)).toBe(OLD);
});

test("the command refuses a dataset that is not in the report", async () => {
  const { main } = await import("../../../scripts/apply-source-updates");
  const reportPath = path.join(root, "report.json");
  fs.writeFileSync(reportPath, JSON.stringify(report(file("demography", "changed"))));
  await expect(main(["--report", reportPath, "--dataset", "health"])).rejects.toThrow(/Not in the report: health/);
});
