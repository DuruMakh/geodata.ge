"use client";
import Link from "next/link";
import { useMemo } from "react";
import { unpackFacts, type FactsInput } from "../../lib/data/packedFacts";
import { ELECTRICITY_BUYERS_TOTAL_ID, type ClientElectricityBuyersData } from "../../lib/data/electricityBuyers/types";
import { buildElectricityBuyersModel } from "../../lib/explorer/electricityBuyers";
import { electricityBuyersCoverage, electricityBuyersCrawlStates, parseElectricityBuyersHash, serializeElectricityBuyersHash } from "../../lib/explorer/electricityBuyersState";
import { buildElectricityBuyersWorkbookModel } from "../../lib/explorer/electricityBuyersWorkbook";
import { rangeFromPatch, resolveRange } from "../../lib/explorer/periodRange";
import { formatInUnit } from "../../lib/explorer/format";
import { updatedDate } from "../../lib/explorer/coverageLabel";
import type { WorkbookPublicSource } from "../../lib/explorer/workbookModel";
import { message } from "../../lib/i18n/messages";
import { pageHref } from "../../lib/i18n/routes";
import { useI18n } from "../../lib/i18n/provider";
import { ModeTabs } from "../explorer-shell/mode-tabs";
import { ExplorerHeading } from "../explorer-shell/explorer-heading";
import { ExplorerWorkspace } from "../explorer-shell/explorer-workspace";
import { LatestValueLine } from "../explorer-shell/latest-value-line";
import { SeriesAside } from "../explorer-shell/series-aside";
import { EditorialLineChart } from "../main-explorer/editorial-line-chart";
import { ChartSelectionAids } from "../explorer-shell/chart-selection-aids";
import { ChartShareButton } from "../explorer-shell/chart-share-button";
import { CrawlTables, useCrawlModels } from "../explorer-shell/crawl-tables";
import { ExplorerTable } from "../main-explorer/explorer-table";
import { RangeStrip } from "../main-explorer/range-strip";
import { ExcelDownloadButton } from "../explorer/excel-download-button";
import { Callout, SourceNote } from "../ui/editorial";
import { useHashState } from "../explorer-shell/use-hash-state";
import { MoneyFromAbroadSeriesPanel } from "../external/money-from-abroad-series-panel";
import { ExternalRanking } from "../external/external-ranking";

type ElectricityUsersData = Omit<ClientElectricityBuyersData, "facts"> & { facts: FactsInput<ClientElectricityBuyersData["facts"][number]> };

/** ESCO's direct buyers: the total, the end year's top 20 companies and Other companies, with the end year's ranking below. */
export function ElectricityUsers({ data: input, sources, lastReviewedAt, siteOrigin }: { data: ElectricityUsersData; sources: WorkbookPublicSource[]; lastReviewedAt: string; siteOrigin: string }) {
  const data = useMemo(() => ({ ...input, facts: unpackFacts(input.facts) }), [input]);
  const presentation = useI18n(), { locale, messages } = presentation;
  const t = (key: string, values?: Record<string, string | number>) => message(messages, `energyFood.${key}`, values);
  const { state, update } = useHashState(data, parseElectricityBuyersHash, serializeElectricityBuyersHash), model = buildElectricityBuyersModel(data, state, presentation);
  const label = (id: string) => model.series.find(item => item.id === id)!.label;
  // Every company over every year, for the crawl tables: built from the props alone, so a click never rebuilds them.
  const crawlModels = useCrawlModels(() => electricityBuyersCrawlStates(data).map(crawl =>
    buildElectricityBuyersWorkbookModel({ data, state: crawl, sources, siteOrigin, top: Infinity }, presentation)));
  const title = t("page.electricity-users.title");
  const rows = model.selectedIds.map(id => ({ itemId: id, kaLabel: label(id), color: model.colorById[id], valuesByYear: model.valuesByEntity[id] }));
  const total = rows.find(row => row.itemId === ELECTRICITY_BUYERS_TOTAL_ID) ?? null;
  const downloadAction = <ExcelDownloadButton testId="electricity-users-excel-download" disabled={!model.selectedCount} onDownload={async () => {
    const { downloadWorkbook } = await import("../../lib/explorer/workbookWriter.client");
    await downloadWorkbook(buildElectricityBuyersWorkbookModel({ data, state, sources, siteOrigin }, presentation));
  }} />;
  const valueLabel = (value: number) => `${formatInUnit(value, model.unit)} ${model.unit.label}`;
  // The line under the title is the total in the latest year published, whatever range is chosen.
  const latest = data.facts.filter(fact => fact.entityId === ELECTRICITY_BUYERS_TOTAL_ID).sort((a, b) => a.year - b.year).at(-1)!;
  const lineSeries = model.selectedIds.map(id => ({ id, label: label(id), color: model.colorById[id], vals: model.years.map(year => model.valuesByEntity[id][year]) }));
  const chart = <EditorialLineChart years={model.years} series={lineSeries} share={false} unit={model.unit} shareLabel={title} showAxisUnit={false} formatTooltipValue={valueLabel} />;
  const shareAction = model.selectedCount ? <ChartShareButton title={title} caption={`${model.unit.label} · ${model.range.start}–${model.range.end}`}
    legend={lineSeries.map(({ label, color }) => ({ label, color }))} source={t("electricityUsers.sourceNote")} chart={chart} period={`${model.range.start}-${model.range.end}`} /> : undefined;
  return <div data-testid="electricity-users" className="@container">
    <ExplorerHeading>{title}</ExplorerHeading>
    <LatestValueLine testId="electricity-users-latest" measure={t("latest.electricity-users")} period={latest.year} value={valueLabel(latest.value)} />
    <ExplorerWorkspace>
      <div className="flex min-w-0 flex-col">
        <section data-testid="chart-panel" data-mode={state.mode} data-unit="gwh" className="border-t border-[var(--ink)] pt-4">
          <div className="flex flex-wrap items-end justify-between gap-3"><ModeTabs value={state.mode} onChange={mode => update(s => ({ ...s, mode }), true)} /><span className="text-[11px] text-[var(--muted)]">{model.unit.label}</span></div>
          {!model.selectedCount ? <div className="mt-5"><Callout testId="no-selection-callout">{t("electricityUsers.emptySelection")}</Callout></div>
            : state.mode === "line" ? <div className="mt-5">{chart}</div>
            : <ExplorerTable caption={`${title} · ${model.unit.label} · ${model.range.start}–${model.range.end}`} rows={rows.filter(row => row.itemId !== ELECTRICITY_BUYERS_TOTAL_ID)} totalRow={total} showTotal={Boolean(total)} totalFirst wrapRowLabels rowLabelsLocalized years={model.years} firstColumnLabel={t("series")} unit={model.unit} share={false} showChangeColumn={false} shareValueForYear={() => null} />}
          <ChartSelectionAids series={lineSeries} chartShown={state.mode === "line"} share={false} unit={model.unit} formatValue={valueLabel} />
          <RangeStrip years={electricityBuyersCoverage(data).years} range={model.range} onChange={patch => update(s => ({ ...s, range: rangeFromPatch(resolveRange(s.range, electricityBuyersCoverage(data)), patch) }))} />
        </section>
        <div className="mt-[18px]"><SourceNote testId="source-label" action={shareAction}>{t("electricityUsers.sourceNote")} · {model.range.start}–{model.range.end} · {updatedDate(lastReviewedAt, locale)}
          <Link href={pageHref("/methodology/energy-food", locale)} prefetch={false} className="ml-2 text-[var(--accent)] underline underline-offset-4">{t("methodology")}</Link>
        </SourceNote></div>
      </div>
      <SeriesAside label={message(messages, "controls.series")}><MoneyFromAbroadSeriesPanel model={model} totalId={ELECTRICITY_BUYERS_TOTAL_ID} onSelectionChange={selectedIds => update(s => ({ ...s, selectedIds }), true)} downloadAction={downloadAction} /></SeriesAside>
    </ExplorerWorkspace>
    <ExternalRanking key={model.range.end} testId="electricity-users" data={{ "end-year": model.range.end }} title={t("electricityUsers.rankingTitle", { year: model.range.end })} itemLabel={t("electricityUsers.company")} shareLabel={t("electricityUsers.share")} note={t("electricityUsers.shareNote")} empty={t("electricityUsers.noRanking")} rows={model.ranking} other={model.other} unit={model.unit} />
    <CrawlTables models={crawlModels} />
  </div>;
}
