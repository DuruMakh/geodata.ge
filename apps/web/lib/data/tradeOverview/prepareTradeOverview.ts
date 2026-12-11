import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { serializeBomCsvRows } from "../csvEscape";
import { readVerifiedPackageFile } from "../sourcePackage";
import { readTradeSourceWorksheet } from "../parsing/tradeSourceWorkbook";
import { assertGeneratedArtifactMatches } from "../generatedArtifacts";
import { reviewDateToday } from "../reviewDates";
import { assertNoOfficialRowRemoved, readPreviousCsv, stampReviewDates, yearSpans } from "../recipeRows";
import { TRADE_OVERVIEW_SOURCE, TRADE_OVERVIEW_INDICATORS, tradePublicationStatus, type TradeOverviewFact, type TradeOverviewAcceptance, type TradeOverviewSourceLayout } from "./types";
import { tradeOverviewSourceRefs, validateTradeOverviewFacts } from "./validation";

const D = Decimal.clone({ precision: 50 });
const RESEARCH = "docs/Raw Data/Trade/geostat-external-trade/2026-10-07";
type Source = { source_id: string; local_file: string; sha256: string; bytes: number };
type Layout = { family: string; flow: string; source_id: string; source_sheet: string; source_block: string; source_unit: string; year_columns: Record<string, string>; preliminary_years?: string[]; rows: { row_index: number; role: string; item_id: string; dimensions: { geography_id: string } }[] };
type Row = Record<string, string>;
const headers = ["year", "indicator_id", "value_usd", "unit", "basis", "value_status", "publication_status", "role", "source_id", "source_refs", "source_value", "source_unit", "source_label", "source_number_format", "last_reviewed_at"];

export async function prepareTradeOverviewData(repositoryRoot: string, mode: "write" | "check"): Promise<TradeOverviewAcceptance> {
  const directory = path.join(repositoryRoot, RESEARCH);
  const readJson = async <T>(name: string): Promise<T> => JSON.parse(await fs.readFile(path.join(directory, name), "utf8"));
  const readCsv = async (name: string): Promise<Row[]> => parse(await fs.readFile(path.join(directory, name)), { columns: true, bom: true, skip_empty_lines: true });
  const sources = await readJson<Source[]>("full-source-manifest.json");
  const matching = sources.filter(source => source.source_id === TRADE_OVERVIEW_SOURCE);
  if (matching.length !== 1 || matching[0].local_file !== "official/FTrade_1995-2026.xlsx") throw new Error("Trade source inventory mismatch");
  const { bytes, sha256 } = await readVerifiedPackageFile(directory, matching[0].local_file, matching[0], "Trade source capture mismatch");
  const layouts = (await readJson<Layout[]>("source-layouts.json")).filter(layout => layout.family === "goods_national");
  if (layouts.length !== 2 || ["export", "import"].some(flow => layouts.filter(layout => layout.flow === flow).length !== 1) || layouts[0].source_sheet !== layouts[1].source_sheet || JSON.stringify(layouts[0].year_columns) !== JSON.stringify(layouts[1].year_columns) || JSON.stringify(layouts[0].preliminary_years ?? []) !== JSON.stringify(layouts[1].preliminary_years ?? [])) throw new Error("Trade source layout mismatch");
  const sourceSheet = layouts[0].source_sheet;
  const { sheet, storedValues } = readTradeSourceWorksheet(bytes, sourceSheet);
  if (!sheet || sheet.A3?.v !== "(Mill. USD)") throw new Error("Trade source unit/sheet mismatch");
  // The years read are the layout's: 1995 onwards without a gap. A year heading the layout leaves out can only be a
  // starred part year after the last one; a starred year read is preliminary, and only a starred one.
  const years = Object.keys(layouts[0].year_columns).map(Number).sort((a, b) => a - b);
  const headings = new Map(Object.entries(sheet).flatMap(([cell, value]) => { const match = /^[A-Z]+4$/.test(cell) ? /^(\d{4})(\*?)$/.exec(String(value.v).trim()) : null; return match ? [[Number(match[1]), { column: cell.slice(0, -1), starred: match[2] === "*" }] as const] : []; }));
  if (years[0] !== 1995 || years.some((year, index) => year !== 1995 + index || headings.get(year)?.column !== layouts[0].year_columns[year] || headings.get(year)!.starred !== (tradePublicationStatus(layouts[0], year) === "preliminary")) || [...headings].some(([year, heading]) => !years.includes(year) && (year <= years.at(-1)! || !heading.starred))) {
    const preliminary = (year: number) => tradePublicationStatus(layouts[0], year) === "preliminary";
    throw new Error(`Trade source coverage mismatch: ${[
      ...(years[0] !== 1995 || years.some((year, index) => year !== 1995 + index) ? [`the layout reads ${yearSpans(years)}, not every year from 1995`] : []),
      ...years.filter(year => headings.get(year)?.column !== layouts[0].year_columns[year] || headings.get(year)!.starred !== preliminary(year)).map(year => `${year}: the file heads ${headings.has(year) ? `column ${headings.get(year)!.column}${headings.get(year)!.starred ? " (starred)" : ""}` : "no column"}, the layout reads ${layouts[0].year_columns[year]}${preliminary(year) ? " (preliminary)" : ""}`),
      ...[...headings].filter(([year, heading]) => !years.includes(year) && (year <= years.at(-1)! || !heading.starred)).map(([year, heading]) => `${year}${heading.starred ? "*" : ""} in column ${heading.column} is not read`),
    ].join("; ")}`);
  }
  const coverage = (await readCsv("coverage.csv")).filter(row => row.family === "goods_national");
  const coverageKeys = new Set(coverage.map(row => `${row.flow}:${row.year}`));
  if (coverage.length !== years.length * 2 || coverageKeys.size !== coverage.length || years.some(year => ["export", "import"].some(flow => !coverageKeys.has(`${flow}:${year}`))) || coverage.some(row => row.source_id !== TRADE_OVERVIEW_SOURCE || row.source_sheet !== sourceSheet || row.numeric_count !== "1" || row.source_key_count !== "1")) throw new Error("Trade reviewed coverage inventory mismatch");
  const stored = new Map([...storedValues].filter(([address]) => sheet[address]?.t === "n"));
  const primary = await readCsv("goods-national-annual.csv");
  if (primary.length !== years.length * 2) throw new Error("Trade primary coverage mismatch");
  const facts: TradeOverviewFact[] = [];
  const reviewedToday = reviewDateToday();
  const common = { unit: "usd" as const, basis: "actual" as const, valueStatus: "numeric" as const, sourceId: TRADE_OVERVIEW_SOURCE, lastReviewedAt: reviewedToday };
  const exportLayout = layouts.find(layout => layout.flow === "export")!, importLayout = layouts.find(layout => layout.flow === "import")!;
  const sourceLayout: TradeOverviewSourceLayout = { sheet: sourceSheet, columns: exportLayout.year_columns, exportRow: exportLayout.rows[0].row_index, importRow: importLayout.rows[0].row_index };
  for (const row of primary) {
    const year = Number(row.year);
    const layout = layouts.find(layout => layout.flow === row.flow);
    const indicatorId = row.flow === "export" ? "trade.exports" : "trade.imports";
    if (!layout || !years.includes(year)) throw new Error("Trade primary coverage contains unsupported flow/year");
    const column = layout.year_columns[row.year];
    const sourceRow = layout.rows[0];
    const publicationStatus = tradePublicationStatus(layout, year);
    if (layout.source_id !== TRADE_OVERVIEW_SOURCE || layout.rows.length !== 1 || layout.source_unit !== "million_usd" || headings.get(year)?.column !== column || sourceRow.role !== "total" || sourceRow.item_id !== "goods.total" || sourceRow.dimensions.geography_id !== "georgia") throw new Error("Trade source layout contract mismatch");
    if (row.geography_id !== "georgia" || row.item_id !== "goods.total" || row.role !== "total" || row.value_status !== "numeric" || row.publication_status !== publicationStatus || row.source_id !== TRADE_OVERVIEW_SOURCE || row.source_sheet !== sourceSheet || row.source_unit !== "million_usd" || row.source_block !== layout.source_block || row.source_cell !== `${column}${sourceRow.row_index}` || row.source_label !== sheet[`A${sourceRow.row_index}`]?.v || row.source_number_format !== sheet[row.source_cell]?.z) throw new Error(`Trade source cell/metadata mismatch: ${row.year}:${row.flow}`);
    if (stored.get(row.source_cell) !== row.source_value) throw new Error(`Trade source cell value mismatch: ${row.source_cell}`);
    const value = new D(row.source_value).mul(1_000_000);
    if (!value.eq(row.value_usd)) throw new Error(`Trade USD conversion mismatch: ${row.source_cell}`);
    facts.push({ ...common, publicationStatus, year, indicatorId, valueUsd: value.toFixed(), role: "total", sourceRefs: JSON.stringify([[row.source_id, row.source_sheet, row.source_cell]]), sourceValue: row.source_value, sourceUnit: row.source_unit, sourceLabel: row.source_label, sourceNumberFormat: row.source_number_format });
  }
  const derived = (await readCsv("derived-annual.csv")).filter(row => row.domain === "goods" && row.dimension === "national" && row.item_id === "goods.total" && ["trade_balance", "trade_turnover"].includes(row.indicator_id));
  if (derived.length !== years.length * 2) throw new Error("Trade derived coverage or duplicate mismatch");
  for (const row of derived) {
    const year = Number(row.year);
    const indicatorId = row.indicator_id === "trade_balance" ? "trade.balance" : "trade.turnover";
    if (!years.includes(year) || row.value_status !== "numeric" || row.publication_status !== tradePublicationStatus(exportLayout, year) || row.role !== "derived" || row.input_source_refs !== tradeOverviewSourceRefs(year, indicatorId, sourceLayout)) throw new Error(`Trade derived source contract mismatch: ${row.year}:${row.indicator_id}`);
    facts.push({ ...common, publicationStatus: tradePublicationStatus(exportLayout, year), year, indicatorId, valueUsd: new D(row.value_usd).toFixed(), role: "derived", sourceRefs: row.input_source_refs, sourceValue: null, sourceUnit: null, sourceLabel: null, sourceNumberFormat: null });
  }
  validateTradeOverviewFacts(facts, years, sourceLayout);
  const researchReport = await readJson<{ status: string; unresolved_source_issues: { family: string; year: string; status: string }[] }>("prepared-validation.json");
  if (researchReport.unresolved_source_issues.some(issue => issue.family === "goods_national" && years.includes(Number(issue.year)))) throw new Error("Trade national source acceptance hold requires resolution");
  facts.sort((a, b) => a.year - b.year || TRADE_OVERVIEW_INDICATORS.indexOf(a.indicatorId) - TRADE_OVERVIEW_INDICATORS.indexOf(b.indicatorId));
  // Review dates move only with the data; a year or measure the new file no longer carries stops the run.
  const canonical = "data/imports/trade-overview-annual.csv", previous = await readPreviousCsv(repositoryRoot, canonical);
  const lines = facts.map(f => [f.year, f.indicatorId, f.valueUsd, f.unit, f.basis, f.valueStatus, f.publicationStatus, f.role, f.sourceId, f.sourceRefs, f.sourceValue, f.sourceUnit, f.sourceLabel, f.sourceNumberFormat, f.lastReviewedAt]);
  assertNoOfficialRowRemoved(previous, headers, lines, ["year", "indicator_id"], "Geostat's national trade totals");
  const stamped = stampReviewDates(previous, headers, lines, ["year", "indicator_id"]);
  stamped.dates.forEach((date, index) => { facts[index].lastReviewedAt = date; });
  const csv = serializeBomCsvRows([headers, ...stamped.rows]);
  const report: TradeOverviewAcceptance = { status: "passed", scope: "national_goods_overview", years, primaryObservations: primary.length, derivedObservations: derived.length, sourceSha256: sha256, canonicalSha256: createHash("sha256").update(csv).digest("hex"), researchPackageStatus: researchReport.status, outsideScopeHoldCount: researchReport.unresolved_source_issues.length, sourceLayout, reviewedAt: stamped.reviewedAt };
  for (const [relative, content] of [[canonical, csv], ["data/reports/trade-overview-validation.json", `${JSON.stringify(report, null, 2)}\n`]]) {
    const target = path.join(repositoryRoot, relative);
    if (mode === "write") { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content, "utf8"); }
    else await assertGeneratedArtifactMatches("trade overview", target, content);
  }
  return report;
}
