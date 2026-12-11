import Decimal from "decimal.js";
import { ENERGY_FOOD_INDICATORS, ENERGY_FOOD_UNIT_DECIMALS, energyFoodBalanceYears, energyFoodFactKey, energyFoodIndicatorUnit, energyFoodSources, type EnergyFoodFact, type EnergyFoodIndicator } from "./types";

const D = Decimal.clone({ precision: 50, rounding: Decimal.ROUND_HALF_UP });
const range = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i);
const group = (id: EnergyFoodIndicator) => id.split(".")[0] as "energy" | "electricity" | "food" | "farming";
const FOOD_SHEETS: Record<string, string> = {
  wheat: "Wheat", maize: "Maize", potato: "Potato", vegetables: "Vegetables", grapes: "Grapes", meat: "Meat", beef: "Beef", pork: "Pork",
  sheep_goat_meat: "Sheep and Goat Meat", poultry_meat: "Poultry Meat", milk: "Milk and Milk Products", eggs: "Egg",
};
/** Each farming list heading's workbook (source `geostat_farming_<key>`) and sheet. */
const FARMING_SOURCES: Record<string, [string, string]> = {
  output: ["general", "AG. output"], livestock: ["livestock_numbers", "Number of livestock"], products: ["livestock_products", "Livestock products"], price: ["prices", "Prices"],
};
const PERMANENT_CROPS = new Set(["grapes", "apples", "peaches", "tangerines", "hazelnuts", "walnuts"]);
const farmingSource = (id: EnergyFoodIndicator): [string, string] => {
  const [, kind, item] = id.split(".");
  if (kind === "harvest") return PERMANENT_CROPS.has(item) ? ["permanent_crops", "Permanent Crops production"] : ["annual_crops", "Production"];
  return FARMING_SOURCES[kind];
};
/** First years, pinned as the first-year check (the research package's `FIRST_BALANCE_YEAR` and so on); the last years are what the files print. */
const FIRST_BALANCE_YEAR = 2013;
const WIND_FIRST_YEAR = 2016;
const FIRST_FOOD_YEAR = 2014;
const farmingFirstYear = (id: EnergyFoodIndicator) => (id.startsWith("farming.output.") ? 2010 : id.startsWith("farming.price.") ? 2014 : 2006);
/** The last year each table prints, as the facts carry it: the energy balance (one value for energy and electricity), the food balance sheets, and each farming workbook. */
export type EnergyFoodLastYears = { balance: number; food: number; farming: Record<string, number> };
export function energyFoodLastYears(facts: readonly Pick<EnergyFoodFact, "indicatorId" | "year">[]): EnergyFoodLastYears {
  const last = { balance: 0, balanceEnergy: 0, balanceElectricity: 0, food: 0, farming: {} as Record<string, number> };
  for (const { indicatorId, year } of facts) {
    const kind = group(indicatorId);
    if (kind === "farming") last.farming[farmingSource(indicatorId)[0]] = Math.max(last.farming[farmingSource(indicatorId)[0]] ?? 0, year);
    else if (kind === "food") last.food = Math.max(last.food, year);
    else if (kind === "energy") last.balanceEnergy = Math.max(last.balanceEnergy, year);
    else last.balanceElectricity = Math.max(last.balanceElectricity, year);
  }
  // One balance of one year holds the energy and the electricity workbook, so they end in the same year.
  if (last.balanceEnergy !== last.balanceElectricity) throw new Error(`Energy and food energy and electricity end in different years: ${last.balanceEnergy} and ${last.balanceElectricity}`);
  return { balance: last.balanceEnergy, food: last.food, farming: last.farming };
}
/** Each indicator's published years: its pinned first year to the last year its table prints (research package coverage.csv). */
const years = (id: EnergyFoodIndicator, last: EnergyFoodLastYears) => {
  if (group(id) === "farming") return range(farmingFirstYear(id), last.farming[farmingSource(id)[0]] ?? 0);
  if (group(id) === "food") return range(FIRST_FOOD_YEAR, last.food);
  return range(id === "electricity.production.wind" ? WIND_FIRST_YEAR : FIRST_BALANCE_YEAR, last.balance);
};
/** A year is preliminary where its file says so (a starred year heading, a note in a balance workbook); only an energy row may be a dash. */
const statusAllowed = (fact: EnergyFoodFact) => group(fact.indicatorId) === "energy" || group(fact.indicatorId) === "electricity"
  ? ["published", "preliminary", "no_flow"].includes(fact.valueStatus)
  : ["published", "preliminary"].includes(fact.valueStatus);

/** Every key the serving package must contain, exactly once. */
export function expectedEnergyFoodKeys(last: EnergyFoodLastYears): Set<string> {
  const keys = new Set<string>();
  for (const indicatorId of ENERGY_FOOD_INDICATORS) for (const year of years(indicatorId, last)) keys.add(`${indicatorId}:${year}`);
  return keys;
}

/**
 * Decimals Geostat displays a fixed-precision cell with. A `General` cell has no
 * fixed precision (it shows the stored value), so it is checked at the call site.
 */
export function energyFoodDisplayDecimals(numberFormat: string): number {
  // "#,##0.0;[Red]#,##0.0" only recolours negatives, so its first section sets the precision; "#\ ##0.0" groups thousands with a space.
  const match = /^(?:#,##|#\\ ##)?0(?:\.(0+))?$/.exec(numberFormat.split(";")[0]);
  if (!match) throw new Error(`Unexpected energy and food number format: ${numberFormat}`);
  return match[1]?.length ?? 0;
}

const expectedSource = (fact: EnergyFoodFact) => {
  const kind = group(fact.indicatorId);
  if (kind === "farming") return `geostat_farming_${farmingSource(fact.indicatorId)[0]}`;
  return kind === "food" ? "geostat_food_balance_sheets" : `geostat_energy_balance_${fact.year}_${kind === "energy" ? "aggregated" : "electricity"}`;
};
const sheetMatches = (fact: EnergyFoodFact) => {
  const kind = group(fact.indicatorId);
  if (kind === "farming") return fact.sourceSheet === farmingSource(fact.indicatorId)[1];
  return kind === "energy" ? fact.sourceSheet === "KTOE" : kind === "electricity" ? /^GWh&TJ$/i.test(fact.sourceSheet) : fact.sourceSheet === FOOD_SHEETS[fact.indicatorId.split(".")[2]];
};

export function validateEnergyFoodFacts(facts: readonly EnergyFoodFact[]): void {
  if (!facts.length) throw new Error("Energy and food has no observations");
  const last = energyFoodLastYears(facts);
  const expected = expectedEnergyFoodKeys(last);
  const sources = energyFoodSources(energyFoodBalanceYears(facts));
  const seen = new Set<string>();
  for (const fact of facts) {
    const key = energyFoodFactKey(fact);
    if (!ENERGY_FOOD_INDICATORS.includes(fact.indicatorId)) throw new Error(`Invalid energy and food identity: ${key}`);
    if (!expected.has(key)) throw new Error(`Energy and food observation outside the approved coverage: ${key}`);
    if (seen.has(key)) throw new Error(`Duplicate energy and food observation: ${key}`);
    const unit = energyFoodIndicatorUnit(fact.indicatorId);
    if (
      fact.unit !== unit || fact.basis !== "actual" || !statusAllowed(fact) || fact.sourceId !== expectedSource(fact) ||
      !sources.includes(fact.sourceId) || !sheetMatches(fact) || !/^[A-Z]+\d+$/.test(fact.sourceCell) || !/^\d{4}-\d{2}-\d{2}$/.test(fact.lastReviewedAt)
    ) throw new Error(`Invalid energy and food source contract: ${key}`);
    let value: Decimal;
    try { value = new D(fact.value); } catch { throw new Error(`Invalid energy and food value: ${key}`); }
    if (!value.isFinite() || value.decimalPlaces() > 20) throw new Error(`Energy and food value outside its range or database precision: ${key}`);
    if (unit === "percent" ? !value.gt(0) : value.lt(0) && fact.indicatorId !== "energy.supply.electricity") throw new Error(`Energy and food value outside its range or database precision: ${key}`);
    if (fact.valueStatus === "no_flow" && !value.isZero()) throw new Error(`Energy and food no-flow value is not zero: ${key}`);
    let published: Decimal;
    try { published = new D(fact.publishedValue); } catch { throw new Error(`Invalid energy and food published value: ${key}`); }
    // The client prints every value with its unit's decimals, so a published value with more would be shown rounded.
    if (published.decimalPlaces() > ENERGY_FOOD_UNIT_DECIMALS[fact.unit]) throw new Error(`Invalid energy and food published value, more decimals than its unit shows: ${key}`);
    // Excel keeps 15 significant digits, so the stored value is cut to 15 before it is shown.
    const stored = value.toSignificantDigits(15);
    // A General cell shows the stored value as is (a General farm price is written with its unit's two decimals); any other format rounds it half-up to the format's decimals.
    const shown = fact.sourceNumberFormat === "General" ? stored : stored.toDecimalPlaces(energyFoodDisplayDecimals(fact.sourceNumberFormat));
    if (!shown.eq(published)) throw new Error(`Energy and food published value does not match its stored value: ${key}`);
    // Food ratios publish as whole numbers. Cells formatted "0" round a decimal (47.1 shows 47); General cells show the stored value, which is then an integer.
    if (unit === "percent" && (!published.isInteger() || (fact.sourceNumberFormat === "General" && !value.isInteger()))) throw new Error(`Invalid energy and food ratio, not a whole number: ${key}`);
    seen.add(key);
  }
  const missing = [...expected].filter(key => !seen.has(key));
  if (missing.length) throw new Error(`Incomplete energy and food coverage: ${missing.length} missing, first ${missing[0]}`);
  for (const id of sources.filter(id => id !== "geostat_energy_efficiency")) if (!facts.some(f => f.sourceId === id)) throw new Error(`Energy and food source missing from the serving package: ${id}`);
  // A file marks a whole year of a table as preliminary or not: the rows of one workbook and year agree (a dash is no flow, not a status).
  const statuses = new Map<string, Set<string>>();
  for (const fact of facts.filter(f => f.valueStatus !== "no_flow")) {
    const id = `${fact.sourceId}:${fact.year}`;
    statuses.set(id, (statuses.get(id) ?? new Set()).add(fact.valueStatus));
  }
  for (const [id, set] of statuses) if (set.size > 1) throw new Error(`Energy and food rows of one workbook and year differ in preliminary status: ${id}`);
}
