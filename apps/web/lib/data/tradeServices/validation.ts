import { createHash } from "node:crypto";
import Decimal from "decimal.js";
import * as XLSX from "xlsx";
import { serializeBomCsvRows } from "../csvEscape";
import { TRADE_OVERVIEW_INDICATORS } from "../tradeOverview/types";
import { TRADE_SERVICE_IDS, TRADE_SERVICES_BLOCK_FILES, TRADE_SERVICES_COUNTRY_SOURCES, TRADE_SERVICES_DOCUMENT_IDS, TRADE_SERVICES_FIELDS, TRADE_SERVICES_INPUT_FILES, TRADE_SERVICES_JOINT_CHECKS, TRADE_SERVICES_RESIDUAL_IDS, TRADE_SERVICES_RESEARCH, TRADE_SERVICES_SOURCES, tradeServicesFactKey, type TradeServicesAcceptance, type TradeServicesData } from "./types";

const D = Decimal.clone({ precision: 50 });
export const tradeServicesHash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
export const tradeServicesCatalogue = (data: TradeServicesData) => JSON.stringify(data.entities, null, 2) + "\n";
export function tradeServicesEnglishHash(labels: Record<string, string>, ids: readonly string[] = TRADE_SERVICE_IDS): string {
  return tradeServicesHash(JSON.stringify([...ids].sort().map(id => [id, labels[id]])));
}
export const tradeServicesLines = (facts: TradeServicesData["facts"]) => facts.map(f => [f.entityId, f.year, f.indicatorId, f.valueUsd, f.unit, f.basis, f.valueStatus, f.publicationStatus, f.role, f.sourceId, f.sourceRefs, f.sourceValue, f.sourceUnit, f.sourceLabel, f.sourceNumberFormat, f.sourceBlock, f.lastReviewedAt]);
export function tradeServicesCsv(data: TradeServicesData): string {
  return serializeBomCsvRows([TRADE_SERVICES_FIELDS, ...tradeServicesLines(data.facts)]);
}
export function validateTradeServicesData(data: TradeServicesData, report: TradeServicesAcceptance, englishLabels: Record<string, string>): void {
  // Years run from 2020 without a gap; every count follows from the facts, and the controls from the four (total and
  // three section) rows of each country table in each year. Every fact carries the one block identity (first reviewed as 2020-2024).
  const primaryFacts = data.facts.filter(f => f.role !== "derived"), blocks = [...new Set(primaryFacts.map(f => f.sourceBlock))], block = blocks[0] ?? "";
  if (report.status !== "passed" || report.scope !== "annual_services_types_and_countries" || report.countrySourcePolicy !== "published_country_totals" || report.years[0] !== 2020 || report.years.some((year, index) => year !== 2020 + index) || report.countryControlObservations !== 2 * 4 * report.years.length || report.reviewedAt !== data.facts.reduce((latest, f) => f.lastReviewedAt > latest ? f.lastReviewedAt : latest, "") || report.primaryObservations !== primaryFacts.length || report.numericObservations !== primaryFacts.filter(f => f.valueStatus === "numeric").length || report.unavailableObservations !== data.facts.filter(f => f.valueStatus === "not_applicable").length || report.derivedObservations !== data.facts.length - primaryFacts.length || report.outsideScopeHoldCount !== report.outsideScopeHolds.length || report.researchPackageStatus !== (report.outsideScopeHolds.length ? "requires_source_resolution" : "accepted") || blocks.length !== 1 || !/^2020-\d{4}$/.test(block)) throw new Error("Services acceptance inventory mismatch");
  // The catalogue holds exactly the served series: every entry has facts (the preparer checks it against the country tables).
  const entities = new Map(data.entities.map(e => [e.id, e])), servedIds = new Set(data.facts.map(f => f.entityId));
  if (entities.size !== data.entities.length || TRADE_SERVICE_IDS.some(id => !entities.has(id)) || data.entities.some(e => !servedIds.has(e.id)) || Object.values(TRADE_SERVICES_RESIDUAL_IDS).some(id => entities.get(id)?.kind !== "residual")) throw new Error("Services catalogue identity inventory mismatch");
  for (const entity of data.entities) {
    const kind = entity.id === "services.total" ? "national" : (TRADE_SERVICE_IDS as readonly string[]).includes(entity.id) ? "service_type" : new RegExp(`^partner\\.${block}\\.\\d{3}$`).test(entity.id) ? "country" : "residual";
    if (Object.keys(entity).length !== 4 || entity.kind !== kind || !entity.labelKa?.trim() || !entity.labelEn?.trim() || entity.labelEn !== englishLabels[entity.id]) throw new Error("Services catalogue labels/kind mismatch");
  }
  if (tradeServicesHash(tradeServicesCatalogue(data)) !== report.catalogueSha256 || tradeServicesEnglishHash(englishLabels, [...entities.keys()]) !== report.englishLabelsSha256) throw new Error("Services catalogue/English fingerprint mismatch");
  const named = Object.keys(report.inputSha256).map(name => name.slice(TRADE_SERVICES_RESEARCH.length + 1)), blockFile = (pattern: RegExp) => named.filter(name => pattern.test(name));
  if (Object.keys(report.sourceSha256).length !== 4 || Object.keys(TRADE_SERVICES_DOCUMENT_IDS).some(id => !/^[a-f0-9]{64}$/.test(report.sourceSha256[id] ?? "")) || Object.keys(report.inputSha256).length !== TRADE_SERVICES_INPUT_FILES.length + TRADE_SERVICES_BLOCK_FILES.length || TRADE_SERVICES_INPUT_FILES.some(name => !/^[a-f0-9]{64}$/.test(report.inputSha256[`${TRADE_SERVICES_RESEARCH}/${name}`] ?? "")) || TRADE_SERVICES_BLOCK_FILES.some(pattern => blockFile(pattern).length !== 1 || !blockFile(pattern)[0]!.endsWith(`-${block}.csv`) || !/^[a-f0-9]{64}$/.test(report.inputSha256[`${TRADE_SERVICES_RESEARCH}/${blockFile(pattern)[0]}`]!))) throw new Error("Services source/input fingerprints missing");
  // The recorded holds are exactly the package's unresolved-source-issues file: comparisons with the type-country table
  // (not served) of a served country or type in a served year.
  const holds = JSON.stringify({ status: "requires_publisher_resolution", issues: report.outsideScopeHolds }, null, 2) + "\n";
  if (tradeServicesHash(holds) !== report.inputSha256[`${TRADE_SERVICES_RESEARCH}/unresolved-source-issues.json`] || report.outsideScopeHolds.some(hold => !report.years.includes(Number(hold.year)) || hold.status !== "fail" || !Object.hasOwn(TRADE_SERVICES_JOINT_CHECKS, hold.check) || hold.family !== "services" || !["export", "import"].includes(hold.flow) || !(TRADE_SERVICES_JOINT_CHECKS[hold.check] === "country" ? ["country"] : ["national", "service_type"]).includes(entities.get(hold.item_id)?.kind ?? ""))) throw new Error("Services outside-scope hold fingerprint mismatch");
  const keys = new Set<string>(), sourceCells = new Set<string>(), facts = new Map(data.facts.map(f => [tradeServicesFactKey(f), f]));
  // Each country table closes with its residual rows: a country cell lies between the first data row and the last residual.
  const lastCountryRow = Object.fromEntries(["trade.exports", "trade.imports"].map(indicator => [indicator, Math.max(...data.facts.filter(f => f.indicatorId === indicator && entities.get(f.entityId)?.kind === "residual").map(f => Number((JSON.parse(f.sourceRefs) as string[][])[0]?.[2]?.replace(/^[A-Z]+/, ""))))]));
  for (const f of data.facts) {
    const key = tradeServicesFactKey(f), entity = entities.get(f.entityId), index = TRADE_SERVICE_IDS.findIndex(id => id === f.entityId);
    if (Object.keys(f).length !== TRADE_SERVICES_FIELDS.length || !entity || keys.has(key) || !report.years.includes(f.year) || !TRADE_OVERVIEW_INDICATORS.includes(f.indicatorId) || f.unit !== "usd" || f.basis !== "actual" || f.publicationStatus !== "unspecified" || !/^\d{4}-\d{2}-\d{2}$/.test(f.lastReviewedAt) || f.lastReviewedAt > report.reviewedAt) throw new Error(`Services canonical identity/status mismatch: ${key}`);
    keys.add(key);
    const primary = f.indicatorId === "trade.exports" || f.indicatorId === "trade.imports", countries = entity.kind === "country" || entity.kind === "residual";
    const unavailable = primary && (countries ? f.sourceValue === "-" : f.entityId === "services.maintenance_repair" && f.year === 2020 && f.indicatorId === "trade.exports");
    if (f.valueStatus !== (unavailable ? "not_applicable" : "numeric") || (f.valueUsd === null) !== unavailable) throw new Error(`Services missing-value mismatch: ${key}`);
    if (f.valueUsd !== null) {
      const value = new D(f.valueUsd);
      if (!value.isFinite() || value.decimalPlaces() > 20 || value.abs().gte("100000000000000000000")) throw new Error(`Services decimal precision mismatch: ${key}`);
    }
    if (primary) {
      const flow = f.indicatorId === "trade.exports" ? "export" : "import", source = (countries ? TRADE_SERVICES_COUNTRY_SOURCES : TRADE_SERVICES_SOURCES)[flow], row = index === 0 ? 5 : index + 6, column = XLSX.utils.encode_col((countries ? 2 : 1) + f.year - 2020);
      const label = index === 0 ? (f.indicatorId === "trade.exports" ? "Export - total" : "Import - total") : entity.labelEn;
      const refs = JSON.parse(f.sourceRefs) as string[][], countryRow = Number(refs[0]?.[2]?.slice(1));
      const countryReference = refs.length === 1 && refs[0]?.[0] === source && refs[0]?.[1] === "Sheet1" && refs[0]?.[2] === `${column}${countryRow}` && countryRow >= 8 && countryRow <= lastCountryRow[f.indicatorId]!;
      const expectedRole = entity.kind === "residual" ? "residual" : index === 0 ? "total" : "detail";
      const labelMatches = entity.kind === "residual" ? TRADE_SERVICES_RESIDUAL_IDS[f.sourceLabel!] === entity.id : f.sourceLabel === label;
      if (f.role !== expectedRole || f.sourceId !== source || (countries ? !countryReference : f.sourceRefs !== JSON.stringify([[source, "Sheet1", `${column}${row}`]])) || sourceCells.has(f.sourceRefs) || f.sourceUnit !== "thousand_usd" || f.sourceBlock !== block || !labelMatches || !f.sourceNumberFormat || f.sourceValue === null) throw new Error(`Services primary source metadata mismatch: ${key}`);
      sourceCells.add(f.sourceRefs);
      if (unavailable ? f.sourceValue !== "-" : !new D(f.sourceValue).mul(1000).eq(f.valueUsd!)) throw new Error(`Services native conversion mismatch: ${key}`);
    } else {
      const exports = facts.get(`${f.entityId}:${f.year}:trade.exports`), imports = facts.get(`${f.entityId}:${f.year}:trade.imports`);
      if (!exports || !imports || exports.valueUsd === null || imports.valueUsd === null || f.role !== "derived" || [f.sourceId, f.sourceValue, f.sourceUnit, f.sourceLabel, f.sourceNumberFormat, f.sourceBlock].some(value => value !== null) || f.sourceRefs !== JSON.stringify([...JSON.parse(exports.sourceRefs), ...JSON.parse(imports.sourceRefs)])) throw new Error(`Services derivation counterparts/source mismatch: ${key}`);
      const value = f.indicatorId === "trade.balance" ? new D(exports.valueUsd).minus(imports.valueUsd) : new D(exports.valueUsd).plus(imports.valueUsd);
      if (!value.eq(f.valueUsd!)) throw new Error(`Services derivation arithmetic mismatch: ${key}`);
    }
  }
  for (const id of TRADE_SERVICE_IDS) for (const year of report.years) for (const indicator of TRADE_OVERVIEW_INDICATORS) {
    const absent = id === "services.maintenance_repair" && year === 2020 && ["trade.turnover", "trade.balance"].includes(indicator);
    if (keys.has(`${id}:${year}:${indicator}`) === absent) throw new Error("Services complete key inventory mismatch");
  }
  for (const entity of data.entities) {
    for (const indicator of ["trade.exports", "trade.imports"] as const) {
      const count = data.facts.filter(f => f.entityId === entity.id && f.indicatorId === indicator).length;
      if (count !== 0 && count !== report.years.length) throw new Error("Services country flow coverage mismatch");
    }
    for (const year of report.years) {
      const inputs = ["trade.exports", "trade.imports"].map(indicator => facts.get(`${entity.id}:${year}:${indicator}`));
      const numericInputs = inputs.every(f => f && f.valueUsd !== null);
      for (const indicator of ["trade.turnover", "trade.balance"]) if (keys.has(`${entity.id}:${year}:${indicator}`) !== numericInputs) throw new Error("Services complete derivation inventory mismatch");
    }
  }
  if (tradeServicesHash(tradeServicesCsv(data)) !== report.canonicalSha256) throw new Error("Services canonical fingerprint mismatch");
}
