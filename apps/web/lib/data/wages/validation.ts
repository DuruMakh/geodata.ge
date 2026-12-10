import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { WAGES_DIMENSIONS, WAGES_GROUPS, WAGES_INDICATORS, WAGES_RESEARCH_DIRECTORY, WAGES_SECTORS, WAGES_SOURCES, wagesFactKey, type WagesDimension, type WagesFact, type WagesIndicator } from "./types";

const D = Decimal.clone({ precision: 50, rounding: Decimal.ROUND_HALF_UP });
const range = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i);
const ACTIVITY_START = 2014;
const MEDIAN_START = 2018;
const TOTAL_START: Record<WagesDimension, number> = { national: 1995, sex: 1999, ownership: 2000, business_sector: 2006, region: 2010 };
const ALL = WAGES_SECTORS as readonly string[];
const without = (...omit: string[]) => ALL.filter(id => !omit.includes(id.slice(-1)));
/** Sections each group publishes (methodology: "Not every section is published in every group"). */
const SECTIONS: Record<string, readonly string[]> = {
  georgia: ALL, women: ALL, men: ALL, public: without("b", "k"), non_public: without("o"),
  business: without("k", "o"), non_business: ["a", "k", "m", "o", "p", "q", "r", "s"].map(letter => `sector.${letter}`),
};
/** Published "…" cells inside the served scope: public-sector mining, every activity year. */
const UNAVAILABLE_SERIES = "average_monthly_nominal_earnings:ownership:public:sector.b";

/**
 * Every key the serving package must contain, exactly once. Each series runs from its fixed first year to the last year
 * the research package's `coverage.csv` reads from Geostat's year heading, so a new edition needs no code change.
 */
export function expectedWagesKeys(repositoryRoot = path.resolve(/* turbopackIgnore: true */ process.cwd(), "../..")): Set<string> {
  const file = path.join(/* turbopackIgnore: true */ repositoryRoot, WAGES_RESEARCH_DIRECTORY, "coverage.csv");
  const lines = parse(fs.readFileSync(file), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
  const coverage = new Map(lines.map(line => [`${line.indicator_id}:${line.dimension}:${line.group_id}:${line.sector_id}`, line]));
  const take = (series: string) => {
    const line = coverage.get(series);
    coverage.delete(series);
    if (!line) throw new Error(`Wages series missing from the research coverage: ${series}`);
    return line;
  };
  const keys = new Set<string>();
  const add = (indicatorId: WagesIndicator, dimension: WagesDimension, groupId: string, sectorId: string, start: number) => {
    const series = `${indicatorId}:${dimension}:${groupId}:${sectorId}`;
    const line = take(series), last = Number(line.year_max);
    if (Number(line.year_min) !== start || line.gaps !== "" || Number(line.year_count) !== last - start + 1) throw new Error(`Invalid wages coverage line: ${series}`);
    range(start, last).forEach(year => keys.add(wagesFactKey({ indicatorId, dimension, groupId, sectorId: sectorId as WagesFact["sectorId"], year })));
  };
  for (const dimension of WAGES_DIMENSIONS) for (const groupId of WAGES_GROUPS[dimension]) {
    add("average_monthly_nominal_earnings", dimension, groupId, "total", TOTAL_START[dimension]);
    for (const sectorId of SECTIONS[groupId] ?? []) add("average_monthly_nominal_earnings", dimension, groupId, sectorId, ACTIVITY_START);
  }
  for (const sectorId of ["total", ...ALL]) add("median_monthly_earnings", "national", "georgia", sectorId, MEDIAN_START);
  const unavailable = take(UNAVAILABLE_SERIES), years = unavailable.gaps.split("|").map(Number);
  if (unavailable.year_count !== "0" || years.join() !== range(ACTIVITY_START, years.at(-1)!).join()) throw new Error(`Invalid wages coverage line: ${UNAVAILABLE_SERIES}`);
  years.forEach(year => keys.add(`${UNAVAILABLE_SERIES}:${year}`));
  if (coverage.size) throw new Error(`Unexpected wages series in the research coverage: ${[...coverage.keys()][0]}`);
  return keys;
}

export function wagesDisplayDecimals(numberFormat: string): number {
  const match = /^(?:#\\ ##)?0(?:\.(0+))?$/.exec(numberFormat);
  if (!match) throw new Error(`Unexpected wages number format: ${numberFormat}`);
  return match[1]?.length ?? 0;
}

export function validateWagesFacts(facts: readonly WagesFact[], repositoryRoot?: string): void {
  const expected = expectedWagesKeys(repositoryRoot);
  const seen = new Set<string>();
  for (const fact of facts) {
    const key = wagesFactKey(fact);
    if (!WAGES_INDICATORS.includes(fact.indicatorId) || !WAGES_DIMENSIONS.includes(fact.dimension) || !WAGES_GROUPS[fact.dimension].includes(fact.groupId) || (fact.sectorId !== "total" && !ALL.includes(fact.sectorId))) throw new Error(`Invalid wages identity: ${key}`);
    if (!expected.has(key)) throw new Error(`Wages observation outside the approved coverage: ${key}`);
    if (seen.has(key)) throw new Error(`Duplicate wages observation: ${key}`);
    seen.add(key);
    if (fact.unit !== "gel" || fact.basis !== "actual" || !WAGES_SOURCES.includes(fact.sourceId) || !fact.sourceSheet || !/^[A-Z]+\d+$/.test(fact.sourceCell) || !/^\d{4}-\d{2}-\d{2}$/.test(fact.lastReviewedAt)) throw new Error(`Invalid wages source contract: ${key}`);
    if (key.startsWith(`${UNAVAILABLE_SERIES}:`)) {
      if (fact.valueStatus !== "unavailable" || fact.value !== null || fact.publishedValue !== null || fact.sourceNumberFormat !== null) throw new Error(`Wages unavailable cell must stay unavailable: ${key}`);
      continue;
    }
    const status = fact.indicatorId === "median_monthly_earnings" ? "administrative" : "survey_estimate";
    if (fact.valueStatus !== status || fact.value === null || fact.publishedValue === null || fact.sourceNumberFormat === null) throw new Error(`Invalid wages value status: ${key}`);
    let value: Decimal;
    try { value = new D(fact.value); } catch { throw new Error(`Invalid wages value: ${key}`); }
    if (!value.isFinite() || value.lte(0) || value.gte(1_000_000) || value.decimalPlaces() > 20) throw new Error(`Wages value outside its plausible range or database precision: ${key}`);
    if (!value.toDecimalPlaces(wagesDisplayDecimals(fact.sourceNumberFormat)).eq(fact.publishedValue)) throw new Error(`Wages published value does not match its stored value: ${key}`);
  }
  const missing = [...expected].filter(key => !seen.has(key));
  if (missing.length) throw new Error(`Incomplete wages coverage: ${missing.length} missing, first ${missing[0]}`);
}
