import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import Decimal from "decimal.js";
import { parse } from "csv-parse/sync";
import { serializeBomCsvRows } from "../csvEscape";
import { readVerifiedResearchPackage } from "../sourcePackage";
import { assertGeneratedArtifactMatches } from "../generatedArtifacts";
import { keepReviewDates, reviewDateToday } from "../reviewDates";
import { assertNoOfficialRowRemoved } from "../recipeRows";
import { CURRENT_ACCOUNT_FLOWS, CURRENT_ACCOUNT_SOURCE, CURRENT_ACCOUNT_YEARS, type CurrentAccountAcceptance, type CurrentAccountFact, type CurrentAccountSeriesId } from "./types";
import { validateCurrentAccountFacts } from "./currentAccountValidation";

const D = Decimal.clone({ precision: 50 }), RESEARCH = "docs/Raw Data/External/2026-10-10";
const PROTECTED = ["bop-annual.csv", "prepared-validation.json", "prepared-reconciliation.csv"];
const SERIES_BY_ITEM: Record<string, CurrentAccountSeriesId> = { current_account: "ca.balance", goods: "ca.goods", services: "ca.services", primary_income: "ca.primary_income", secondary_income: "ca.secondary_income" };
type Row = Record<string, string>;
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const rows = (bytes: Buffer): Row[] => parse(bytes, { columns: true, bom: true, skip_empty_lines: true });
const fields = ["series_id", "year", "flow", "value_usd", "unit", "basis", "source_id", "source_sheet", "source_cells", "source_unit", "vintage", "last_reviewed_at"];

/** Copies NBG's annual current account and its four parts (credit, debit, net) from the external-flows research package; a row keeps its review date unless its data changed. */
export async function prepareCurrentAccountData(repositoryRoot: string, mode: "write" | "check"): Promise<void> {
  const directory = path.join(repositoryRoot, RESEARCH);
  const { research, inputSha256 } = await readVerifiedResearchPackage(directory, { label: "Current account", files: PROTECTED, verifiedInputs: ["bop-annual.csv"] });
  const validation = JSON.parse(research["prepared-validation.json"].toString("utf8")) as { checks: { fail: number } };
  if (validation.checks?.fail !== 0) throw new Error("Current account research package has failing checks");

  const today = reviewDateToday();
  const facts: CurrentAccountFact[] = [];
  for (const row of rows(research["bop-annual.csv"])) {
    const seriesId = SERIES_BY_ITEM[row.item_id], year = Number(row.year);
    if (row.family !== "bop" || !seriesId || !CURRENT_ACCOUNT_FLOWS.includes(row.flow as CurrentAccountFact["flow"]) ) continue;
    if (row.source_unit !== "million_usd" || row.value_status !== "numeric" || !new D(row.source_value).mul(1000000).eq(row.value_usd)) throw new Error(`Current account source mismatch: ${seriesId}:${row.flow}:${row.year}`);
    facts.push({ seriesId, year, flow: row.flow as CurrentAccountFact["flow"], valueUsd: new D(row.value_usd).toFixed(), unit: "usd", basis: "actual", sourceId: CURRENT_ACCOUNT_SOURCE, sourceSheet: row.source_sheet, sourceCells: row.source_cells, sourceUnit: "million_usd", vintage: row.vintage, lastReviewedAt: today });
  }
  validateCurrentAccountFacts(facts);
  // The research package's own identity checks for these lines must have passed too.
  const items = new Set(Object.keys(SERIES_BY_ITEM));
  const controls = rows(research["prepared-reconciliation.csv"]).filter(row => (row.check === "bop.net_is_credit_minus_debit" && items.has(row.item_id)) || row.check === "bop.current_account_parts");
  const last = Math.max(...facts.map(f => f.year));
  const years = Array.from({ length: last - CURRENT_ACCOUNT_YEARS.first + 1 }, (_, i) => CURRENT_ACCOUNT_YEARS.first + i);
  for (const year of years) if (controls.filter(row => Number(row.year) === year && row.result === "pass").length !== items.size + 1) throw new Error(`Current account reconciliation mismatch: ${year}`);

  facts.sort((a, b) => a.seriesId.localeCompare(b.seriesId, "en") || a.year - b.year || a.flow.localeCompare(b.flow, "en"));
  const previous = await fs.readFile(path.join(repositoryRoot, "data/imports/current-account-annual.csv"), "utf8").catch(() => null);
  const values = facts.map(f => [f.seriesId, f.year, f.flow, f.valueUsd, f.unit, f.basis, f.sourceId, f.sourceSheet, f.sourceCells, f.sourceUnit, f.vintage, f.lastReviewedAt]);
  assertNoOfficialRowRemoved(previous, fields, values, ["series_id", "year", "flow"], "Current account");
  const kept = keepReviewDates(previous, fields, values, { keyColumns: ["series_id", "year", "flow"] });
  const content = serializeBomCsvRows([fields, ...kept]);
  const report: CurrentAccountAcceptance = { status: "passed", scope: "annual_current_account", years, observations: facts.length, inputSha256, canonicalSha256: hash(content), reviewedAt: kept.map(row => String(row[11])).sort().at(-1)! };
  const outputs = [["data/imports/current-account-annual.csv", content], ["data/reports/current-account-validation.json", JSON.stringify(report, null, 2) + "\n"]] as const;
  for (const [name, expected] of outputs) {
    const target = path.join(repositoryRoot, name);
    if (mode === "check") await assertGeneratedArtifactMatches("Current account", target, expected);
    else { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, expected); }
  }
}
