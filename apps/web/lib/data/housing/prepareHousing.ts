import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import * as XLSX from "xlsx";
import { serializeBomCsvRows } from "../csvEscape";
import { readVerifiedPackageFile } from "../sourcePackage";
import { assertGeneratedArtifactMatches } from "../generatedArtifacts";
import { reviewDateToday } from "../reviewDates";
import { assertNoOfficialRowRemoved, readPreviousCsv, stampReviewDates } from "../recipeRows";
import type { CsvRecord } from "../csv";
import { BUSINESS_CSV_HEADERS } from "../business/prepareBusiness";
import { HOUSING_INDICATORS, HOUSING_PUBLIC_SOURCES, HOUSING_SOURCES, type HousingAcceptance, type HousingFact } from "./types";
import { housingTypeKeysFromCoverage, validateHousingFacts } from "./validation";

const RESEARCH = "docs/Raw Data/Housing/geostat-housing-annual";
export const HOUSING_CSV_HEADERS = BUSINESS_CSV_HEADERS;
type Source = { source_id: string; local_file: string; sha256: string; bytes: number };
/** The row of quarter labels in each price workbook; the year headings sit one row above. */
const QUARTER_ROWS: Record<string, number> = { geostat_housing_price_index: 4, geostat_housing_tbilisi_prices: 5 };

/**
 * The stored number of a cell as text: the shortest round-trip form, which is also the research package's `value`
 * (xlrd and SheetJS agree on it, so a price stored as 2490.1999999999998 reads 2490.2).
 */
function cellText(sheet: XLSX.WorkSheet | undefined, address: string): string | undefined {
  const cell = sheet?.[address];
  return cell?.t === "n" && typeof cell.v === "number" ? String(cell.v) : undefined;
}

/** A price cell must sit under a fourth-quarter label whose year heading is the fact's year. */
function assertFourthQuarter(workbook: XLSX.WorkBook, row: CsvRecord): void {
  const sheet = workbook.Sheets[row.source_sheet];
  const { c, r } = XLSX.utils.decode_cell(row.source_cell);
  const quarterRow = QUARTER_ROWS[row.source_id] - 1;
  const quarter = String(sheet?.[XLSX.utils.encode_cell({ c, r: quarterRow })]?.v ?? "").trim();
  let year: unknown;
  for (let column = c; column >= 0 && year === undefined; column--) {
    const heading = sheet?.[XLSX.utils.encode_cell({ c: column, r: quarterRow - 1 })];
    if (heading?.t === "n") year = heading.v;
  }
  if (r <= quarterRow || quarter !== "IV" || year !== Number(row.year)) throw new Error(`Housing price is not a fourth-quarter cell of its year: ${row.indicator_id}:${row.year}`);
}

/**
 * Promotes the research package's observations into the canonical serving CSV. Every value is re-read from its archived
 * workbook cell; nothing is calculated. The package's own count, the independent check's count and the rows read must agree.
 * `last_reviewed_at` moves only with the data: a row whose figures equal the committed CSV's keeps its date.
 */
export async function prepareHousingData(repositoryRoot: string, mode: "write" | "check"): Promise<void> {
  const directory = path.join(repositoryRoot, RESEARCH);
  const manifest: Source[] = JSON.parse(await fs.readFile(path.join(directory, "source-manifest.json"), "utf8"));
  if (manifest.length !== HOUSING_PUBLIC_SOURCES.length || HOUSING_PUBLIC_SOURCES.some(id => manifest.filter(source => source.source_id === id).length !== 1)) throw new Error("Housing source inventory mismatch");
  const workbooks = new Map<string, XLSX.WorkBook>();
  for (const source of manifest) {
    const { bytes } = await readVerifiedPackageFile(directory, source.local_file, source, `Housing source capture mismatch: ${source.local_file}`);
    if (HOUSING_SOURCES.includes(source.source_id)) workbooks.set(source.source_id, XLSX.read(bytes, { type: "buffer" }));
  }
  const report = JSON.parse(await fs.readFile(path.join(directory, "validation-report.json"), "utf8")) as { status: string; primary_observation_count: number; reconciliation_failed_count: number; imputed_values: number; calculated_values: number };
  const independent = JSON.parse(await fs.readFile(path.join(directory, "independent-validation.json"), "utf8")) as { status: string; observations: number };
  const rows = parse(await fs.readFile(path.join(directory, "housing-annual.csv")), { columns: true, bom: true, skip_empty_lines: true }) as CsvRecord[];
  if (report.status !== "passed" || report.reconciliation_failed_count !== 0 || report.imputed_values !== 0 || report.calculated_values !== 0
    || independent.status !== "passed") throw new Error("Housing research package validation has not passed");
  if (report.primary_observation_count !== rows.length || independent.observations !== rows.length) {
    throw new Error(`Housing research package counts disagree: ${rows.length} rows, report ${report.primary_observation_count}, independent check ${independent.observations}`);
  }
  const reviewedToday = reviewDateToday();
  const facts: HousingFact[] = rows.map(row => {
    const workbook = workbooks.get(row.source_id);
    if (!workbook || cellText(workbook.Sheets[row.source_sheet], row.source_cell) !== row.value) throw new Error(`Housing source cell mismatch: ${row.indicator_id}:${row.year}`);
    if (row.source_id in QUARTER_ROWS) assertFourthQuarter(workbook, row);
    return {
      year: Number(row.year), indicatorId: row.indicator_id as HousingFact["indicatorId"], value: row.value, publishedValue: row.published_value,
      unit: row.unit as HousingFact["unit"], basis: row.basis as "actual", valueStatus: row.value_status as "official",
      sourceId: row.source_id, sourceSheet: row.source_sheet, sourceCell: row.source_cell, lastReviewedAt: reviewedToday,
    };
  });
  facts.sort((a, b) => HOUSING_INDICATORS.indexOf(a.indicatorId) - HOUSING_INDICATORS.indexOf(b.indicatorId) || a.year - b.year);
  const factRows = () => facts.map(f => [f.year, f.indicatorId, f.value, f.publishedValue, f.unit, f.basis, f.valueStatus, f.sourceId, f.sourceSheet, f.sourceCell, f.lastReviewedAt]);
  // An official row never disappears from the CSV: a year or series the new files no longer carry stops the run.
  const previousCsv = await readPreviousCsv(repositoryRoot, "data/imports/housing-annual.csv");
  const keyColumns = ["indicator_id", "year"];
  assertNoOfficialRowRemoved(previousCsv, HOUSING_CSV_HEADERS, factRows(), keyColumns, "The new files");
  // Which type columns each by-type sheet printed is the package's coverage: the years of the past are pinned there, later sheets taken as printed.
  const coverage = parse(await fs.readFile(path.join(directory, "coverage.csv")), { columns: true, bom: true, skip_empty_lines: true }) as CsvRecord[];
  validateHousingFacts(facts, housingTypeKeysFromCoverage(coverage));
  // Review dates move only with the data: an unchanged row keeps the date of the CSV it replaces.
  const stamped = stampReviewDates(previousCsv, HOUSING_CSV_HEADERS, factRows(), keyColumns);
  facts.forEach((fact, index) => { fact.lastReviewedAt = stamped.dates[index]!; });
  const csv = serializeBomCsvRows([HOUSING_CSV_HEADERS, ...stamped.rows]);
  const years = facts.map(f => f.year);
  const acceptance: HousingAcceptance = {
    status: "passed", years: { min: Math.min(...years), max: Math.max(...years) }, observations: facts.length,
    researchStatus: report.status, canonicalSha256: createHash("sha256").update(csv).digest("hex"), reviewedAt: stamped.reviewedAt,
  };
  for (const [relative, content] of [["data/imports/housing-annual.csv", csv], ["data/reports/housing-validation.json", `${JSON.stringify(acceptance, null, 2)}\n`]]) {
    const target = path.join(repositoryRoot, relative);
    if (mode === "write") { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content, "utf8"); }
    else await assertGeneratedArtifactMatches("housing", target, content);
  }
}
