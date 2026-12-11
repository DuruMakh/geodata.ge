import type { ClientTradeProductsData } from "../data/tradeProducts/importTradeProducts";
import { TRADE_PRODUCT_SOURCES } from "../data/tradeProducts/types";
import { message } from "../i18n/messages";
import type { Presentation } from "../i18n/types";
import { workbookMessage } from "../i18n/workbook";
import { markTradePreliminary, tradePreliminary } from "./tradeOverview";
import { buildTradeProductsModel, tradeProductLabel } from "./tradeProducts";
import { TRADE_PRODUCT_TOTAL_ID, type TradeProductsState } from "./tradeProductsState";
import { applySignedAmountFormat, buildWorkbookExportModel, EXACT_SIGNED_FORMAT, mergeSourcesByHref, withAbsoluteUrls, type WorkbookExportModel, type WorkbookPublicSource, type WorkbookSeries } from "./workbookModel";

export function buildTradeProductsWorkbookModel(input: { data: ClientTradeProductsData; state: TradeProductsState; sources: readonly WorkbookPublicSource[]; siteOrigin: string }, presentation: Presentation): WorkbookExportModel {
  const model = buildTradeProductsModel(input.data, input.state, presentation);
  const t = (key: string) => message(presentation.messages, `trade.${key}`);
  const entities = new Map(input.data.entities.map(entity => [entity.id, entity]));
  const domestic = Boolean(input.data.measures);
  const filenames = new Set<string>();
  for (const id of model.selectedIds) {
    if (domestic) { filenames.add(id === TRADE_PRODUCT_TOTAL_ID ? "domestic-export-country-2014-2026.xlsx" : "domestic-exports-by-4-digit-2014-2026.xlsx"); continue; }
    if (id === TRADE_PRODUCT_TOTAL_ID) { filenames.add("ftrade_1995-2026.xlsx"); continue; }
    const entity = entities.get(id)!;
    const sourceId = TRADE_PRODUCT_SOURCES[entity.sourceBlock][input.state.measure === "trade.exports" ? "export" : "import"];
    filenames.add(`${sourceId.replace("geostat_trade_", "").replace("-eng", "_eng")}.xlsx`);
  }
  const sources = input.sources.filter(source => filenames.has(source.downloadHref.split("/").at(-1)!));
  const series: WorkbookSeries[] = model.selectedIds.map(id => {
    const entity = entities.get(id);
    return { id, kind: id === TRADE_PRODUCT_TOTAL_ID ? "total" : "item", label: entity ? tradeProductLabel(entity, presentation, input.data) : t("partners.total"), parentLabel: t(`indicator.${input.state.measure}`), pointsByYear: Object.fromEntries(model.years.map(year => [year, { amountGel: model.valuesByEntity[id][year], basis: model.valuesByEntity[id][year] === null ? "not_available" as const : "actual" as const }])) };
  });
  const exportModel = buildWorkbookExportModel({
    locale: presentation.locale, filenameBase: domestic ? "trade-domestic-products" : "trade-products", title: t(domestic ? "domestic.productsTitle" : "products.title"), view: t(`indicator.${input.state.measure}`), groupLabel: t(`indicator.${input.state.measure}`), years: model.years,
    measure: { kind: "amount", unitLabel: model.unit.label, readableScale: model.unit.divisor }, totalId: TRADE_PRODUCT_TOTAL_ID, includeTotalsInAnalysis: true, showChangeColumn: false,
    series, sources, siteOrigin: input.siteOrigin,
  });
  exportModel.sources = withAbsoluteUrls(mergeSourcesByHref(sources, source => {
    const active = source.years.filter(year => model.years.includes(year));
    return active.length ? active : source.years;
  }), input.siteOrigin);
  exportModel.readable.subtitle = `${t(`indicator.${input.state.measure}`)} · ${model.range.start}–${model.range.end} · ${model.unit.label}${input.data.sourceBlock ? "" : ` · ${t("products.historicalNote")}`} · ${t("products.workbookNote")}`;
  const values = model.selectedIds.flatMap(id => model.years.map(year => model.valuesByEntity[id][year])).filter((value): value is number => value !== null);
  applySignedAmountFormat(exportModel, values, model.unit);
  exportModel.analysis.headers[3] = t("workbook.amount");
  exportModel.analysis.headers.push(t("workbook.publication"));
  // A preliminary figure (Geostat's starred year) says so; Geostat marks no other status.
  const preliminary = markTradePreliminary(exportModel, series, tradePreliminary({ nationalFacts: input.data.nationalFacts, preliminaryYears: input.data.preliminaryYears, totalId: TRADE_PRODUCT_TOTAL_ID, measure: input.state.measure }));
  const unspecified = t("publicationUnspecified"), marked = workbookMessage(presentation.locale, "workbook.preliminary");
  exportModel.analysis.rows = exportModel.analysis.rows.map((row, index) => [...row, preliminary[index] ? marked : unspecified]);
  exportModel.analysis.numericFormats = { 4: EXACT_SIGNED_FORMAT };
  return exportModel;
}
