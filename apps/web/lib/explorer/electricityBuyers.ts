import { ELECTRICITY_BUYERS_TOTAL_ID, type ClientElectricityBuyersData, type ElectricityBuyerEntity } from "../data/electricityBuyers/types";
import type { ExternalRankingRow } from "../../components/external/external-ranking";
import type { Presentation } from "../i18n/types";
import { publicLabel } from "../i18n/labels";
import { message } from "../i18n/messages";
import { distinctSeriesColors, INK, stableSeriesColor } from "./colors";
import { endYearTop, remainderValue } from "./endYearTop";
import type { ValueUnit } from "./format";
import { resolveRange, type ResolvedPeriodRange } from "./periodRange";
import { electricityBuyersCoverage, OTHER_COMPANIES_ID, type ElectricityBuyersState } from "./electricityBuyersState";

export { OTHER_COMPANIES_ID };
export const ELECTRICITY_BUYERS_SECTIONS = [{ id: "electricity-users", href: "/explorer/energy-food/electricity-users", labelKey: "common.electricityUsers" }] as const;
export const ELECTRICITY_BUYERS_TOP = 20;

export type ElectricityBuyerSeries = { id: string; label: string; color: string };
export type ElectricityBuyersModel = {
  years: number[]; range: ResolvedPeriodRange; unit: ValueUnit; selectedIds: string[];
  valuesByEntity: Record<string, Record<number, number | null>>;
  /** Each listed line's colour, distinct within the list. */
  colorById: Record<string, string>;
  /** The total, the end year's top companies (largest first), then Other companies when any company is left out. */
  series: ElectricityBuyerSeries[];
  /** `valueUsd` carries GWh: the ranking component's field name. */
  ranking: ExternalRankingRow[]; other: ExternalRankingRow | null;
  selectedCount: number; totalCount: number;
};

function electricityBuyerColor(id: string): string {
  return id === ELECTRICITY_BUYERS_TOTAL_ID ? INK : stableSeriesColor(id);
}

/**
 * The page's list is the end year's `top` companies with use above zero, ties named by label.
 * `top = Infinity` (the AI tables) lists every company ESCO printed in the range, zeros included, and no Other companies.
 */
export function buildElectricityBuyersModel(data: ClientElectricityBuyersData, state: ElectricityBuyersState, presentation: Presentation, top: number = ELECTRICITY_BUYERS_TOP): ElectricityBuyersModel {
  const range = resolveRange(state.range, electricityBuyersCoverage(data));
  const years = Array.from({ length: range.end - range.start + 1 }, (_, index) => range.start + index);
  const cells = new Map(data.facts.map(fact => [`${fact.entityId}:${fact.year}`, fact.value]));
  const value = (id: string, year: number) => cells.get(`${id}:${year}`) ?? null;
  const label = (entity: ElectricityBuyerEntity) => publicLabel(presentation.locale, entity.id, entity.labelKa, presentation.englishLabels);
  const total = data.entities.find(entity => entity.id === ELECTRICITY_BUYERS_TOTAL_ID)!;
  const companies = data.entities.filter(entity => entity.kind === "company");
  // Ties read in Georgian alphabetical order in both languages, so a language switch never changes who is named.
  const named = Number.isFinite(top)
    ? endYearTop(companies, id => value(id, range.end), top, entity => entity.labelKa, "ka")
    : endYearTop(companies.filter(entity => years.some(year => value(entity.id, year) !== null)), id => value(id, range.end) ?? 0, Infinity, label, presentation.locale, () => true);
  const namedIds = new Set(named.map(entity => entity.id));
  const withOther = Number.isFinite(top) && companies.some(entity => !namedIds.has(entity.id));
  const ids = [total, ...named].map(entity => entity.id).concat(withOther ? [OTHER_COMPANIES_ID] : []);
  // The palette has fewer colours than the AI tables' rows, so only the page's list is made distinct.
  const colorById = Number.isFinite(top) ? distinctSeriesColors(ids, electricityBuyerColor) : Object.fromEntries(ids.map(id => [id, electricityBuyerColor(id)]));
  const series: ElectricityBuyerSeries[] = [total, ...named].map(entity => ({ id: entity.id, label: label(entity), color: colorById[entity.id] }));
  if (withOther) series.push({ id: OTHER_COMPANIES_ID, label: message(presentation.messages, "energyFood.electricityUsers.others"), color: colorById[OTHER_COMPANIES_ID] });
  const selectedIds = ids.filter(id => state.selectedIds.includes(id));
  // Other companies is ESCO's total less the named companies, so the list always adds up to the total.
  // Rounded to ESCO's three decimals so the subtraction leaves no binary noise in the Excel cells.
  const otherValue = (year: number) => {
    const remainder = remainderValue(value(ELECTRICITY_BUYERS_TOTAL_ID, year), named.map(entity => value(entity.id, year)));
    return remainder === null ? null : Number(remainder.toFixed(3));
  };
  const valuesByEntity = Object.fromEntries(ids.map(id => [id, Object.fromEntries(years.map(year => [year, id === OTHER_COMPANIES_ID ? otherValue(year) : value(id, year)]))]));
  const unit: ValueUnit = { divisor: 1, decimals: 1, label: message(presentation.messages, "energyFood.unit.gwh") };
  const end = value(ELECTRICITY_BUYERS_TOTAL_ID, range.end);
  const share = (v: number | null) => v !== null && end !== null && end > 0 ? v / end : null;
  const ranking: ExternalRankingRow[] = named.filter(entity => value(entity.id, range.end) !== null).map((entity, index) => {
    const amount = value(entity.id, range.end);
    return { entityId: entity.id, label: label(entity), valueUsd: amount, share: share(amount), rank: index + 1, color: colorById[entity.id] };
  });
  const otherEnd = withOther ? otherValue(range.end) : null;
  const other = otherEnd === null ? null : { entityId: OTHER_COMPANIES_ID, label: series.at(-1)!.label, valueUsd: otherEnd, share: share(otherEnd), rank: null, color: series.at(-1)!.color };
  return { years, range, unit, selectedIds, valuesByEntity, colorById, series, ranking, other, selectedCount: selectedIds.length, totalCount: ids.length };
}
