import { ELECTRICITY_BUYERS_TOTAL_ID, type ClientElectricityBuyersData } from "../data/electricityBuyers/types";
import { message } from "../i18n/messages";
import type { Presentation } from "../i18n/types";
import { buildElectricityBuyersModel } from "./electricityBuyers";
import type { ElectricityBuyersState } from "./electricityBuyersState";
import { applySignedAmountFormat, buildWorkbookExportModel, type WorkbookExportModel, type WorkbookPublicSource } from "./workbookModel";

/** The selected rows in GWh, citing ESCO's yearly balance for each year shown. */
export function buildElectricityBuyersWorkbookModel(input: { data: ClientElectricityBuyersData; state: ElectricityBuyersState; sources: readonly WorkbookPublicSource[]; siteOrigin: string; top?: number }, presentation: Presentation): WorkbookExportModel {
  const model = buildElectricityBuyersModel(input.data, input.state, presentation, input.top);
  const title = message(presentation.messages, "energyFood.page.electricity-users.title");
  const sources = model.selectedCount === 0 ? [] : input.sources
    .map(source => ({ ...source, years: source.years.filter(year => model.years.includes(year)) }))
    .filter(source => source.years.length > 0);
  const exportModel = buildWorkbookExportModel({
    locale: presentation.locale, filenameBase: "electricity-users", title, view: title, groupLabel: title, years: model.years,
    measure: { kind: "amount", unitLabel: model.unit.label, readableScale: model.unit.divisor }, totalId: ELECTRICITY_BUYERS_TOTAL_ID, includeTotalsInAnalysis: true, showChangeColumn: false,
    series: model.selectedIds.map(id => ({
      id, kind: id === ELECTRICITY_BUYERS_TOTAL_ID ? "total" : "item", label: model.series.find(item => item.id === id)!.label, parentLabel: null,
      pointsByYear: Object.fromEntries(model.years.map(year => [year, { amountGel: model.valuesByEntity[id][year], basis: "actual" as const }])),
    })), sources, siteOrigin: input.siteOrigin,
  });
  // The shared builder names the value column as lari; these values are GWh.
  exportModel.analysis.headers[3] = model.unit.label;
  exportModel.readable.subtitle = `${model.range.start}–${model.range.end} · ${model.unit.label}`;
  const values = model.selectedIds.flatMap(id => model.years.map(year => model.valuesByEntity[id][year])).filter((value): value is number => value !== null);
  applySignedAmountFormat(exportModel, values, model.unit);
  return exportModel;
}
