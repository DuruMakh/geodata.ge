import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import type { CsvRecord } from "../csv";
import { serializeBomCsvRows } from "../csvEscape";
import { assertGeneratedArtifactMatches } from "../generatedArtifacts";
import { readVerifiedPackageFile } from "../sourcePackage";
import { ELECTRICITY_BUYERS_TOTAL_ID, electricityBuyerFactKey, type ElectricityBuyerEntity, type ElectricityBuyerFact, type ElectricityBuyerKind, type ElectricityBuyersAcceptance } from "./types";
import { electricityBuyersEnglishLabels, validateElectricityBuyersData } from "./validation";

export const ELECTRICITY_BUYERS_RESEARCH = "docs/Raw Data/EnergyFood/esco-direct-buyers";
export const ELECTRICITY_BUYERS_REVIEWED_AT = "2026-12-09";
export const ELECTRICITY_BUYERS_TOTAL_LABEL_KA = "ყველა პირდაპირი მომხმარებელი";
export const ELECTRICITY_BUYERS_CSV_HEADERS = ["entity_id", "year", "value", "value_status", "unit", "basis", "source_id", "document", "page", "line", "last_reviewed_at"];
const RESEARCH_HEADERS = ["year", "entity_id", "value", "value_status", "unit", "source_id", "document", "page", "line"];
type Source = { source_id: string; local_file: string; sha256: string; bytes: number };

/** A name as `extract.py` compares it: quotation marks dropped, spaces collapsed. */
export const normalizeBuyerName = (name: string) => name.replace(/["„“”«»']/g, "").split(/\s+/).filter(Boolean).join(" ");
const hash = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");

/**
 * Promotes the ESCO package (`extract.py`'s CSV of 2019–2025 direct buyers) into the served CSV, the company catalogue and
 * the acceptance report. Every archived file is checked against the package manifest, the package CSV against the SHA-256
 * its validation report records, and every buyer against the reviewed `company-map.csv`. A buyer's Georgian label is its
 * latest printed name; its English label must be in `data/localization/en/labels.json` as the map names it.
 */
export async function prepareElectricityBuyersData(repositoryRoot: string, mode: "write" | "check"): Promise<void> {
  const directory = path.join(repositoryRoot, ELECTRICITY_BUYERS_RESEARCH);
  const manifest: Source[] = JSON.parse(await fs.readFile(path.join(directory, "source-manifest.json"), "utf8"));
  for (const source of manifest) await readVerifiedPackageFile(directory, source.local_file, source, `Electricity buyers source capture mismatch: ${source.local_file}`);
  const researchFile = path.join(directory, "esco-direct-buyers-annual.csv");
  const researchBytes = await fs.readFile(researchFile);
  const report = JSON.parse(await fs.readFile(path.join(directory, "validation-report.json"), "utf8")) as { passed: boolean; failures: unknown[]; rows: number; csv_sha256: string };
  if (report.passed !== true || report.failures.length !== 0 || report.csv_sha256 !== hash(researchBytes)) throw new Error("Electricity buyers research package validation has not passed");
  const header = (parse(researchBytes, { bom: true, to_line: 1 }) as string[][])[0];
  if (header.join(",") !== RESEARCH_HEADERS.join(",")) throw new Error("Electricity buyers research file header changed");
  const rows = parse(researchBytes, { bom: true, columns: true, skip_empty_lines: true }) as CsvRecord[];
  if (rows.length !== report.rows) throw new Error("Electricity buyers research row count mismatch");
  const map = parse(await fs.readFile(path.join(directory, "company-map.csv")), { bom: true, columns: true, skip_empty_lines: true }) as CsvRecord[];
  const kinds = new Map<string, ElectricityBuyerKind>([[ELECTRICITY_BUYERS_TOTAL_ID, "total"]]);
  const english = new Map<string, string>([[ELECTRICITY_BUYERS_TOTAL_ID, "All direct buyers"]]);
  for (const row of map) { kinds.set(row.id, row.kind as ElectricityBuyerKind); english.set(row.id, row.name_en); }

  const facts: ElectricityBuyerFact[] = rows.map(row => {
    if (!kinds.has(row.entity_id) || row.unit !== "gwh") throw new Error(`Electricity buyers row not in the company map: ${row.entity_id} ${row.year}`);
    return { entityId: row.entity_id, year: Number(row.year), value: row.value, valueStatus: row.value_status as ElectricityBuyerFact["valueStatus"], sourceId: row.source_id, document: row.document, page: row.page, line: row.line, lastReviewedAt: ELECTRICITY_BUYERS_REVIEWED_AT };
  });
  const latest = new Map<string, ElectricityBuyerFact>();
  for (const fact of facts) if ((latest.get(fact.entityId)?.year ?? 0) < fact.year) latest.set(fact.entityId, fact);
  const entities: ElectricityBuyerEntity[] = [
    { id: ELECTRICITY_BUYERS_TOTAL_ID, kind: "total", labelKa: ELECTRICITY_BUYERS_TOTAL_LABEL_KA },
    ...[...latest.keys()].filter(id => id !== ELECTRICITY_BUYERS_TOTAL_ID).sort((a, b) => a.localeCompare(b, "en"))
      .map(id => ({ id, kind: kinds.get(id)!, labelKa: normalizeBuyerName(latest.get(id)!.line) })),
  ];
  validateElectricityBuyersData({ entities, facts });

  const labels = JSON.parse(await fs.readFile(path.join(repositoryRoot, "data/localization/en/labels.json"), "utf8")) as Record<string, { text: string; reviewedAt: string }>;
  for (const entity of entities) if (labels[entity.id]?.text !== english.get(entity.id)) throw new Error(`Electricity buyer English label differs from company-map.csv: ${entity.id}`);

  facts.sort((a, b) => electricityBuyerFactKey(a).localeCompare(electricityBuyerFactKey(b), "en"));
  const csv = serializeBomCsvRows([ELECTRICITY_BUYERS_CSV_HEADERS, ...facts.map(f => [f.entityId, f.year, f.value, f.valueStatus, "gwh", "actual", f.sourceId, f.document, f.page, f.line, f.lastReviewedAt])]);
  const catalogue = `${JSON.stringify(entities, null, 2)}\n`;
  const years = facts.map(f => f.year);
  const acceptance: ElectricityBuyersAcceptance = {
    status: "passed", scope: "annual_electricity_buyers", years: { min: Math.min(...years), max: Math.max(...years) }, observations: facts.length,
    canonicalSha256: hash(csv), catalogueSha256: hash(catalogue), englishLabelsSha256: hash(electricityBuyersEnglishLabels(entities, labels)), reviewedAt: ELECTRICITY_BUYERS_REVIEWED_AT,
  };
  for (const [relative, content] of [["data/imports/electricity-buyers-annual.csv", csv], ["data/taxonomy/electricity-buyers.json", catalogue], ["data/reports/electricity-buyers-validation.json", `${JSON.stringify(acceptance, null, 2)}\n`]]) {
    const target = path.join(repositoryRoot, relative);
    if (mode === "write") { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content, "utf8"); }
    else await assertGeneratedArtifactMatches("electricity buyers", target, content);
  }
}
