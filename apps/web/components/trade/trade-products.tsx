"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { updatedDate } from "../../lib/explorer/coverageLabel";
import type { ClientTradeProductsData } from "../../lib/data/tradeProducts/importTradeProducts";
import { TRADE_PRODUCT_MEASURES, tradeProductBlockYears } from "../../lib/data/tradeProducts/types";
import { buildTradeProductsModel, tradeProductColor, tradeProductLabel } from "../../lib/explorer/tradeProducts";
import { TRADE_PRODUCT_TOTAL_ID, tradeProductsCrawlStates } from "../../lib/explorer/tradeProductsState";
import { buildTradeProductsWorkbookModel } from "../../lib/explorer/tradeProductsWorkbook";
import { formatInUnit } from "../../lib/explorer/format";
import { rangeFromPatch } from "../../lib/explorer/periodRange";
import type { WorkbookExportModel, WorkbookPublicSource } from "../../lib/explorer/workbookModel";
import { publicLabel } from "../../lib/i18n/labels";
import { message } from "../../lib/i18n/messages";
import { workbookMessage } from "../../lib/i18n/workbook";
import { tradePreliminary, tradePreliminaryYearsShown } from "../../lib/explorer/tradeOverview";
import { pageHref } from "../../lib/i18n/routes";
import { useI18n } from "../../lib/i18n/provider";
import type { Presentation } from "../../lib/i18n/types";
import { ModeTabs } from "../explorer-shell/mode-tabs";
import { ExplorerHeading } from "../explorer-shell/explorer-heading";
import { ExcelDownloadButton } from "../explorer/excel-download-button";
import { EditorialLineChart } from "../main-explorer/editorial-line-chart";
import { ChartSelectionAids } from "../explorer-shell/chart-selection-aids";
import { ChartShareButton } from "../explorer-shell/chart-share-button";
import { CrawlTables, useCrawlModels } from "../explorer-shell/crawl-tables";
import { ExplorerTable } from "../main-explorer/explorer-table";
import { RangeStrip } from "../main-explorer/range-strip";
import { Callout, SourceNote, SwatchBar, TextTab } from "../ui/editorial";
import { TablePager, useTablePage } from "./table-pager";
import { TradePartnersRanking } from "./trade-partners-ranking";
import { TradeProductsPicker } from "./trade-products-picker";
import { useTradeProductsState } from "./use-trade-products-state";

/**
 * Each measure with every product over its years, for the data-table block (CrawlTables; its first tables keep the largest):
 * built from the props alone, so a click never rebuilds them.
 */
export function tradeProductsCrawlModels(data: ClientTradeProductsData, sources: readonly WorkbookPublicSource[], siteOrigin: string, presentation: Presentation): WorkbookExportModel[] {
  return tradeProductsCrawlStates(data).map(state => buildTradeProductsWorkbookModel({ data, state, sources, siteOrigin }, presentation));
}

export function TradeProducts({ data, sources, lastReviewedAt, siteOrigin }: { data: ClientTradeProductsData; sources: WorkbookPublicSource[]; lastReviewedAt: string; siteOrigin: string }) {
  const domestic = Boolean(data.measures);
  const presentation = useI18n(), { locale, messages, englishLabels } = presentation;
  const t = (key: string) => message(messages, `trade.products.${key}`);
  const { state, selectionReset, update } = useTradeProductsState(data);
  // Inside Domestic exports the page carries every section's tables, so this section builds none.
  const crawlModels = useCrawlModels(() => (domestic ? [] : tradeProductsCrawlModels(data, sources, siteOrigin, presentation)));
  const model = useMemo(() => buildTradeProductsModel(data, state, presentation), [data, state, presentation]);
  const entities = useMemo(() => new Map(data.entities.map(entity => [entity.id, entity])), [data]);
  const labels = useMemo(() => new Map([[TRADE_PRODUCT_TOTAL_ID, message(messages, "trade.partners.total")], ...data.entities.map(entity => [entity.id, tradeProductLabel(entity, presentation, data)] as const)]), [data, presentation, messages]);
  const [picker, setPicker] = useState<{ view: "categories" | "selected"; opener: HTMLElement } | null>(null);
  useEffect(() => {
    const close = () => setPicker(null);
    window.addEventListener("popstate", close); window.addEventListener("hashchange", close);
    return () => { window.removeEventListener("popstate", close); window.removeEventListener("hashchange", close); };
  }, []);
  const measureLabel = message(messages, `trade.indicator.${state.measure}`);
  const { page, pageCount, setPage, pageItems } = useTablePage(state.selectedIds, model.selectedCount);
  const pageIds = pageItems(model.selectedIds);
  // A preliminary year (Geostat stars it) is marked in the table and named in the source note, as on Economic sectors.
  const preliminary = tradePreliminary({ nationalFacts: data.nationalFacts, preliminaryYears: data.preliminaryYears, totalId: TRADE_PRODUCT_TOTAL_ID, measure: state.measure }), preliminaryYears = tradePreliminaryYearsShown(model.years, model.selectedIds, preliminary), preliminaryLabel = workbookMessage(locale, "workbook.preliminary");
  const rows = pageIds.map(id => ({ itemId: id, kaLabel: labels.get(id)!, color: tradeProductColor(id), valuesByYear: model.valuesByEntity[id], preliminaryByYear: Object.fromEntries(model.years.map(year => [year, preliminary(id, year)])) }));
  const total = rows.find(row => row.itemId === TRADE_PRODUCT_TOTAL_ID) ?? null;
  const lineSeries = useMemo(() => model.selectedIds.map(id => ({ id, label: labels.get(id)!, color: tradeProductColor(id), vals: model.years.map(year => model.valuesByEntity[id][year]) })), [model, labels]);
  const valueLabel = useCallback((value: number) => `${formatInUnit(value, model.unit)} ${model.unit.label}`, [model.unit]);
  const chart = useMemo(() => <EditorialLineChart years={model.years} series={lineSeries} share={false} unit={model.unit} shareLabel={measureLabel} showAxisUnit={false} formatTooltipValue={valueLabel} />, [model, lineSeries, measureLabel, valueLabel]);
  const table = <ExplorerTable caption={`${t("title")} · ${measureLabel} · ${model.unit.label} · ${model.range.start}–${model.range.end}`} rows={rows.filter(row => row.itemId !== TRADE_PRODUCT_TOTAL_ID)} totalRow={total} showTotal={Boolean(total)} totalFirst wrapRowLabels rowLabelsLocalized years={model.years} firstColumnLabel={t("series")} unit={model.unit} share={false} showChangeColumn={false} preliminaryLabel={preliminaryLabel} shareValueForYear={() => null} />;
  const shareAction = model.selectedCount ? <ChartShareButton title={domestic ? message(messages, "trade.domestic.productsTitle") : t("title")} caption={`${measureLabel} · ${model.unit.label} · ${model.range.start}–${model.range.end}`}
    legend={lineSeries.map(({ label, color }) => ({ label, color }))} source={message(messages, "trade.sourceNote")} chart={chart} period={`${model.range.start}-${model.range.end}`} /> : undefined;
  return <div data-testid="trade-products" className="@container">
    {!domestic ? <ExplorerHeading>{t("title")}</ExplorerHeading> : null}
    <div className={`mb-4 flex flex-wrap items-center ${domestic ? "justify-end" : "justify-between"} gap-3`}>
      {!domestic ? <div role="group" aria-label={t("measure")} className="flex items-center gap-5">{TRADE_PRODUCT_MEASURES.map(id => <TextTab key={id} label={message(messages, `trade.indicator.${id}`)} active={state.measure === id} onClick={() => update(previous => ({ ...previous, measure: id }), true)} testId={`trade-products-measure-${id}`} />)}</div> : null}
      <button type="button" data-testid="trade-products-add" onClick={event => setPicker({ view: "categories", opener: event.currentTarget })} className="flex min-h-11 cursor-pointer items-center gap-2 border border-[var(--control)] px-3 text-[0.8125rem] font-medium hover:bg-[var(--tint)]"><Plus size={16} aria-hidden />{t("add")}</button>
    </div>
    {selectionReset ? <p role="status" data-testid="trade-products-selection-reset" className="mb-3 text-xs text-[var(--accent)]">{t("selectionReset")}</p> : null}
    <section data-testid="chart-panel" data-mode={state.mode} data-measure={state.measure} data-unit="usd" data-selected-count={model.selectedCount} className="border-t border-[var(--ink)] pt-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ModeTabs value={state.mode} onChange={mode => update(previous => ({ ...previous, mode }), true)} />
        <div className="flex flex-wrap items-center gap-3"><span data-testid="trade-products-unit" className="text-[11px] text-[var(--muted)]">{measureLabel} · {model.unit.label}</span><ExcelDownloadButton compact testId="trade-products-excel-download" disabled={!model.selectedCount} onDownload={async () => {
          const { downloadWorkbook } = await import("../../lib/explorer/workbookWriter.client");
          await downloadWorkbook(buildTradeProductsWorkbookModel({ data, state, sources, siteOrigin }, presentation));
        }} /></div>
      </div>
      {!model.selectedCount ? <div className="my-5"><Callout testId="no-selection-callout">{t("emptySelection")}</Callout></div>
        : state.mode === "line" ? <div className="mt-4" data-testid="trade-products-plot">{chart}</div>
        : <div data-testid="trade-products-table" data-page={page + 1}>{table}
          <TablePager label={t("tablePages")} summary={`${t("selected")} · ${model.selectedCount}`} page={page} pageCount={pageCount} onPage={setPage} previous={t("previous")} next={t("next")} testIdPrefix="trade-products-table" />
        </div>}
      {/* Directly after the plot, before the chips: the readout CSS and the return pill look for the chart as the previous sibling. With more than ten products the chips name the selection, so the legend is left out. */}
      <ChartSelectionAids series={lineSeries} chartShown={state.mode === "line"} share={false} unit={model.unit} formatValue={valueLabel} />
      <div data-testid="trade-products-selection" className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] leading-tight">
        {model.selectedIds.slice(0, 4).map((id, index) => {
          const entity = entities.get(id), name = entity ? publicLabel(locale, id, entity.labelKa, englishLabels) : labels.get(id)!;
          return <button key={id} type="button" data-testid="trade-products-selected-label" data-series-id={id} title={labels.get(id)} aria-label={`${t("remove")} ${labels.get(id)}`} onClick={() => update(previous => ({ ...previous, selectedIds: previous.selectedIds.filter(value => value !== id) }), true)} className={`${index >= 2 ? "hidden min-[768px]:flex" : "flex"} h-9 max-w-[230px] cursor-pointer items-center gap-1.5 border border-[var(--control)] px-2 min-[768px]:h-7 hover:bg-[var(--tint)]`}>
            <SwatchBar color={tradeProductColor(id)} /><span className="min-w-0 truncate">{name}</span>{entity ? <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--muted)]">{entity.code}{data.sourceBlock ? "" : ` · ${tradeProductBlockYears(entity.sourceBlock, data.years.at(-1))}`}</span> : null}<X size={12} className="shrink-0" aria-hidden />
          </button>;
        })}
        {model.selectedCount > 2 ? <button type="button" data-testid="trade-products-more" onClick={event => setPicker({ view: "selected", opener: event.currentTarget })} className={`${model.selectedCount <= 4 ? "min-[768px]:hidden" : ""} h-9 cursor-pointer px-1 text-[var(--accent)] min-[768px]:h-7`}><span className="min-[768px]:hidden">+{model.selectedCount - 2}</span><span className="hidden min-[768px]:inline">+{model.selectedCount - 4}</span> {t("more")}</button> : null}
      </div>
      <RangeStrip years={data.years.filter(year => year >= model.range.min && year <= model.range.max)} range={model.range} onChange={patch => update(previous => ({ ...previous, range: rangeFromPatch(model.range, patch) }))} />
    </section>
    <div className="mt-[18px]"><SourceNote testId="source-label" action={shareAction}>{message(messages, "trade.sourceNote")} · {model.range.start}–{model.range.end}{preliminaryYears.length ? ` · ${preliminaryLabel}: ${preliminaryYears.join(", ")}` : null} · <span className="whitespace-nowrap">{updatedDate(lastReviewedAt, locale)}</span><Link href={pageHref("/methodology/trade", locale)} prefetch={false} className="ml-2 text-[var(--accent)] underline underline-offset-4">{message(messages, "trade.methodology")}</Link></SourceNote><p className="mt-2 max-w-[850px] text-[11px] leading-relaxed text-[var(--muted)]">{domestic ? message(messages, "trade.domestic.productDefinitions") : `${data.sourceBlock ? "" : `${t("historicalNote")} `}${t("definitions")}`}</p></div>
    <TradePartnersRanking key={`${state.measure}:${model.range.end}`} model={model} tab="products" measure={state.measure} pageSize={25} />
    {picker ? <TradeProductsPicker data={data} model={model} selectedIds={state.selectedIds} initialView={picker.view} returnFocusTo={picker.opener} onApply={selectedIds => update(previous => ({ ...previous, selectedIds }), true)} onClose={() => setPicker(null)} /> : null}
    {domestic ? null : <CrawlTables models={crawlModels} />}
  </div>;
}
