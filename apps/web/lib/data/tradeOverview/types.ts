export const TRADE_OVERVIEW_INDICATORS = ["trade.turnover", "trade.exports", "trade.imports", "trade.balance"] as const;
export type TradeOverviewIndicator = (typeof TRADE_OVERVIEW_INDICATORS)[number];
export const TRADE_DOMESTIC_OVERVIEW_INDICATORS = ["trade.exports", "trade.domestic_exports", "trade.reexports"] as const;
/** Every measure a trade chart can draw; its order is the measure index of the compact partner facts. */
export const TRADE_CHART_INDICATORS = [...TRADE_OVERVIEW_INDICATORS, "trade.domestic_exports", "trade.reexports"] as const;
export type TradeChartIndicator = (typeof TRADE_CHART_INDICATORS)[number];
export const TRADE_OVERVIEW_SOURCE = "geostat_trade_ftrade-1995-2026";
export const TRADE_OVERVIEW_DOCUMENT_ID = "source.geostat_trade_ftrade_1995_2026";
/** Geostat marks a preliminary whole year with a star ("2026*"); the research package lists such years per table. */
export type TradePublicationStatus = "unspecified" | "preliminary";
export const tradePublicationStatus = (layout: { preliminary_years?: string[] }, year: number | string): TradePublicationStatus =>
  layout.preliminary_years?.includes(String(year)) ? "preliminary" : "unspecified";
/** The years a page's breakdown facts are preliminary in, as the client data carries them: only when there is one, so today's pages are unchanged. */
export function tradePreliminaryYears(facts: readonly { year: number; publicationStatus: TradePublicationStatus }[]): { preliminaryYears?: number[] } {
  const years = [...new Set(facts.filter(fact => fact.publicationStatus === "preliminary").map(fact => fact.year))].sort((a, b) => a - b);
  return years.length ? { preliminaryYears: years } : {};
}
/** Where the overview's figures sit in the workbook, as the research package's layout reads it. */
export type TradeOverviewSourceLayout = { sheet: string; columns: Record<string, string>; exportRow: number; importRow: number };
export type TradeOverviewFact = {
  year: number;
  indicatorId: TradeOverviewIndicator;
  valueUsd: string;
  unit: "usd";
  basis: "actual";
  valueStatus: "numeric";
  publicationStatus: TradePublicationStatus;
  role: "total" | "derived";
  sourceId: string;
  sourceRefs: string;
  sourceValue: string | null;
  sourceUnit: string | null;
  sourceLabel: string | null;
  sourceNumberFormat: string | null;
  lastReviewedAt: string;
};
/** What the trade pages read of a national total; source and review metadata stay on the server. `preliminary` only on a preliminary figure. */
export type ClientTradeOverviewFact = Pick<TradeOverviewFact, "year"> & { indicatorId: TradeChartIndicator; valueUsd: number; preliminary?: true };
export type TradeOverviewAcceptance = {
  status: "passed";
  scope: "national_goods_overview";
  years: number[];
  primaryObservations: number;
  derivedObservations: number;
  sourceSha256: string;
  canonicalSha256: string;
  researchPackageStatus: string;
  outsideScopeHoldCount: number;
  sourceLayout: TradeOverviewSourceLayout;
  reviewedAt: string;
};
export function tradeOverviewFactKey(fact: Pick<TradeOverviewFact, "indicatorId" | "year">): string {
  return `${fact.indicatorId}:${fact.year}`;
}
