import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import * as XLSX from "xlsx";
import { serializeBomCsvRows } from "../csvEscape";
import { readVerifiedPackageFile } from "../sourcePackage";
import { assertGeneratedArtifactMatches } from "../generatedArtifacts";
import { keepReviewDates, reviewDateToday } from "../reviewDates";
import type { CsvRecord } from "../csv";
import { BUSINESS_CSV_HEADERS } from "../business/prepareBusiness";
import {
  SCIENCE_CULTURE_INDICATORS, SCIENCE_CULTURE_PUBLIC_SOURCES, SCIENCE_CULTURE_RESEARCH_DIRECTORY, SCIENCE_CULTURE_SOURCES,
  type ScienceCultureAcceptance, type ScienceCultureFact, type ScienceCultureSeriesBreak,
} from "./types";
import { validateScienceCultureFacts } from "./validation";

export const SCIENCE_CULTURE_CSV_HEADERS = BUSINESS_CSV_HEADERS;
const BREAK_HEADERS = ["break_id", "applies_to", "reference_date", "reason", "source_note"];
const BREAK_IDS = ["theatre_audience_2021"];
/** In these workbooks a "-" is a zero cell: the rows add up only so (the events rows are the exception and have no row before 2021). */
const DASH_IS_ZERO = ["geostat_science_researchers", "geostat_science_rd_staff", "geostat_science_patents", "geostat_culture_museum_staff", "geostat_culture_theatre_staff"];
type Source = { source_id: string; local_file: string; sha256: string; bytes: number };

/**
 * The stored number of a cell as text: the shortest round-trip form, which is also the research package's `value`
 * (xlrd and SheetJS agree on it), or `0` for a "-" cell of a workbook where that means none.
 */
function cellText(sheet: XLSX.WorkSheet | undefined, address: string, sourceId: string): string | undefined {
  const cell = sheet?.[address];
  if (cell?.t === "n" && typeof cell.v === "number") return String(cell.v);
  return cell?.t === "s" && String(cell.v).trim() === "-" && DASH_IS_ZERO.includes(sourceId) ? "0" : undefined;
}

/**
 * Promotes the research package's observations (1,733 in the 2025 edition) into the canonical serving CSV. Every value is
 * re-read from its archived workbook cell; nothing is calculated. The years come from the package, which reads them from
 * Geostat's year headings; a row keeps its review date until its data changes.
 */
export async function prepareScienceCultureData(repositoryRoot: string, mode: "write" | "check"): Promise<void> {
  const directory = path.join(repositoryRoot, SCIENCE_CULTURE_RESEARCH_DIRECTORY);
  const manifest: Source[] = JSON.parse(await fs.readFile(path.join(directory, "source-manifest.json"), "utf8"));
  if (manifest.length !== SCIENCE_CULTURE_PUBLIC_SOURCES.length || SCIENCE_CULTURE_PUBLIC_SOURCES.some(id => manifest.filter(source => source.source_id === id).length !== 1)) throw new Error("Science and culture source inventory mismatch");
  const workbooks = new Map<string, XLSX.WorkBook>();
  for (const source of manifest) {
    const { bytes } = await readVerifiedPackageFile(directory, source.local_file, source, `Science and culture source capture mismatch: ${source.local_file}`);
    if (SCIENCE_CULTURE_SOURCES.includes(source.source_id)) workbooks.set(source.source_id, XLSX.read(bytes, { type: "buffer" }));
  }
  const report = JSON.parse(await fs.readFile(path.join(directory, "validation-report.json"), "utf8")) as { status: string; primary_observation_count: number; reconciliation_failed_count: number; imputed_values: number; calculated_values: number };
  const independent = JSON.parse(await fs.readFile(path.join(directory, "independent-validation.json"), "utf8")) as { status: string; observations: number };
  if (report.status !== "passed" || report.reconciliation_failed_count !== 0 || report.imputed_values !== 0 || report.calculated_values !== 0
    || independent.status !== "passed" || independent.observations !== report.primary_observation_count) throw new Error("Science and culture research package validation has not passed");
  const rows = parse(await fs.readFile(path.join(directory, "science-culture-annual.csv")), { columns: true, bom: true, skip_empty_lines: true }) as CsvRecord[];
  if (rows.length !== report.primary_observation_count) throw new Error("Science and culture observation count differs from the research report");
  const today = reviewDateToday();
  const facts: ScienceCultureFact[] = rows.map(row => {
    const workbook = workbooks.get(row.source_id);
    if (!workbook || cellText(workbook.Sheets[row.source_sheet], row.source_cell, row.source_id) !== row.value) throw new Error(`Science and culture source cell mismatch: ${row.indicator_id}:${row.year}`);
    return {
      year: Number(row.year), indicatorId: row.indicator_id as ScienceCultureFact["indicatorId"], value: row.value, publishedValue: row.published_value,
      unit: row.unit as ScienceCultureFact["unit"], basis: row.basis as "actual", valueStatus: row.value_status as "official",
      sourceId: row.source_id, sourceSheet: row.source_sheet, sourceCell: row.source_cell, lastReviewedAt: today,
    };
  });
  validateScienceCultureFacts(facts, repositoryRoot);
  const order = new Map(SCIENCE_CULTURE_INDICATORS.map((id, i) => [id, i]));
  facts.sort((a, b) => order.get(a.indicatorId)! - order.get(b.indicatorId)! || a.year - b.year);
  const canonicalPath = path.join(repositoryRoot, "data/imports/science-culture-annual.csv");
  const previous = await fs.readFile(canonicalPath, "utf8").catch(() => null);
  const table = keepReviewDates(previous, SCIENCE_CULTURE_CSV_HEADERS, facts.map(f => [f.year, f.indicatorId, f.value, f.publishedValue, f.unit, f.basis, f.valueStatus, f.sourceId, f.sourceSheet, f.sourceCell, f.lastReviewedAt]), { keyColumns: ["indicator_id", "year"] });
  const csv = serializeBomCsvRows([SCIENCE_CULTURE_CSV_HEADERS, ...table]);
  // The breaks file is copied as it is; it must parse as break rows whose indicator IDs are all served.
  const breaks = await fs.readFile(path.join(directory, "science-culture-series-breaks.csv"), "utf8");
  const served = new Set(facts.map(f => f.indicatorId));
  const breakRows = (parse(breaks, { columns: true, bom: true, skip_empty_lines: true }) as CsvRecord[]).map((row): ScienceCultureSeriesBreak => ({
    breakId: row.break_id, appliesTo: row.applies_to.split(";"), referenceDate: row.reference_date, reason: row.reason, sourceNote: row.source_note,
  }));
  if (breaks.split("\n")[0].replace(/^﻿/, "") !== BREAK_HEADERS.join(",") || breakRows.map(row => row.breakId).join() !== BREAK_IDS.join()
    || breakRows.some(row => !/^\d{4}-\d{2}-\d{2}$/.test(row.referenceDate) || !row.reason || !row.sourceNote || row.appliesTo.some(id => !served.has(id as ScienceCultureFact["indicatorId"])))) throw new Error("Science and culture series break register is invalid");
  const years = facts.map(f => f.year);
  const acceptance: ScienceCultureAcceptance = {
    status: "passed", years: { min: Math.min(...years), max: Math.max(...years) }, observations: facts.length,
    researchStatus: report.status, canonicalSha256: createHash("sha256").update(csv).digest("hex"), reviewedAt: table.map(row => String(row.at(-1))).sort().at(-1)!,
  };
  for (const [relative, content] of [[path.relative(repositoryRoot, canonicalPath), csv], ["data/imports/science-culture-series-breaks.csv", breaks], ["data/reports/science-culture-validation.json", `${JSON.stringify(acceptance, null, 2)}\n`]]) {
    const target = path.join(repositoryRoot, relative);
    if (mode === "write") { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content, "utf8"); }
    else await assertGeneratedArtifactMatches("science and culture", target, content);
  }
}
