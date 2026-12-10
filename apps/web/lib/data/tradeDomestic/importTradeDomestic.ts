import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { assertSameServedRows } from "../servedDataParity";
import { resolveServedDataSource } from "../servedDataSource";
import { toClientTradeOverviewFact } from "../tradeOverview/importTradeOverview";
import { TRADE_CHART_INDICATORS, tradePreliminaryYears, type ClientTradeOverviewFact, type TradeOverviewFact } from "../tradeOverview/types";
import { packTradePartnerFacts, roundTradeFactsToWholeDollars, roundTradeTotalsToWholeDollars, type ClientTradePartnersData } from "../tradePartners/importTradePartners";
import type { ClientTradeProductsData, ClientTradeProductFact } from "../tradeProducts/importTradeProducts";
import { PRODUCT_SOURCE_BLOCK, tradeProductBlockAllows, type TradeProductSourceBlock } from "../tradeProducts/types";
import { TRADE_DOMESTIC_DOCUMENT_IDS, TRADE_DOMESTIC_MEASURES, tradeDomesticFactKey, type TradeDomesticData, type TradeDomesticEntity, type TradeDomesticFact, type TradeDomesticAcceptance } from "./types";

const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
/**
 * The product block the domestic products are served from, read from the data: every product and product figure
 * carries the latest product block's identity (first reviewed as 2020-2025; it keeps that name as it gains years), and
 * every product year is one that block holds.
 */
function tradeDomesticProductBlock(data: TradeDomesticData): TradeProductSourceBlock {
  const products = new Set(data.entities.filter(entity => entity.kind === "product").map(entity => entity.id)), facts = data.facts.filter(fact => products.has(fact.entityId));
  const blocks = [...new Set([...data.entities.filter(entity => entity.kind === "product"), ...facts].map(row => row.sourceBlock))];
  if (blocks.length !== 1 || blocks[0] !== PRODUCT_SOURCE_BLOCK || facts.some(fact => !tradeProductBlockAllows(PRODUCT_SOURCE_BLOCK, fact.year))) throw new Error(`Domestic product scope mismatch: products are served from one block, ${PRODUCT_SOURCE_BLOCK}, in its years (found ${blocks.join(", ") || "none"}; years ${[...new Set(facts.map(fact => fact.year))].sort().join(", ")})`);
  return PRODUCT_SOURCE_BLOCK;
}
export function validateTradeDomesticData(data: TradeDomesticData, report: TradeDomesticAcceptance): void {
  const entities = new Map(data.entities.map(entity => [entity.id, entity])), keys = new Set<string>();
  if (entities.size !== data.entities.length || data.entities.filter(e => e.kind === "country").length !== report.countryEntities || data.entities.filter(e => e.kind === "product").length !== report.productEntities || !entities.has("goods.total")) throw new Error("Domestic catalogue coverage mismatch");
  for (const fact of data.facts) {
    const entity = entities.get(fact.entityId), refs = JSON.parse(fact.sourceRefs), key = tradeDomesticFactKey(fact);
    if (!entity || keys.has(key) || !TRADE_DOMESTIC_MEASURES.some(id => id === fact.indicatorId) || !report.years.includes(fact.year) || !new Decimal(fact.valueUsd).isFinite() || fact.unit !== "usd" || fact.basis !== "actual" || fact.valueStatus !== "numeric" || !["unspecified", "preliminary"].includes(fact.publicationStatus) || !TRADE_DOMESTIC_DOCUMENT_IDS[fact.sourceId] || refs[0]?.[0] !== fact.sourceId || refs.length !== (fact.indicatorId === "trade.reexports" ? 2 : 1)) throw new Error("Domestic canonical coverage/value/source mismatch");
    if (entity.kind === "product" && (!report.productYears.includes(fact.year) || fact.indicatorId !== "trade.domestic_exports")) throw new Error("Domestic product scope mismatch");
    if ((fact.indicatorId === "trade.reexports") !== (fact.role === "derived")) throw new Error("Domestic derivation role mismatch");
    keys.add(key);
  }
  tradeDomesticProductBlock(data);
  if (data.facts.filter(f => f.role === "derived").length !== report.derivedObservations || data.facts.filter(f => f.role !== "derived").length !== report.primaryObservations) throw new Error("Domestic observation inventory mismatch");
}
export async function loadTradeDomesticData(): Promise<TradeDomesticData> {
  const root = path.resolve(/* turbopackIgnore: true */ process.cwd(), "../..");
  const [bytes, catalogue, reportBytes] = await Promise.all([readFile(path.join(root, "data/imports/trade-domestic-annual.csv")), readFile(path.join(root, "data/taxonomy/trade-domestic.json")), readFile(path.join(root, "data/reports/trade-domestic-validation.json"), "utf8")]);
  const report = JSON.parse(reportBytes) as TradeDomesticAcceptance;
  if (report.status !== "passed" || report.scope !== "annual_domestic_exports" || report.canonicalSha256 !== hash(bytes) || report.catalogueSha256 !== hash(catalogue)) throw new Error("Domestic export acceptance/canonical/catalogue fingerprint mismatch");
  const rows = parse(bytes, { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
  const fields = ["entity_id", "year", "indicator_id", "value_usd", "unit", "basis", "value_status", "publication_status", "role", "source_id", "source_refs", "source_value", "source_unit", "source_label", "source_number_format", "source_block", "last_reviewed_at"];
  if (!rows.length || rows.some(row => fields.some(field => !(field in row)))) throw new Error("Domestic canonical fields missing");
  const facts = rows.map(row => ({ entityId: row.entity_id, year: Number(row.year), indicatorId: row.indicator_id as TradeDomesticFact["indicatorId"], valueUsd: new Decimal(row.value_usd).toFixed(), unit: row.unit as "usd", basis: row.basis as "actual", valueStatus: row.value_status as "numeric", publicationStatus: row.publication_status as TradeDomesticFact["publicationStatus"], role: row.role as TradeDomesticFact["role"], sourceId: row.source_id, sourceRefs: row.source_refs, sourceValue: row.source_value || null, sourceUnit: row.source_unit || null, sourceLabel: row.source_label || null, sourceNumberFormat: row.source_number_format || null, sourceBlock: row.source_block, lastReviewedAt: row.last_reviewed_at }));
  const data = { entities: JSON.parse(catalogue.toString("utf8")) as TradeDomesticEntity[], facts };
  validateTradeDomesticData(data, report); return data;
}
export function assertTradeDomesticParity(csv: TradeDomesticData, mirror: TradeDomesticData): void {
  assertSameServedRows("Domestic export catalogue", csv.entities, mirror.entities, entity => entity.id);
  const normalize = (facts: TradeDomesticFact[]) => facts.map(f => ({ ...f, valueUsd: new Decimal(f.valueUsd).toFixed() }));
  assertSameServedRows("Domestic export facts", normalize(csv.facts), normalize(mirror.facts), tradeDomesticFactKey);
}
let served: Promise<TradeDomesticData> | null = null;
export function loadServedTradeDomesticData(): Promise<TradeDomesticData> {
  served ??= (async () => {
    const csv = await loadTradeDomesticData();
    if (resolveServedDataSource() === "csv") return csv;
    const { loadTradeDomesticDataFromDb } = await import("../../db/servedDataDb");
    const mirror = await loadTradeDomesticDataFromDb(); assertTradeDomesticParity(csv, mirror); return mirror;
  })(); return served;
}
export function toClientTradeDomesticData(data: TradeDomesticData, national: readonly TradeOverviewFact[]): { national: ClientTradeOverviewFact[]; countries: ClientTradePartnersData; products: ClientTradeProductsData; englishLabels: Record<string, string> } {
  const totals: ClientTradeOverviewFact[] = data.facts.filter(f => f.entityId === "goods.total").map(f => ({ year: f.year, indicatorId: f.indicatorId, valueUsd: Number(f.valueUsd), ...(f.publicationStatus === "preliminary" ? { preliminary: true as const } : {}) }));
  const nationalYears = new Set(totals.map(f => f.year));
  // Rounded together, so the national re-exports stay total exports minus domestic exports to the dollar.
  const allNational = roundTradeTotalsToWholeDollars([...national.filter(f => f.indicatorId === "trade.exports" && nationalYears.has(f.year)).map(toClientTradeOverviewFact), ...totals]);
  const nationalFacts = allNational.filter(f => f.indicatorId !== "trade.exports");
  const countryEntities = data.entities.filter(e => e.kind === "country"), countryIds = new Set(countryEntities.map(e => e.id));
  const sourceBlock = tradeDomesticProductBlock(data);
  const productEntities = data.entities.filter(e => e.kind === "product").map(e => ({ id: e.id, sourceBlock, code: e.code ?? "", labelKa: e.labelKa, sourceLabelEn: e.labelEn, categoryId: e.categoryId!, aliasesKa: e.aliasesKa, aliasesEn: e.aliasesEn }));
  const indices = new Map(productEntities.map((e, index) => [e.id, index]));
  // Products with the remainder, and countries' domestic exports, each add up to the national total of a year.
  const productFacts = roundTradeFactsToWholeDollars(data.facts.filter(f => indices.has(f.entityId)).map((f): ClientTradeProductFact => [indices.get(f.entityId)!, f.year, 0, Number(f.valueUsd)]), ([, year]) => `${year}`, ([entity]) => productEntities[entity]!.id);
  const domesticExports = TRADE_CHART_INDICATORS.indexOf("trade.domestic_exports");
  const productYears = [...new Set(productFacts.map(f => f[1]))].sort((a, b) => a - b);
  return {
    national: allNational,
    countries: { entities: countryEntities.map(e => ({ id: e.id, kind: "country", sourceCode: e.code, labelKa: e.labelKa })), facts: roundTradeFactsToWholeDollars(packTradePartnerFacts(countryEntities, data.facts.filter(f => countryIds.has(f.entityId))), ([, year, measure]) => measure === domesticExports ? `${year}` : null, ([entity]) => countryEntities[entity]!.id), nationalFacts, measures: TRADE_DOMESTIC_MEASURES, ...tradePreliminaryYears(data.facts.filter(f => countryIds.has(f.entityId))) },
    products: { entities: productEntities, years: productYears, facts: productFacts, nationalFacts: nationalFacts.filter(f => f.indicatorId === "trade.domestic_exports" && productYears.includes(f.year)), sourceBlock, catalogueFingerprint: hash(JSON.stringify({ scope: "domestic-exports", entities: productEntities })), measures: ["trade.domestic_exports"], ...tradePreliminaryYears(data.facts.filter(f => indices.has(f.entityId))) },
    englishLabels: Object.fromEntries(data.entities.map(e => [e.id, e.labelEn])),
  };
}
