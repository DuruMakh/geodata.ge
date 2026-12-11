import fs from "node:fs/promises";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { loadTradeDomesticData, toClientTradeDomesticData, validateTradeDomesticData } from "../../lib/data/tradeDomestic/importTradeDomestic";
import type { TradeDomesticAcceptance } from "../../lib/data/tradeDomestic/types";
import { toClientTradeOverviewFact } from "../../lib/data/tradeOverview/importTradeOverview";
import type { TradeOverviewFact } from "../../lib/data/tradeOverview/types";
import { toClientTradePartnersData } from "../../lib/data/tradePartners/importTradePartners";
import { toClientTradeProductsData } from "../../lib/data/tradeProducts/importTradeProducts";
import { DEFAULT_TRADE_PARTNERS_STATE } from "../../lib/explorer/tradePartnersState";
import { DEFAULT_TRADE_PRODUCTS_STATE } from "../../lib/explorer/tradeProductsState";
import { buildTradeOverviewWorkbookExportModel } from "../../lib/explorer/tradeOverviewWorkbook";
import { buildTradePartnersWorkbookModel } from "../../lib/explorer/tradePartnersWorkbook";
import { buildTradeProductsWorkbookModel } from "../../lib/explorer/tradeProductsWorkbook";
import { crawlCaption } from "../../lib/explorer/crawlTables";
import { getMessages } from "../../lib/i18n/messages.server";
import { I18nProvider } from "../../lib/i18n/provider";
import { tradeFixtureFacts } from "../data/tradeOverview/fixtures";
import { tradePartnerEntities, tradePartnerFacts, tradePartnerNationalFacts } from "../data/tradePartners/fixtures";
import { tradeProductEntities, tradeProductFacts, tradeProductNationalFacts } from "../data/tradeProducts/fixtures";

// ---- Geostat's January edition stars the new year: a preliminary year in the CSVs is marked on the pages and in Excel ----
// (Today's data has none; the pages and workbooks of today's data are unchanged, which the other trade tests pin.)

const preliminaryIn = <T extends { year: number; publicationStatus: string }>(facts: T[], year: number): T[] => facts.map(fact => fact.year === year ? { ...fact, publicationStatus: "preliminary" } : fact);
const site = "https://fiscal.ge";
async function presentation(locale: "en" | "ka") {
  return { locale, englishLabels: { "partner.1995-2025.643": "Russia", "partner.1995-2025.530": "Netherlands Antilles", "group.eu": "European Union (EU)", "group.oecd": "OECD", ...Object.fromEntries(tradeProductEntities().map(entity => [entity.id, entity.sourceLabelEn])) }, messages: await getMessages(locale, ["trade", "workbook", "controls", "main", "format", "common"]) };
}

test("the client data carry a preliminary year only when there is one", () => {
  const national = tradePartnerNationalFacts();
  expect(national.map(toClientTradeOverviewFact).some(fact => "preliminary" in fact)).toBe(false);
  expect(toClientTradePartnersData({ entities: tradePartnerEntities(), facts: tradePartnerFacts() }, national)).not.toHaveProperty("preliminaryYears");
  const marked = preliminaryIn(national, 2025).map(toClientTradeOverviewFact);
  expect(marked.filter(fact => fact.preliminary).map(fact => fact.year)).toEqual(marked.filter(fact => fact.year === 2025).map(() => 2025));
  expect(toClientTradePartnersData({ entities: tradePartnerEntities(), facts: preliminaryIn(tradePartnerFacts(), 2025) }, national).preliminaryYears).toEqual([2025]);
  expect(toClientTradeProductsData({ entities: tradeProductEntities(), facts: preliminaryIn(tradeProductFacts(), 2025) }, national, "a".repeat(64)).preliminaryYears).toEqual([2025]);
});

test.each(["en", "ka"] as const)("%s overview workbook marks the preliminary year's cells, publication status and subtitle", async locale => {
  const p = await presentation(locale), label = p.messages["workbook.preliminary"], unspecified = p.messages["trade.publicationUnspecified"];
  const facts = preliminaryIn(tradeFixtureFacts(), 2025).map(toClientTradeOverviewFact);
  const model = buildTradeOverviewWorkbookExportModel({ facts, state: { mode: "table", selectedIds: ["trade.exports", "trade.balance"], range: { kind: "manual", start: 2024, end: 2025 } }, sources: [], siteOrigin: site }, p);
  expect(model.readable.subtitle).toMatch(new RegExp(` · ${label}: 2025$`));
  expect(model.readable.rows.map(row => [row.basisByYear[2024], row.basisByYear[2025]])).toEqual([["actual", "preliminary"], ["actual", "preliminary"]]);
  expect(model.analysis.rows.map(row => [row[0], row.at(-1)])).toEqual([[2024, unspecified], [2024, unspecified], [2025, label], [2025, label]]);
  // The basis stays actual: preliminary is the publication status, not a plan.
  expect(model.analysis.rows.every(row => row[4] === p.messages["workbook.actual"])).toBe(true);
  // The page's hidden tables name the year as the Excel subtitle does.
  expect(crawlCaption(model)).toContain(`${label}: 2025`);
});

test("partners and products workbooks mark breakdown rows by their own years and the total by the national figure", async () => {
  const p = await presentation("en"), label = p.messages["workbook.preliminary"], unspecified = p.messages["trade.publicationUnspecified"];
  // The breakdown file stars 2025; the national overview already confirmed it, so the total is not preliminary.
  const partners = toClientTradePartnersData({ entities: tradePartnerEntities(), facts: preliminaryIn(tradePartnerFacts(), 2025) }, tradePartnerNationalFacts());
  const state = { ...DEFAULT_TRADE_PARTNERS_STATE, measure: "trade.exports" as const, selectedIds: ["goods.total", "partner.1995-2025.643"], range: { kind: "manual" as const, start: 2024, end: 2025 } };
  const model = buildTradePartnersWorkbookModel({ data: partners, state, sources: [], siteOrigin: site }, p);
  expect(model.analysis.rows.map(row => [row[0], row[2], row.at(-1)])).toEqual([[2024, "Georgia total", unspecified], [2024, "Russia", unspecified], [2025, "Georgia total", unspecified], [2025, "Russia", label]]);
  expect(model.readable.subtitle).toContain(` · ${label}: 2025`);
  // And the national total marks itself when the overview stars the year.
  const both = toClientTradePartnersData({ entities: tradePartnerEntities(), facts: preliminaryIn(tradePartnerFacts(), 2025) }, preliminaryIn(tradePartnerNationalFacts(), 2025));
  expect(buildTradePartnersWorkbookModel({ data: both, state, sources: [], siteOrigin: site }, p).analysis.rows.filter(row => row[0] === 2025).map(row => row.at(-1))).toEqual([label, label]);
  const products = toClientTradeProductsData({ entities: tradeProductEntities(), facts: preliminaryIn(tradeProductFacts(), 2025) }, preliminaryIn(tradeProductNationalFacts(), 2025), "a".repeat(64));
  const productModel = buildTradeProductsWorkbookModel({ data: products, state: { ...DEFAULT_TRADE_PRODUCTS_STATE, selectedIds: ["goods.total", "goods.hs4.2020-2025.8703"], range: { kind: "manual", start: 2024, end: 2025 } }, sources: [], siteOrigin: site }, p);
  expect(productModel.analysis.rows.map(row => [row[0], row.at(-1)])).toEqual(productModel.analysis.rows.map(row => [row[0], row[0] === 2025 ? label : unspecified]));
  expect(productModel.readable.subtitle).toContain(` · ${label}: 2025`);
});

test("a preliminary domestic year loads, and its workbooks say so", async () => {
  const domestic = await loadTradeDomesticData(), report = JSON.parse(await fs.readFile(path.resolve(process.cwd(), "../../data/reports/trade-domestic-validation.json"), "utf8")) as TradeDomesticAcceptance;
  const last = Math.max(...report.years), data = { ...domestic, facts: preliminaryIn(domestic.facts, last) };
  expect(() => validateTradeDomesticData(data, report)).not.toThrow();
  const client = toClientTradeDomesticData(data, [] as TradeOverviewFact[]), p = await presentation("en"), label = p.messages["workbook.preliminary"];
  expect(client.countries.preliminaryYears).toEqual([last]);
  expect(client.national.filter(fact => fact.preliminary).every(fact => fact.year === last)).toBe(true);
  const model = buildTradeOverviewWorkbookExportModel({ facts: client.national, state: { mode: "table", selectedIds: ["trade.domestic_exports"], range: { kind: "manual", start: last - 1, end: last } }, sources: [], siteOrigin: site }, p);
  expect(model.analysis.rows.map(row => row.at(-1))).toEqual([p.messages["trade.publicationUnspecified"], label]);
});

test.each(["en", "ka"] as const)("%s pages name the preliminary year in the source note, as Economic sectors does", async locale => {
  const [{ TradeOverview }, { TradePartners }, { TradeProducts }] = await Promise.all([import("../../components/trade/trade-overview"), import("../../components/trade/trade-partners"), import("../../components/trade/trade-products")]);
  const p = await presentation(locale), note = `${p.messages["workbook.preliminary"]}: 2025`;
  const national = preliminaryIn(tradePartnerNationalFacts(), 2025);
  const sourceNotes = (element: React.ReactElement) => [...renderToStaticMarkup(<I18nProvider {...p}>{element}</I18nProvider>).matchAll(/data-testid="source-label"[\s\S]*?<\/p>|data-testid="source-label"[\s\S]*?<\/div>/g)].map(match => match[0]);
  const pages = [
    <TradeOverview key="overview" facts={national.map(toClientTradeOverviewFact)} sources={[]} lastReviewedAt="2026-10-08" siteOrigin={site} />,
    <TradePartners key="partners" data={toClientTradePartnersData({ entities: tradePartnerEntities(), facts: tradePartnerFacts() }, national)} sources={[]} lastReviewedAt="2026-10-08" siteOrigin={site} />,
    <TradeProducts key="products" data={toClientTradeProductsData({ entities: tradeProductEntities(), facts: tradeProductFacts() }, national, "a".repeat(64))} sources={[]} lastReviewedAt="2026-10-08" siteOrigin={site} />,
  ];
  for (const page of pages) expect(sourceNotes(page).join(" "), String(page.key)).toContain(note);
  // Without a preliminary year, no note.
  expect(sourceNotes(<TradeOverview facts={tradePartnerNationalFacts().map(toClientTradeOverviewFact)} sources={[]} lastReviewedAt="2026-10-08" siteOrigin={site} />).join(" ")).not.toContain(note);
});
