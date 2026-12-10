import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { describe, expect, test, vi } from "vitest";
import { loadHouseholdFactsFromMirror, householdMirrorCreateRows } from "../../../lib/db/mirrorRows";
import { assertHouseholdParity, loadHouseholdFacts, toClientHouseholdFact } from "../../../lib/data/household/importHousehold";
import type { Prisma } from "../../../lib/generated/prisma/client";
import { prepareHouseholdData, readSheetCellTokens } from "../../../lib/data/household/prepareHousehold";
import { HOUSEHOLD_INDICATORS, HOUSEHOLD_RESEARCH_DIRECTORY, householdSourceId, type HouseholdFact } from "../../../lib/data/household/types";
import { expectedHouseholdKeys, householdPublishedValue, validateHouseholdFacts } from "../../../lib/data/household/validation";

vi.mock("node:fs/promises", async importOriginal => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, readFile: vi.fn(original.readFile) };
});

const root = path.resolve(process.cwd(), "../..");
const parseFacts = (): HouseholdFact[] =>
  (parse(fs.readFileSync(path.join(root, "data/imports/household-income-spending-annual.csv")), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[]).map(row => ({
    year: Number(row.year), indicatorId: row.indicator_id, areaId: row.area_id, measure: row.measure, value: row.value, publishedValue: row.published_value,
    unit: row.unit, basis: row.basis, valueStatus: row.value_status, sourceId: row.source_id, sourceSheet: row.source_sheet, sourceCell: row.source_cell,
    sourceNumberFormat: row.source_number_format, lastReviewedAt: row.last_reviewed_at,
  }) as HouseholdFact);
// The CSV is parsed once; each caller gets its own copy, so one case's mutation never reaches another.
let parsedFacts: HouseholdFact[] | undefined;
const loadFacts = (): HouseholdFact[] => structuredClone(parsedFacts ??= parseFacts());
const find = (facts: readonly HouseholdFact[], indicatorId: string, areaId: string, measure: string, year: number) =>
  facts.find(f => f.indicatorId === indicatorId && f.areaId === areaId && f.measure === measure && f.year === year)!;
/** Sets an exact value and keeps its published rounding consistent, so only the rule under test fails. */
const setValue = (f: HouseholdFact, value: string) => Object.assign(f, { value, publishedValue: householdPublishedValue(value) });

test("serves every reviewed value of the package", async () => {
  const facts = loadFacts();
  const report = JSON.parse(fs.readFileSync(path.join(root, HOUSEHOLD_RESEARCH_DIRECTORY, "validation-report.json"), "utf8")) as { primary_observation_count: number };
  expect(report.primary_observation_count).toBeGreaterThanOrEqual(10638); // the 2025 edition; a new year only adds rows
  expect(facts).toHaveLength(report.primary_observation_count);
  expect(expectedHouseholdKeys().size).toBe(facts.length);
  expect(HOUSEHOLD_INDICATORS).toHaveLength(27);
  expect(find(facts, "income.total", "georgia", "per_household", 2025).publishedValue).toBe("2025.8");
  expect(find(facts, "spending.consumption", "georgia", "per_household", 2025).publishedValue).toBe("1438.7");
  expect(() => validateHouseholdFacts(facts)).not.toThrow();
  await expect(prepareHouseholdData(root, "check")).resolves.toBeUndefined();
});

test("derives the served source id", () => {
  expect(householdSourceId("spending.food", "region.tbilisi", "per_capita")).toBe("geostat_household_spending_capita_region");
  expect(householdSourceId("income.wages", "georgia", "per_household")).toBe("geostat_household_income_household_national");
  expect(householdSourceId("income.wages", "settlement.rural", "per_capita")).toBe("geostat_household_income_capita_settlement");
});

test("a self-closing empty cell does not swallow the next cell's value", () => {
  const tokens = readSheetCellTokens('<sheetData><row r="5"><c r="A5" t="s"><v>3</v></c><c r="B5" s="3"/><c r="C5" s="4"><v>8.4499999999999993</v></c><c r="D5"/><c r="E5" s="4"><v>12</v></c></row></sheetData>');
  expect(Object.fromEntries(tokens)).toEqual({ A5: "3", C5: "8.4499999999999993", E5: "12" });
});

test("a published value is the displayed number: 15 significant digits, then half-up", () => {
  expect(householdPublishedValue("2025.7499999999999")).toBe("2025.8");
  expect(householdPublishedValue("8.4499999999999993")).toBe("8.5");
  expect(householdPublishedValue("8.44")).toBe("8.4");
});

test.each([
  ["an altered published value", (facts: HouseholdFact[]) => { facts[0].publishedValue = "999.9"; }, /published value/],
  ["the displayed-digits rule (2025.7499999999999 published as 2025.7)", (facts: HouseholdFact[]) => { Object.assign(facts[0], { value: "2025.7499999999999", publishedValue: "2025.7" }); }, /published value/],
  ["a duplicate observation", (facts: HouseholdFact[]) => { facts.push({ ...facts[0] }); }, /Duplicate/],
  ["a missing observation", (facts: HouseholdFact[]) => { facts.pop(); }, /Incomplete/],
  ["a 2018 Guria row", (facts: HouseholdFact[]) => { facts.push({ ...find(facts, "income.wages", "region.guria", "per_household", 2019), year: 2018 }); }, /outside the approved coverage/],
  ["a 2001 row", (facts: HouseholdFact[]) => { facts.push({ ...find(facts, "income.wages", "georgia", "per_household", 2002), year: 2001 }); }, /outside the approved coverage/],
  ["a negative value", (facts: HouseholdFact[]) => { setValue(find(facts, "income.gifts", "region.imereti", "per_capita", 2020), "-1"); }, /Negative/],
  ["a source row that does not match its workbook", (facts: HouseholdFact[]) => { facts[0].sourceId = "geostat_household_income_capita_region"; }, /source contract/],
  ["income.wages raised by 1", (facts: HouseholdFact[]) => { const f = find(facts, "income.wages", "region.imereti", "per_household", 2020); setValue(f, new Decimal(f.value).plus(1).toFixed()); }, /do not add up to income\.total/],
  ["Georgia above both towns and villages", (facts: HouseholdFact[]) => {
    const above = Decimal.max(find(facts, "income.gifts", "settlement.urban", "per_capita", 2020).value, find(facts, "income.gifts", "settlement.rural", "per_capita", 2020).value).plus(1).toFixed();
    setValue(find(facts, "income.gifts", "georgia", "per_capita", 2020), above);
  }, /between towns and villages/],
  ["a 2025 income.total of 2025.9", (facts: HouseholdFact[]) => { setValue(find(facts, "income.total", "georgia", "per_household", 2025), "2025.9"); }, /does not publish 2025\.8/],
] as const)("validation rejects %s", (_, mutate, error) => {
  const facts = loadFacts();
  mutate(facts);
  expect(() => validateHouseholdFacts(facts)).toThrow(error);
});

test("the loader serves the validated canonical facts", async () => {
  const facts = await loadHouseholdFacts();
  expect(facts).toHaveLength(loadFacts().length);
  expect(find(facts, "income.total", "georgia", "per_household", 2025).publishedValue).toBe("2025.8");
});

test("client facts carry the published figure as a number", async () => {
  const facts = await loadHouseholdFacts();
  expect(toClientHouseholdFact(find(facts, "income.total", "georgia", "per_household", 2025))).toEqual({
    year: 2025, indicatorId: "income.total", areaId: "georgia", measure: "per_household", value: 2025.8,
  });
});


test("the database mirror round-trips exact decimals and source relations, and parity accepts equal decimals written differently but rejects a changed or missing value", async () => {
  const facts = await loadHouseholdFacts();
  const target = find(facts, "income.total", "georgia", "per_household", 2025);
  expect(target.publishedValue).toBe("2025.8");
  const padded = facts.map(f => (f === target ? { ...f, publishedValue: "2025.80" } : { ...f }));
  expect(() => assertHouseholdParity(facts, facts.map(f => ({ ...f })))).not.toThrow();
  expect(() => assertHouseholdParity(facts, padded)).not.toThrow();
  const changed = facts.map(f => ({ ...f }));
  changed[5].value = new Decimal(changed[5].value).plus("0.00000001").toFixed();
  expect(() => assertHouseholdParity(facts, changed)).toThrow();
  expect(() => assertHouseholdParity(facts, facts.slice(1))).toThrow();
  const rows = householdMirrorCreateRows(facts, "household-run-1").map(row => ({ ...row, value: new Decimal(row.value as string), publishedValue: new Decimal(row.publishedValue as string) }));
  const db = (list: typeof rows) => ({ householdIncomeSpendingFact: { findMany: async () => list } }) as unknown as Pick<Prisma.TransactionClient, "householdIncomeSpendingFact">;
  const mirror = await loadHouseholdFactsFromMirror(db(rows));
  expect(() => assertHouseholdParity(facts, mirror)).not.toThrow();
  expect(rows[0].importRunId).toBe("household-run-1");
  expect(rows.every(row => row.sourceDocumentId === `source.${row.sourceId}`)).toBe(true);
  await expect(loadHouseholdFactsFromMirror(db([{ ...rows[0], sourceDocumentId: "source.other" }]))).rejects.toThrow(/source relation/);
});

test.each(["household-income-spending-annual.csv", "household-income-spending-validation.json"])("rejects a stale %s fingerprint", async filename => {
  const { readFile } = await import("node:fs/promises");
  const original = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(readFile).mockImplementation((async (...args: Parameters<typeof readFile>) => {
    const result = await original.readFile(...args);
    if (!String(args[0]).endsWith(filename)) return result;
    let text = result.toString();
    if (filename.endsWith(".csv")) text = text.replace(",gel_month,", ",gel_month ,");
    else { const report = JSON.parse(text); report.status = "requires_review"; text = JSON.stringify(report); }
    return Buffer.isBuffer(result) ? Buffer.from(text) : text;
  }) as typeof readFile);
  try {
    await expect(loadHouseholdFacts()).rejects.toThrow(/fingerprint|mismatch/i);
  } finally {
    vi.mocked(readFile).mockImplementation(original.readFile);
  }
});

describe("a new edition needs no code change", () => {
  /** A copy of the files the promoter reads, in a temporary repository root. */
  function copyRoot(): string {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "household-edition-"));
    fs.cpSync(path.join(root, HOUSEHOLD_RESEARCH_DIRECTORY), path.join(copy, HOUSEHOLD_RESEARCH_DIRECTORY), { recursive: true });
    for (const relative of ["data/imports/household-income-spending-annual.csv", "data/reports/household-income-spending-validation.json"]) {
      fs.mkdirSync(path.dirname(path.join(copy, relative)), { recursive: true });
      fs.copyFileSync(path.join(root, relative), path.join(copy, relative));
    }
    return copy;
  }

  test("a year more in the package's coverage is accepted, and only then", () => {
    const copy = copyRoot();
    try {
      const facts = loadFacts();
      const last = Math.max(...facts.map(f => f.year));
      const next = facts.filter(f => f.year === last).map(f => ({ ...f, year: last + 1 }));
      expect(() => validateHouseholdFacts([...facts, ...next], copy)).toThrow(/outside the approved coverage/);
      const coverage = path.join(copy, HOUSEHOLD_RESEARCH_DIRECTORY, "coverage.csv");
      fs.writeFileSync(coverage, fs.readFileSync(coverage, "utf8").replace(new RegExp(`,${last},(\\d+)$`, "gm"), (_, n: string) => `,${last + 1},${Number(n) + 1}`));
      expect(() => validateHouseholdFacts([...facts, ...next], copy)).not.toThrow();
      expect(() => validateHouseholdFacts(facts, copy)).toThrow(/Incomplete household coverage/);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });

  test("a rerun keeps every review date, and a changed row alone takes the run date", async () => {
    const copy = copyRoot();
    const before = process.env.DATA_REVIEWED_AT;
    try {
      process.env.DATA_REVIEWED_AT = "2027-06-01";
      await prepareHouseholdData(copy, "check"); // unchanged data: the committed dates stand, byte for byte
      const canonical = path.join(copy, "data/imports/household-income-spending-annual.csv");
      const read = () => parse(fs.readFileSync(canonical), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
      const rows = read();
      // As if the previous edition had printed another value for one row
      const changed = rows.findIndex(row => row.indicator_id === "income.total" && row.area_id === "georgia" && row.measure === "per_household" && row.year === "2024");
      const lines = fs.readFileSync(canonical, "utf8").split("\n");
      lines[changed + 1] = lines[changed + 1].replace(/^2024,income\.total,georgia,per_household,[^,]+,[^,]+,/, "2024,income.total,georgia,per_household,1,1.0,");
      fs.writeFileSync(canonical, lines.join("\n"));
      await prepareHouseholdData(copy, "write");
      const after = read();
      expect(after.filter(row => row.last_reviewed_at === "2027-06-01").map(row => `${row.indicator_id}:${row.area_id}:${row.measure}:${row.year}`)).toEqual(["income.total:georgia:per_household:2024"]);
      expect(after.filter((_, i) => i !== changed)).toEqual(rows.filter((_, i) => i !== changed));
      const report = JSON.parse(fs.readFileSync(path.join(copy, "data/reports/household-income-spending-validation.json"), "utf8")) as { reviewedAt: string };
      expect(report.reviewedAt).toBe("2027-06-01");
    } finally {
      if (before === undefined) delete process.env.DATA_REVIEWED_AT; else process.env.DATA_REVIEWED_AT = before;
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });
});
