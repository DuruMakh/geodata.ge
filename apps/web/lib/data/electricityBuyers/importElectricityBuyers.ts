import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { ELECTRICITY_BUYERS_CSV_HEADERS } from "./prepareElectricityBuyers";
import type { ClientElectricityBuyersData, ElectricityBuyerEntity, ElectricityBuyerFact, ElectricityBuyersAcceptance, ElectricityBuyersData } from "./types";
import { electricityBuyersEnglishLabels, validateElectricityBuyersData } from "./validation";

const hash = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");

/** The reviewed CSV and catalogue, checked against the acceptance report. Built from the files alone: there is no mirror. */
export async function loadElectricityBuyersData(repositoryRoot = path.resolve(/* turbopackIgnore: true */ process.cwd(), "../..")): Promise<ElectricityBuyersData> {
  const [csv, catalogue, reportText, labelsText] = await Promise.all([
    readFile(path.join(/* turbopackIgnore: true */ repositoryRoot, "data/imports/electricity-buyers-annual.csv")),
    readFile(path.join(/* turbopackIgnore: true */ repositoryRoot, "data/taxonomy/electricity-buyers.json")),
    readFile(path.join(/* turbopackIgnore: true */ repositoryRoot, "data/reports/electricity-buyers-validation.json"), "utf8"),
    readFile(path.join(/* turbopackIgnore: true */ repositoryRoot, "data/localization/en/labels.json"), "utf8"),
  ]);
  const report = JSON.parse(reportText) as ElectricityBuyersAcceptance, entities = JSON.parse(catalogue.toString("utf8")) as ElectricityBuyerEntity[];
  if (report.status !== "passed" || report.scope !== "annual_electricity_buyers" || report.canonicalSha256 !== hash(csv) || report.catalogueSha256 !== hash(catalogue)
    || report.englishLabelsSha256 !== hash(electricityBuyersEnglishLabels(entities, JSON.parse(labelsText)))) throw new Error("Electricity buyers acceptance/catalogue/canonical fingerprint mismatch");
  const rows = parse(csv, { bom: true, columns: true, skip_empty_lines: true }) as Record<string, string>[];
  if (!rows.length || ELECTRICITY_BUYERS_CSV_HEADERS.some(field => !(field in rows[0]))) throw new Error("Electricity buyers canonical fields missing");
  const facts: ElectricityBuyerFact[] = rows.map(row => ({
    entityId: row.entity_id, year: Number(row.year), value: row.value, valueStatus: row.value_status as ElectricityBuyerFact["valueStatus"],
    sourceId: row.source_id, document: row.document, page: row.page, line: row.line, lastReviewedAt: row.last_reviewed_at,
  }));
  validateElectricityBuyersData({ entities, facts });
  if (facts.length !== report.observations) throw new Error("Electricity buyers acceptance count mismatch");
  return { entities, facts };
}

let servedPromise: Promise<ElectricityBuyersData> | null = null;
export function loadServedElectricityBuyersData(): Promise<ElectricityBuyersData> {
  servedPromise ??= loadElectricityBuyersData();
  return servedPromise;
}

/** What the page receives: companies and the total, as numbers; power stations' own use stays inside the total only. */
export function toClientElectricityBuyersData(data: ElectricityBuyersData): ClientElectricityBuyersData {
  const stations = new Set(data.entities.filter(entity => entity.kind === "station").map(entity => entity.id));
  return {
    entities: data.entities.filter(entity => !stations.has(entity.id)),
    facts: data.facts.filter(fact => !stations.has(fact.entityId)).map(({ entityId, year, value }) => ({ entityId, year, value: Number(value) })),
  };
}
