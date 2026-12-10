import Decimal from "decimal.js";
import { EXTERNAL_POSITION_INDICATORS, EXTERNAL_POSITION_SOURCES, externalPositionFactKey, type ExternalPositionFact, type ExternalPositionIndicator } from "./types";

const D = Decimal.clone({ precision: 50, rounding: Decimal.ROUND_HALF_UP });
const range = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i);
/** First year served per family. The last year comes from the facts: year-end values to the last 31 December NBG
 * publishes, and, when the file runs past it, one latest point filed under the following year. */
const FIRST_YEARS = { ext_debt: 2006, reserves: 1995 } as const;
type Family = keyof typeof FIRST_YEARS;
const SHEETS = { ext_debt: "ED-GEO-Tb1", reserves: "GIR (eng) " } as const;
const DEBT_GROUPS: readonly ExternalPositionIndicator[] = ["ext_debt.government", "ext_debt.central_bank", "ext_debt.banks", "ext_debt.companies", "ext_debt.intercompany"];
const RESERVE_PARTS: readonly ExternalPositionIndicator[] = ["reserves.fx", "reserves.gold", "reserves.sdr"];
/** The five debt groups add up to the total to within rounding of the published cells. */
const DEBT_TOLERANCE = new D("0.05");
/** The two reserve parts left out (IMF position, other assets) make up the gap; the observed range is -2.5 to +13.1. */
const RESERVES_TOLERANCE = new D(30);
/** Gold is NBG's published zero until 2023 and positive from 2024. */
const FIRST_GOLD_YEAR = 2024;
/** What NBG shows, as published: closed year-end values, which a later file must not change. */
const ANCHORS: readonly (readonly [ExternalPositionIndicator, number, string])[] = [
  ["ext_debt.total", 2025, "27046.9"], ["ext_debt.government", 2025, "9202.9"], ["reserves.total", 2025, "6159.3"],
  ["reserves.total", 1995, "196.2"],
];

const familyOf = (indicatorId: string): Family => (indicatorId.startsWith("ext_debt.") ? "ext_debt" : "reserves");
const sourceFor = (indicatorId: string) => (familyOf(indicatorId) === "ext_debt" ? EXTERNAL_POSITION_SOURCES[0] : EXTERNAL_POSITION_SOURCES[1]);
/** The last year each family serves: the latest year among its facts. */
const lastYears = (facts: readonly ExternalPositionFact[]) => {
  const last = (family: Family) => Math.max(...facts.filter(f => familyOf(f.indicatorId) === family).map(f => f.year));
  return { ext_debt: last("ext_debt"), reserves: last("reserves") };
};

/** Every key the serving package must contain, exactly once, from each family's first year to its last. */
export function expectedExternalPositionKeys(lastYear: Readonly<Record<Family, number>>): Set<string> {
  const keys = new Set<string>();
  for (const indicatorId of EXTERNAL_POSITION_INDICATORS) {
    const family = familyOf(indicatorId);
    for (const year of range(FIRST_YEARS[family], lastYear[family])) keys.add(`${indicatorId}:${year}`);
  }
  return keys;
}

export function validateExternalPositionFacts(facts: readonly ExternalPositionFact[]): void {
  const lastYear = lastYears(facts);
  const expected = expectedExternalPositionKeys(lastYear);
  /** The one period end each family has in its last year: 31 December, or the single latest point inside that year. */
  const latestPeriod = new Map<Family, string>();
  const values = new Map<string, Decimal>();
  for (const fact of facts) {
    const key = externalPositionFactKey(fact);
    if (!EXTERNAL_POSITION_INDICATORS.includes(fact.indicatorId)) throw new Error(`Invalid external position identity: ${key}`);
    if (!expected.has(key)) throw new Error(`External position observation outside the approved coverage: ${key}`);
    if (values.has(key)) throw new Error(`Duplicate external position observation: ${key}`);
    const family = familyOf(fact.indicatorId);
    if (fact.unit !== "usd_million" || fact.basis !== "actual" || fact.valueStatus !== "official" || fact.sourceId !== sourceFor(fact.indicatorId) || fact.sourceSheet !== SHEETS[family]
      || !/^[A-Z]+\d+$/.test(fact.sourceCell) || !/^\d{4}-\d{2}-\d{2}$/.test(fact.lastReviewedAt)) throw new Error(`Invalid external position source contract: ${key}`);
    if (fact.year === lastYear[family]) {
      if (!new RegExp(`^${fact.year}-\\d{2}-\\d{2}$`).test(fact.periodEnd) || (latestPeriod.get(family) ?? fact.periodEnd) !== fact.periodEnd) throw new Error(`Unexpected external position period end: ${key} ${fact.periodEnd}`);
      latestPeriod.set(family, fact.periodEnd);
    } else if (fact.periodEnd !== `${fact.year}-12-31`) throw new Error(`Unexpected external position period end: ${key} ${fact.periodEnd}`);
    let value: Decimal;
    try { value = new D(fact.value); } catch { throw new Error(`Invalid external position value: ${key}`); }
    if (!value.isFinite() || value.lt(0) || value.decimalPlaces() > 30) throw new Error(`External position value outside its range or database precision: ${key}`);
    // Round half-up from the value as Excel displays it (15 significant digits).
    if (fact.publishedValue !== value.toSignificantDigits(15).toFixed(1)) throw new Error(`External position published value does not match its stored value: ${key}`);
    values.set(key, value);
  }
  const missing = [...expected].filter(key => !values.has(key));
  if (missing.length) throw new Error(`Incomplete external position coverage: ${missing.length} missing, first ${missing[0]}`);
  const v = (indicatorId: string, year: number) => values.get(`${indicatorId}:${year}`)!;
  for (const year of range(FIRST_YEARS.ext_debt, lastYear.ext_debt)) {
    if (DEBT_GROUPS.reduce((sum, id) => sum.plus(v(id, year)), new D(0)).minus(v("ext_debt.total", year)).abs().gt(DEBT_TOLERANCE)) throw new Error(`External position debt groups differ from total debt: ${year}`);
  }
  for (const year of range(FIRST_YEARS.reserves, lastYear.reserves)) {
    if (year < FIRST_GOLD_YEAR ? !v("reserves.gold", year).isZero() : !v("reserves.gold", year).gt(0)) throw new Error(`External position gold is not as published: ${year}`);
    if (v("reserves.total", year).minus(RESERVE_PARTS.reduce((sum, id) => sum.plus(v(id, year)), new D(0))).abs().gt(RESERVES_TOLERANCE)) throw new Error(`External position reserves residual is too large: ${year}`);
  }
  for (const [indicatorId, year, published] of ANCHORS) if (facts.find(f => f.indicatorId === indicatorId && f.year === year)!.publishedValue !== published) throw new Error(`External position anchor value changed: ${indicatorId}:${year}`);
  if (!EXTERNAL_POSITION_SOURCES.every(id => facts.some(f => f.sourceId === id))) throw new Error("External position source missing from the serving package");
}
