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
import { TRANSPORT_INDICATORS, TRANSPORT_PUBLIC_SOURCES, TRANSPORT_SOURCES, type TransportAcceptance, type TransportFact } from "./types";
import { validateTransportFacts } from "./validation";

const RESEARCH = "docs/Raw Data/Transport/geostat-transport-annual";
export const TRANSPORT_CSV_HEADERS = BUSINESS_CSV_HEADERS;
/** "-" is nil in every served table's legend except H-2's, where it means "not available" and is never served. */
const NIL_IS_GAP = "geostat_transport_freight_demand";
type Source = { source_id: string; local_file: string; sha256: string; bytes: number };

/**
 * The stored number of a cell as text: the shortest round-trip form, which is also the research package's `value`
 * (xlrd and SheetJS agree on it). A nil cell ("-", or "_" in the airport and road tables) reads 0.
 */
function cellText(sheet: XLSX.WorkSheet | undefined, address: string, sourceId: string): string | undefined {
  const cell = sheet?.[address];
  if (cell?.t === "n" && typeof cell.v === "number") return String(cell.v);
  if (cell?.t === "s" && ["-", "_"].includes(String(cell.v).trim()) && sourceId !== NIL_IS_GAP) return "0";
  return undefined;
}

/**
 * Promotes the research package's observations (4,301 in the 2025 edition) into the canonical serving CSV. Every value is
 * re-read from its archived workbook cell; nothing is calculated. The years come from the package, which reads them from
 * Geostat's year headings; a row keeps its review date until its data changes.
 */
export async function prepareTransportData(repositoryRoot: string, mode: "write" | "check"): Promise<void> {
  const directory = path.join(repositoryRoot, RESEARCH);
  const manifest: Source[] = JSON.parse(await fs.readFile(path.join(directory, "source-manifest.json"), "utf8"));
  if (manifest.length !== TRANSPORT_PUBLIC_SOURCES.length || TRANSPORT_PUBLIC_SOURCES.some(id => manifest.filter(source => source.source_id === id).length !== 1)) throw new Error("Transport source inventory mismatch");
  const workbooks = new Map<string, XLSX.WorkBook>();
  for (const source of manifest) {
    const { bytes } = await readVerifiedPackageFile(directory, source.local_file, source, `Transport source capture mismatch: ${source.local_file}`);
    if (TRANSPORT_SOURCES.includes(source.source_id)) workbooks.set(source.source_id, XLSX.read(bytes, { type: "buffer" }));
  }
  const report = JSON.parse(await fs.readFile(path.join(directory, "validation-report.json"), "utf8")) as { status: string; primary_observation_count: number; reconciliation_failed_count: number; imputed_values: number; calculated_values: number };
  const independent = JSON.parse(await fs.readFile(path.join(directory, "independent-validation.json"), "utf8")) as { status: string; observations: number };
  if (report.status !== "passed" || report.reconciliation_failed_count !== 0 || report.imputed_values !== 0 || report.calculated_values !== 0
    || independent.status !== "passed" || independent.observations !== report.primary_observation_count) throw new Error("Transport research package validation has not passed");
  const rows = parse(await fs.readFile(path.join(directory, "transport-annual.csv")), { columns: true, bom: true, skip_empty_lines: true }) as CsvRecord[];
  if (rows.length !== report.primary_observation_count) throw new Error("Transport observation count differs from the research report");
  const today = reviewDateToday();
  const facts: TransportFact[] = rows.map(row => {
    const workbook = workbooks.get(row.source_id);
    if (!workbook || cellText(workbook.Sheets[row.source_sheet], row.source_cell, row.source_id) !== row.value) throw new Error(`Transport source cell mismatch: ${row.indicator_id}:${row.year}`);
    return {
      year: Number(row.year), indicatorId: row.indicator_id as TransportFact["indicatorId"], value: row.value, publishedValue: row.published_value,
      unit: row.unit as TransportFact["unit"], basis: row.basis as "actual", valueStatus: row.value_status as "official",
      sourceId: row.source_id, sourceSheet: row.source_sheet, sourceCell: row.source_cell, lastReviewedAt: today,
    };
  });
  validateTransportFacts(facts);
  facts.sort((a, b) => TRANSPORT_INDICATORS.indexOf(a.indicatorId) - TRANSPORT_INDICATORS.indexOf(b.indicatorId) || a.year - b.year);
  const canonicalPath = path.join(repositoryRoot, "data/imports/transport-annual.csv");
  const previous = await fs.readFile(canonicalPath, "utf8").catch(() => null);
  const table = keepReviewDates(previous, TRANSPORT_CSV_HEADERS, facts.map(f => [f.year, f.indicatorId, f.value, f.publishedValue, f.unit, f.basis, f.valueStatus, f.sourceId, f.sourceSheet, f.sourceCell, f.lastReviewedAt]), { keyColumns: ["indicator_id", "year"] });
  const csv = serializeBomCsvRows([TRANSPORT_CSV_HEADERS, ...table]);
  const years = facts.map(f => f.year);
  const acceptance: TransportAcceptance = {
    status: "passed", years: { min: Math.min(...years), max: Math.max(...years) }, observations: facts.length,
    researchStatus: report.status, canonicalSha256: createHash("sha256").update(csv).digest("hex"), reviewedAt: table.map(row => String(row.at(-1))).sort().at(-1)!,
  };
  for (const [relative, content] of [[path.relative(repositoryRoot, canonicalPath), csv], ["data/reports/transport-validation.json", `${JSON.stringify(acceptance, null, 2)}\n`]]) {
    const target = path.join(repositoryRoot, relative);
    if (mode === "write") { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content, "utf8"); }
    else await assertGeneratedArtifactMatches("transport", target, content);
  }
}
