import { ELECTRICITY_BUYERS_TOTAL_ID, type ClientElectricityBuyersData } from "../data/electricityBuyers/types";
import { refitRange, type PeriodRange } from "./periodRange";
import { parseYearRangeKeys, writeYearRangeKeys } from "./urlState";

export type ElectricityBuyersState = { mode: "line" | "table"; range: PeriodRange; selectedIds: string[] };
export const DEFAULT_ELECTRICITY_BUYERS_STATE: ElectricityBuyersState = { mode: "line", range: { kind: "all" }, selectedIds: [ELECTRICITY_BUYERS_TOTAL_ID] };
/** The page's own series: every company outside the end year's top 20, as ESCO's total less the named ones. */
export const OTHER_COMPANIES_ID = "electricity_buyer.others";

export function electricityBuyersCoverage(data: ClientElectricityBuyersData) {
  const years = [...new Set(data.facts.map(fact => fact.year))].sort((a, b) => a - b);
  if (!years.length) throw new Error("No electricity buyer source years");
  return { min: years[0], max: years.at(-1)!, years };
}
/** Every id a saved view may select; the page keeps only those in its current list. */
function electricityBuyersSelectable(data: ClientElectricityBuyersData): string[] {
  return [...data.entities.map(entity => entity.id), OTHER_COMPANIES_ID];
}
/** The crawl tables' one state: every company and the total over every year (the caller builds it with top = Infinity, so no Other companies). */
export function electricityBuyersCrawlStates(data: ClientElectricityBuyersData): ElectricityBuyersState[] {
  return [{ mode: "line", range: { kind: "all" }, selectedIds: data.entities.map(entity => entity.id) }];
}
export function parseElectricityBuyersHash(hash: string, data: ClientElectricityBuyersData): ElectricityBuyersState {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const requested = params.has("sel") ? params.get("sel")!.split(",") : [ELECTRICITY_BUYERS_TOTAL_ID];
  return { mode: params.get("view") === "table" ? "table" : "line", range: refitRange(parseYearRangeKeys(params), electricityBuyersCoverage(data), { collapseToAll: true }), selectedIds: electricityBuyersSelectable(data).filter(id => requested.includes(id)) };
}
export function serializeElectricityBuyersHash(state: ElectricityBuyersState): string {
  const params = new URLSearchParams({ view: state.mode, sel: state.selectedIds.join(",") });
  writeYearRangeKeys(params, state.range);
  return params.toString();
}
