import { type ClientTradeOverviewFact, type TradeChartIndicator } from "../data/tradeOverview/types";
import type { Presentation } from "../i18n/types";
import { message } from "../i18n/messages";
import { workbookMessage } from "../i18n/workbook";
import { INK } from "./colors";
import { unitFor, type ValueUnit } from "./format";
import { resolveRange, type ResolvedPeriodRange } from "./periodRange";
import { tradeOverviewCoverage, tradeOverviewIndicators, type TradeOverviewState } from "./tradeOverviewState";
import type { WorkbookExportModel, WorkbookSeries } from "./workbookModel";

// The domestic series take palette colours of their own: blue is Imports and brown the Balance on the Overview (U21-10).
export const TRADE_OVERVIEW_COLORS: Record<TradeChartIndicator, string> = { "trade.turnover": INK, "trade.exports": "#1F6E56", "trade.imports": "#3D5A98", "trade.balance": "#8A7B65", "trade.domestic_exports": "#4A707A", "trade.reexports": "#A5822B" };
export type TradeOverviewModel = {
  years: number[]; range: ResolvedPeriodRange; unit: ValueUnit; selectedIds: TradeChartIndicator[];
  valuesByIndicator: Record<TradeChartIndicator, Record<number, number | null>>;
  endValues: Record<TradeChartIndicator, number | null>; balanceValues: Array<number | null>;
};
export function buildTradeOverviewModel(facts: readonly ClientTradeOverviewFact[], state: TradeOverviewState, presentation: Presentation): TradeOverviewModel {
  const range = resolveRange(state.range, tradeOverviewCoverage(facts));
  const years = Array.from({ length: range.end - range.start + 1 }, (_, i) => range.start + i);
  const byCell = new Map(facts.map(f => [`${f.indicatorId}:${f.year}`, f.valueUsd]));
  const indicators = tradeOverviewIndicators(facts);
  const valuesByIndicator = Object.fromEntries(indicators.map(id => [id, Object.fromEntries(years.map(year => [year, byCell.get(`${id}:${year}`) ?? null]))])) as TradeOverviewModel["valuesByIndicator"];
  const allValues = indicators.flatMap(id => years.map(year => valuesByIndicator[id][year]).filter((v): v is number => v !== null));
  const billion = allValues.some(value => Math.abs(value) >= 1_000_000_000);
  const unit = unitFor(allValues, { divisor: billion ? 1_000_000_000 : 1_000_000, label: message(presentation.messages, billion ? "trade.unit.billion" : "trade.unit.million"), decimals: 1 });
  unit.decimals = Math.max(1, unit.decimals);
  return { range, years, unit, selectedIds: indicators.filter(id => state.selectedIds.includes(id)), valuesByIndicator,
    endValues: Object.fromEntries(indicators.map(id => [id, valuesByIndicator[id][range.end]])) as TradeOverviewModel["endValues"],
    balanceValues: years.map(year => valuesByIndicator["trade.balance"]?.[year] ?? null),
  };
}

/**
 * Whether a figure on a trade page is preliminary in its source (Geostat stars a preliminary year): a national total by
 * its own fact, a breakdown series by its data's preliminary years. On the overview every series is national; elsewhere
 * `totalId` names the national row, whose figure is the `measure` total.
 */
export function tradePreliminary(input: { nationalFacts: readonly ClientTradeOverviewFact[]; preliminaryYears?: readonly number[]; totalId?: string; measure?: string }): (id: string, year: number) => boolean {
  const national = new Set(input.nationalFacts.filter(fact => fact.preliminary).map(fact => `${fact.indicatorId}:${fact.year}`)), years = new Set(input.preliminaryYears);
  return (id, year) => input.totalId === undefined ? national.has(`${id}:${year}`) : id === input.totalId ? national.has(`${input.measure}:${year}`) : years.has(year);
}

/** The years among `years` in which a selected series is preliminary, for the source note and the workbook subtitle. */
export function tradePreliminaryYearsShown(years: readonly number[], ids: readonly string[], preliminary: (id: string, year: number) => boolean): number[] {
  return years.filter(year => ids.some(id => preliminary(id, year)));
}

/**
 * Marks a trade workbook's preliminary figures as Economic sectors marks its own: each such readable cell, and the
 * subtitle's years (` · Preliminary: 2026`). Returns each Data-sheet row's mark, in that sheet's order (year, then
 * `series` as the model was built from them), for the workbook's publication column.
 */
export function markTradePreliminary(model: WorkbookExportModel, series: readonly WorkbookSeries[], preliminary: (id: string, year: number) => boolean): boolean[] {
  const { years, rows } = model.readable;
  const marked = (item: WorkbookSeries, year: number) => preliminary(item.id, year) && item.pointsByYear[year]?.amountGel != null;
  series.forEach((item, index) => { for (const year of years) if (marked(item, year)) rows[index]!.basisByYear[year] = "preliminary"; });
  const shown = years.filter(year => series.some(item => marked(item, year)));
  if (shown.length) model.readable.subtitle += ` · ${workbookMessage(model.locale, "workbook.preliminary")}: ${shown.join(", ")}`;
  return years.flatMap(year => series.filter(item => item.pointsByYear[year]).map(item => marked(item, year)));
}
