import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { POVERTY_GROUPS, POVERTY_INDICATORS, POVERTY_RESEARCH_DIRECTORY, POVERTY_SOURCES, povertyFactKey, type PovertyFact, type PovertyIndicator } from "./types";

const D = Decimal.clone({ precision: 50, rounding: Decimal.ROUND_HALF_UP });
const range = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i);
const SETTLEMENT = ["georgia", "settlement.urban", "settlement.rural"] as const;
/** Each indicator's published groups and fixed first year; its last year is the research package's (the last Geostat prints). */
const CONTRACT: Record<PovertyIndicator, { groups: readonly string[]; firstYear: number }> = {
  "poverty.absolute": { groups: POVERTY_GROUPS, firstYear: 2004 },
  "poverty.relative_60": { groups: SETTLEMENT, firstYear: 2004 },
  "poverty.relative_40": { groups: SETTLEMENT, firstYear: 2004 },
  "poverty.international_300": { groups: ["georgia"], firstYear: 2004 },
  "poverty.international_420": { groups: ["georgia"], firstYear: 2004 },
  "poverty.international_830": { groups: ["georgia"], firstYear: 2004 },
  "gini.total_income": { groups: ["georgia"], firstYear: 2006 },
  "gini.cash_inflows": { groups: ["georgia"], firstYear: 2006 },
  "gini.total_inflows": { groups: ["georgia"], firstYear: 2006 },
  "gini.consumption_expenditure": { groups: ["georgia"], firstYear: 2006 },
  "gini.cash_expenditure": { groups: ["georgia"], firstYear: 2006 },
  "gini.total_expenditure": { groups: ["georgia"], firstYear: 2006 },
};
const sourceFor = (indicatorId: string) => indicatorId.startsWith("gini.") ? "geostat_gini" : indicatorId === "poverty.absolute" ? "geostat_poverty_absolute" : indicatorId.startsWith("poverty.relative") ? "geostat_poverty_relative" : "geostat_poverty_international";

/**
 * Every key the serving package must contain, exactly once, from the research package's `coverage.csv`: each indicator and group
 * from its fixed first year to the last year the package read from Geostat's year headings, with no year missing.
 */
export function expectedPovertyKeys(repositoryRoot = path.resolve(/* turbopackIgnore: true */ process.cwd(), "../..")): Set<string> {
  const file = path.join(/* turbopackIgnore: true */ repositoryRoot, POVERTY_RESEARCH_DIRECTORY, "coverage.csv");
  const keys = new Set<string>(), series = new Set<string>();
  for (const line of parse(fs.readFileSync(file), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[]) {
    const contract = CONTRACT[line.indicator_id as PovertyIndicator], first = Number(line.first_year), last = Number(line.last_year);
    const name = `${line.indicator_id}:${line.group_id}`;
    if (!contract || !contract.groups.includes(line.group_id) || series.has(name) || first !== contract.firstYear || !(last >= first) || Number(line.observations) !== last - first + 1) {
      throw new Error(`Invalid poverty coverage line: ${name}`);
    }
    series.add(name);
    for (const year of range(first, last)) keys.add(`${name}:${year}`);
  }
  const missing = POVERTY_INDICATORS.flatMap(indicatorId => CONTRACT[indicatorId].groups.map(groupId => `${indicatorId}:${groupId}`)).filter(name => !series.has(name));
  if (missing.length) throw new Error(`Poverty coverage file misses ${missing.join(", ")}`);
  return keys;
}

export function povertyDisplayDecimals(numberFormat: string): number {
  const match = /^(?:#,##)?0\.(0+)$/.exec(numberFormat);
  if (!match) throw new Error(`Unexpected poverty number format: ${numberFormat}`);
  return match[1].length;
}

export function validatePovertyFacts(facts: readonly PovertyFact[], repositoryRoot?: string): void {
  const expected = expectedPovertyKeys(repositoryRoot);
  const values = new Map<string, Decimal>();
  for (const fact of facts) {
    const key = povertyFactKey(fact);
    if (!POVERTY_INDICATORS.includes(fact.indicatorId) || !POVERTY_GROUPS.includes(fact.groupId)) throw new Error(`Invalid poverty identity: ${key}`);
    if (!expected.has(key)) throw new Error(`Poverty observation outside the approved coverage: ${key}`);
    if (values.has(key)) throw new Error(`Duplicate poverty observation: ${key}`);
    const unit = fact.indicatorId.startsWith("gini.") ? "index" : "percent";
    if (fact.unit !== unit || fact.basis !== "actual" || fact.valueStatus !== "survey_estimate" || fact.sourceId !== sourceFor(fact.indicatorId) || fact.sourceSheet !== "1" || !/^[A-Z]+\d+$/.test(fact.sourceCell) || !/^\d{4}-\d{2}-\d{2}$/.test(fact.lastReviewedAt)) throw new Error(`Invalid poverty source contract: ${key}`);
    let value: Decimal;
    try { value = new D(fact.value); } catch { throw new Error(`Invalid poverty value: ${key}`); }
    if (!value.isFinite() || value.lt(0) || value.gt(unit === "index" ? 1 : 100) || value.decimalPlaces() > 20) throw new Error(`Poverty value outside its range or database precision: ${key}`);
    const decimals = povertyDisplayDecimals(fact.sourceNumberFormat);
    if (!value.toDecimalPlaces(decimals).eq(fact.publishedValue)) throw new Error(`Poverty published value does not match its stored value: ${key}`);
    values.set(key, value);
  }
  const missing = [...expected].filter(key => !values.has(key));
  if (missing.length) throw new Error(`Incomplete poverty coverage: ${missing.length} missing, first ${missing[0]}`);
  const v = (indicatorId: string, groupId: string, year: number) => values.get(`${indicatorId}:${groupId}:${year}`)!;
  const within = (indicatorId: string, year: number, groups: readonly string[]) => {
    const bounds = groups.map(groupId => v(indicatorId, groupId, year)), georgia = v(indicatorId, "georgia", year);
    if (georgia.lt(Decimal.min(...bounds)) || georgia.gt(Decimal.max(...bounds))) throw new Error(`Poverty Georgia rate is not between its groups: ${indicatorId}:${year}`);
  };
  // Each workbook is checked in its own years: one may gain a year a few days before another.
  const yearsOf = (indicatorId: PovertyIndicator) => [...new Set(facts.filter(f => f.indicatorId === indicatorId).map(f => f.year))];
  for (const year of yearsOf("poverty.absolute")) {
    for (const groups of [["settlement.urban", "settlement.rural"], ["sex.female", "sex.male"], ["age.0_17", "age.18_64", "age.65_plus"]]) within("poverty.absolute", year, groups);
  }
  for (const year of yearsOf("poverty.relative_40")) { // one table with the 60% line, so the same years
    for (const indicatorId of ["poverty.relative_60", "poverty.relative_40"]) within(indicatorId, year, ["settlement.urban", "settlement.rural"]);
    for (const groupId of SETTLEMENT) if (v("poverty.relative_40", groupId, year).gt(v("poverty.relative_60", groupId, year))) throw new Error(`Poverty under 40% exceeds under 60%: ${groupId}:${year}`);
  }
  for (const year of yearsOf("poverty.international_300")) {
    const [low, middle, high] = ["300", "420", "830"].map(line => v(`poverty.international_${line}`, "georgia", year));
    if (low.gt(middle) || middle.gt(high)) throw new Error(`Poverty international lines out of order: ${year}`);
  }
  if (!POVERTY_SOURCES.every(id => facts.some(f => f.sourceId === id))) throw new Error("Poverty source missing from the serving package");
}
