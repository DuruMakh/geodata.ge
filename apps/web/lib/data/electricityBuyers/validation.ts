import Decimal from "decimal.js";
import { ELECTRICITY_BUYERS_TOTAL_ID, ELECTRICITY_BUYERS_YEARS, electricityBuyerFactKey, type ElectricityBuyerEntity, type ElectricityBuyersData } from "./types";

/** The English names, sorted by id, as the acceptance report fingerprints them. */
export function electricityBuyersEnglishLabels(entities: readonly ElectricityBuyerEntity[], labels: Record<string, { text: string; reviewedAt: string }>): string {
  return JSON.stringify(Object.fromEntries([...entities].sort((a, b) => a.id.localeCompare(b.id, "en")).map(entity => {
    const entry = labels[entity.id];
    if (!entry?.text || !/^\d{4}-\d{2}-\d{2}$/.test(entry.reviewedAt)) throw new Error(`Electricity buyer English label missing: ${entity.id}`);
    return [entity.id, { text: entry.text, reviewedAt: entry.reviewedAt }];
  })));
}

/**
 * One fact per buyer and year 2019–2025, non-negative, one decimal or ESCO's three; every year has ESCO's total and its
 * buyers add up to it within the printed rounding (0.05 GWh per row).
 */
export function validateElectricityBuyersData({ entities, facts }: ElectricityBuyersData): void {
  const kinds = new Map(entities.map(entity => [entity.id, entity.kind]));
  if (kinds.size !== entities.length || entities[0]?.id !== ELECTRICITY_BUYERS_TOTAL_ID || entities[0].kind !== "total") throw new Error("Electricity buyer catalogue duplicate or total not first");
  for (const entity of entities) {
    // A few buyers' names are printed in Latin letters ("RMG Cooper", "Weekend"), so the Georgian label need only be present.
    if (!/^electricity_buyer\.[a-z0-9_]+$/.test(entity.id) || !entity.labelKa.trim()) throw new Error(`Electricity buyer catalogue entry mismatch: ${entity.id}`);
  }
  const keys = new Set<string>();
  const sums = new Map<number, { total: Decimal | null; rows: Decimal; count: number }>();
  for (const fact of facts) {
    const key = electricityBuyerFactKey(fact), kind = kinds.get(fact.entityId);
    if (!kind || keys.has(key)) throw new Error(`Electricity buyer identity or duplicate mismatch: ${key}`);
    if (!Number.isInteger(fact.year) || fact.year < ELECTRICITY_BUYERS_YEARS.first || fact.year > ELECTRICITY_BUYERS_YEARS.last) throw new Error(`Electricity buyer year outside coverage: ${key}`);
    if (!/^\d+\.\d{1,3}$/.test(fact.value)) throw new Error(`Electricity buyer value mismatch: ${key}`);
    if (fact.valueStatus !== "printed" && fact.valueStatus !== "summed_months" || !fact.sourceId || !fact.document || !fact.page || !fact.line) throw new Error(`Electricity buyer source contract mismatch: ${key}`);
    keys.add(key);
    const year = sums.get(fact.year) ?? { total: null, rows: new Decimal(0), count: 0 };
    if (kind === "total") year.total = new Decimal(fact.value);
    else { year.rows = year.rows.plus(fact.value); year.count += 1; }
    sums.set(fact.year, year);
  }
  for (let year = ELECTRICITY_BUYERS_YEARS.first; year <= ELECTRICITY_BUYERS_YEARS.last; year++) {
    const sum = sums.get(year);
    if (!sum?.total || !sum.count) throw new Error(`Electricity buyers missing for ${year}`);
    if (sum.rows.minus(sum.total).abs().gt(new Decimal(0.05).times(sum.count))) throw new Error(`Electricity buyers ${year} add up to ${sum.rows.toFixed(1)}, ESCO prints ${sum.total.toFixed(1)}`);
  }
}
