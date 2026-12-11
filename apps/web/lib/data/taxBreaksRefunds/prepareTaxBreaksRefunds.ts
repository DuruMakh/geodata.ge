import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import Decimal from "decimal.js";
import { strFromU8, unzipSync } from "fflate";
import * as XLSX from "xlsx";
import { serializeBomCsvRows } from "../csvEscape";
import { assertGeneratedArtifactMatches } from "../generatedArtifacts";
import { readVerifiedPackageFile } from "../sourcePackage";
import { keepReviewDates, reviewDateToday } from "../reviewDates";
import { assertNoOfficialRowRemoved } from "../recipeRows";
import {
  TAX_BREAKS_REFUNDS_CSV_PATH, TAX_BREAKS_REFUNDS_INDICATORS, TAX_BREAKS_REFUNDS_PACKAGE, TAX_BREAKS_REFUNDS_REPORT_PATH,
  type TaxBreaksRefundsAcceptance, type TaxBreaksRefundsFact, type TaxBreaksRefundsIndicator,
} from "./types";
import { validateTaxBreaksRefundsFacts } from "./validation";

export const TAX_BREAKS_REFUNDS_CSV_HEADERS = ["year", "indicator_id", "value", "published_value", "unit", "basis", "value_status", "source_id", "source_sheet", "source_cell", "last_reviewed_at"];
const D = Decimal.clone({ precision: 50, rounding: Decimal.ROUND_HALF_UP });
// Self-closing empty cells (`<c r="B5" s="3"/>`) must not take the next cell's value.
const CELL = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const NUMBER = /^[+-]?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/;

type RowMapping = [row: number, label: string];
type SheetMapping = { sheet: string; labelColumn: string; yearRow: number; firstYearColumn: string; rows: Record<string, RowMapping>; controlRows: Record<string, RowMapping> };
type Manifest = {
  identityToleranceMillionGel: string;
  files: { sourceId: string; role: string; file: string; sha256: string; bytes: number }[];
  ministry: { sourceId: string; firstYear: number; sheets: SheetMapping[] };
  treasury: { sourceId: string; seriesLabelKa: string; servedFromYear: number };
};

const fact = (indicatorId: string, year: number, value: string, sourceId: string, sourceSheet: string, sourceCell: string): TaxBreaksRefundsFact => ({
  year, indicatorId: indicatorId as TaxBreaksRefundsIndicator, value, publishedValue: new D(value).toSignificantDigits(15).toFixed(2),
  unit: "gel_million", basis: "actual", valueStatus: "official", sourceId, sourceSheet, sourceCell, lastReviewedAt: reviewDateToday(),
});

/**
 * Every mapped row of the Ministry's Georgian workbook, read as the cell's stored number text; the control totals are checked, not served.
 * The years are the consecutive year headers from each sheet's first year column, starting at the first year; every sheet must show the same years.
 */
function readMinistry(manifest: Manifest, bytes: Buffer): TaxBreaksRefundsFact[] {
  const { sourceId, firstYear, sheets } = manifest.ministry;
  let years: number[] | undefined;
  const book = XLSX.read(bytes, { type: "buffer" });
  const entries = unzipSync(bytes);
  const facts: TaxBreaksRefundsFact[] = [];
  const control = new Map<string, Decimal>();
  for (const mapping of sheets) {
    const index = book.SheetNames.indexOf(mapping.sheet);
    if (index < 0) throw new Error(`Tax breaks sheet missing: ${mapping.sheet}`);
    const sheet = book.Sheets[mapping.sheet];
    // Read each number's XML text before SheetJS turns it into a binary double.
    const numericText = new Map<string, string>();
    for (const match of strFromU8(entries[`xl/worksheets/sheet${index + 1}.xml`]).matchAll(CELL)) {
      const address = /\br="([A-Z]+\d+)"/.exec(match[1])?.[1];
      const value = match[2] ? /<v>([^<]+)<\/v>/.exec(match[2])?.[1] : undefined;
      if (address && value && sheet[address]?.t === "n") numericText.set(address, value);
    }
    const first = XLSX.utils.decode_col(mapping.firstYearColumn);
    const at = (row: number, i: number) => `${XLSX.utils.encode_col(first + i)}${row}`;
    const own: number[] = [];
    while (sheet[at(mapping.yearRow, own.length)]?.v === firstYear + own.length) own.push(firstYear + own.length);
    if (!own.length || (years && years.join() !== own.join())) throw new Error(`Tax breaks year header mismatch: ${mapping.sheet} ${own.join(",")}`);
    years = own;
    for (const [name, [row, label], isControl] of [
      ...Object.entries(mapping.rows).map(([n, r]) => [n, r, false] as const),
      ...Object.entries(mapping.controlRows).map(([n, r]) => [n, r, true] as const),
    ]) {
      if (String(sheet[`${mapping.labelColumn}${row}`]?.v ?? "").trim() !== label.trim()) throw new Error(`Tax breaks row label mismatch: ${mapping.sheet} ${name} row ${row}`);
      years.forEach((year, i) => {
        const address = at(row, i), raw = numericText.get(address);
        if (!raw || !NUMBER.test(raw)) throw new Error(`Tax breaks cell is not a number: ${mapping.sheet} ${address}`);
        if (isControl) control.set(`${name}:${year}`, new D(raw));
        else facts.push(fact(name, year, new D(raw).toFixed(), sourceId, mapping.sheet, address));
      });
    }
  }
  // Table 4's and Table 3's grand totals must equal the Figure 1 rows the page serves.
  const tolerance = new D(manifest.identityToleranceMillionGel);
  for (const year of years!) for (const [name, id] of [["vatGrandTotal", "tax_breaks.vat.total"], ["incomeGrandTotal", "tax_breaks.income.total"]]) {
    const served = facts.find(f => f.indicatorId === id && f.year === year)!;
    if (control.get(`${name}:${year}`)!.minus(served.value).abs().gt(tolerance)) throw new Error(`Tax breaks table total differs from Figure 1: ${id} ${year}`);
  }
  return facts;
}

/**
 * The Treasury chart's one series: whole years only, from the first served year. The categories are consecutive whole years
 * and then one year-to-date column (MM.YYYY) of the following year, which is checked, never read.
 */
function readTreasury(manifest: Manifest, bytes: Buffer): TaxBreaksRefundsFact[] {
  const { sourceId, seriesLabelKa, servedFromYear } = manifest.treasury;
  const xml = bytes.toString("utf8");
  const categories = [...(/<categories>([\s\S]*?)<\/categories>/.exec(xml)?.[1] ?? "").matchAll(/<row en="([^"]*)"/g)].map(m => m[1]);
  const series = [...xml.matchAll(/<item ge="([^"]*)"[^>]*>([\s\S]*?)<\/item>/g)];
  const fullYears = categories.slice(0, -1).map(Number);
  if (fullYears.length < 2 || categories.slice(0, -1).some((category, i) => !/^\d{4}$/.test(category) || fullYears[i] !== fullYears[0] + i)
    || !fullYears.includes(servedFromYear) || categories.at(-1) !== `${categories.at(-1)!.slice(0, 2)}.${fullYears.at(-1)! + 1}` || !/^\d{2}\.\d{4}$/.test(categories.at(-1)!))
    throw new Error("Treasury refund categories changed");
  if (series.length !== 1 || series[0][1] !== seriesLabelKa) throw new Error("Treasury refund series changed");
  const values = [...series[0][2].matchAll(/<row>([^<]*)<\/row>/g)].map(m => m[1].trim());
  if (values.length !== categories.length || values.some(value => !NUMBER.test(value))) throw new Error("Treasury refund values changed");
  return fullYears.flatMap((year, i) => year < servedFromYear ? [] : [fact("tax_refunds.total", year, values[i], sourceId, "newChart.xml", `series[0]/row[${i + 1}]`)]);
}

/** Reads the archived package into the served observations, after every file passes its checksum. */
export async function prepareTaxBreaksRefunds(repositoryRoot: string): Promise<{ facts: TaxBreaksRefundsFact[] }> {
  const directory = path.join(repositoryRoot, TAX_BREAKS_REFUNDS_PACKAGE);
  const manifest: Manifest = JSON.parse(await fs.readFile(path.join(directory, "source-manifest.json"), "utf8"));
  const bytesById = new Map<string, Buffer>();
  for (const source of manifest.files) {
    const { bytes } = await readVerifiedPackageFile(directory, source.file, source, `Tax breaks and refunds source checksum mismatch: ${source.file}`);
    bytesById.set(source.sourceId, bytes);
  }
  const facts = [...readMinistry(manifest, bytesById.get(manifest.ministry.sourceId)!), ...readTreasury(manifest, bytesById.get(manifest.treasury.sourceId)!)];
  validateTaxBreaksRefundsFacts(facts);
  facts.sort((a, b) => TAX_BREAKS_REFUNDS_INDICATORS.indexOf(a.indicatorId) - TAX_BREAKS_REFUNDS_INDICATORS.indexOf(b.indicatorId) || a.year - b.year);
  return { facts };
}

/** Writes, or in check mode compares, the canonical CSV and its acceptance report. */
export async function prepareTaxBreaksRefundsData(repositoryRoot: string, mode: "write" | "check"): Promise<void> {
  const { facts } = await prepareTaxBreaksRefunds(repositoryRoot);
  // A row keeps its previous review date unless its data changed, so a re-run on the same files writes the same bytes.
  const previous = await fs.readFile(path.join(repositoryRoot, TAX_BREAKS_REFUNDS_CSV_PATH), "utf8").catch(() => null);
  const values = facts.map(f => [f.year, f.indicatorId, f.value, f.publishedValue, f.unit, f.basis, f.valueStatus, f.sourceId, f.sourceSheet, f.sourceCell, f.lastReviewedAt]);
  assertNoOfficialRowRemoved(previous, TAX_BREAKS_REFUNDS_CSV_HEADERS, values, ["year", "indicator_id"], "Tax breaks and refunds");
  const kept = keepReviewDates(previous, TAX_BREAKS_REFUNDS_CSV_HEADERS, values, { keyColumns: ["year", "indicator_id"] });
  const csv = serializeBomCsvRows([TAX_BREAKS_REFUNDS_CSV_HEADERS, ...kept]);
  const years = facts.map(f => f.year);
  const acceptance: TaxBreaksRefundsAcceptance = {
    status: "passed", years: { min: Math.min(...years), max: Math.max(...years) }, observations: facts.length,
    canonicalSha256: createHash("sha256").update(csv).digest("hex"), reviewedAt: kept.map(row => String(row[10])).sort().at(-1)!,
  };
  for (const [relative, content] of [[TAX_BREAKS_REFUNDS_CSV_PATH, csv], [TAX_BREAKS_REFUNDS_REPORT_PATH, `${JSON.stringify(acceptance, null, 2)}\n`]]) {
    const target = path.join(repositoryRoot, relative);
    if (mode === "write") { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content, "utf8"); }
    else await assertGeneratedArtifactMatches("tax-breaks-refunds", target, content);
  }
}
