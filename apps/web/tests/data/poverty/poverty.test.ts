import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, test } from "vitest";
import { loadPovertyFactsFromMirror, povertyMirrorCreateRows } from "../../../lib/db/mirrorRows";
import { assertPovertyParity, loadPovertyFacts, toClientPovertyFact } from "../../../lib/data/poverty/importPoverty";
import type { Prisma } from "../../../lib/generated/prisma/client";
import { preparePovertyData } from "../../../lib/data/poverty/preparePoverty";
import { expectedPovertyKeys, validatePovertyFacts } from "../../../lib/data/poverty/validation";
import { POVERTY_RESEARCH_DIRECTORY, type PovertyFact } from "../../../lib/data/poverty/types";

const root = path.resolve(process.cwd(), "../..");
const research = path.join(root, POVERTY_RESEARCH_DIRECTORY);
const records = (file: string) => parse(fs.readFileSync(file), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];

const find = (facts: readonly PovertyFact[], indicatorId: string, groupId: string, year: number) =>
  facts.find(f => f.indicatorId === indicatorId && f.groupId === groupId && f.year === year)!;
/** Sets an exact value and keeps its published rounding consistent, so only the rule under test fails. */
const setValue = (f: PovertyFact, value: string) => Object.assign(f, { value, publishedValue: new Decimal(value).toDecimalPlaces(f.unit === "index" ? 2 : 1, Decimal.ROUND_HALF_UP).toFixed(f.unit === "index" ? 2 : 1) });

test("serves every reviewed value of the package, and prepare check passes", async () => {
  const facts = await loadPovertyFacts();
  expect(facts.length).toBeGreaterThanOrEqual(491); // the 2025 edition; a new year only adds rows
  expect(facts).toHaveLength(expectedPovertyKeys().size);
  expect(find(facts, "poverty.absolute", "georgia", 2025).publishedValue).toBe("7.1");
  expect(find(facts, "poverty.absolute", "georgia", 2004).publishedValue).toBe("34.3");
  expect(find(facts, "gini.total_income", "georgia", 2025).publishedValue).toBe("0.34");
  expect(Math.max(...facts.filter(f => f.indicatorId === "poverty.international_300").map(f => f.year))).toBeGreaterThanOrEqual(2024);
  expect(Math.min(...facts.filter(f => f.indicatorId.startsWith("gini.")).map(f => f.year))).toBe(2006);
  await expect(preparePovertyData(root, "check")).resolves.toBeUndefined();
});

test.each([
  ["an altered published value", (facts: PovertyFact[]) => { facts[0].publishedValue = "0.99"; }, /published value/],
  ["a duplicate observation", (facts: PovertyFact[]) => { facts.push({ ...facts[0] }); }, /Duplicate/],
  ["a missing observation", (facts: PovertyFact[]) => { facts.pop(); }, /Incomplete/],
  ["an international value after the lines' last year", (facts: PovertyFact[]) => {
    const last = Math.max(...facts.filter(f => f.indicatorId === "poverty.international_300").map(f => f.year));
    facts.push({ ...find(facts, "poverty.international_300", "georgia", last), year: last + 1 });
  }, /outside the approved coverage/],
  ["a 2005 Gini value", (facts: PovertyFact[]) => { facts.push({ ...find(facts, "gini.total_income", "georgia", 2006), year: 2005 }); }, /outside the approved coverage/],
  ["a percent above 100", (facts: PovertyFact[]) => { setValue(find(facts, "poverty.absolute", "sex.male", 2010), "101"); }, /range/],
  ["a Gini above 1", (facts: PovertyFact[]) => { setValue(find(facts, "gini.cash_inflows", "georgia", 2010), "1.2"); }, /range/],
  ["Georgia outside towns and villages", (facts: PovertyFact[]) => { setValue(find(facts, "poverty.relative_60", "georgia", 2012), "40"); }, /between/],
  ["under 40% above under 60%", (facts: PovertyFact[]) => { setValue(find(facts, "poverty.relative_40", "settlement.urban", 2020), "25"); }, /40/],
  ["international lines out of order", (facts: PovertyFact[]) => { setValue(find(facts, "poverty.international_420", "georgia", 2015), "5"); }, /international/],
] as const)("validation rejects %s", async (_, mutate, error) => {
  const facts = (await loadPovertyFacts()).map(f => ({ ...f }));
  mutate(facts);
  expect(() => validatePovertyFacts(facts)).toThrow(error);
});

test("client facts carry the published figure and its display precision", async () => {
  const facts = await loadPovertyFacts();
  expect(toClientPovertyFact(find(facts, "poverty.absolute", "georgia", 2025))).toMatchObject({ value: 7.1, decimals: 1 });
  expect(toClientPovertyFact(find(facts, "gini.total_income", "georgia", 2025))).toMatchObject({ value: 0.34, decimals: 2 });
});

test("parity accepts equal decimals written differently and rejects a changed or missing value", async () => {
  const facts = await loadPovertyFacts();
  const padded = facts.map(f => ({ ...f, publishedValue: f === facts[0] ? `${f.publishedValue}0` : f.publishedValue }));
  expect(() => assertPovertyParity(facts, facts.map(f => ({ ...f })))).not.toThrow();
  expect(() => assertPovertyParity(facts, padded)).not.toThrow();
  const changed = facts.map(f => ({ ...f }));
  changed[5].value = new Decimal(changed[5].value).plus("0.00000001").toFixed();
  expect(() => assertPovertyParity(facts, changed)).toThrow();
  expect(() => assertPovertyParity(facts, facts.slice(1))).toThrow();
});

test("the database mirror round-trips exact decimals and source relations", async () => {
  const facts = await loadPovertyFacts();
  const rows = povertyMirrorCreateRows(facts, "poverty-run-1").map(row => ({ ...row, value: new Decimal(row.value as string), publishedValue: new Decimal(row.publishedValue as string) }));
  const db = (list: typeof rows) => ({ povertyFact: { findMany: async () => list } }) as unknown as Pick<Prisma.TransactionClient, "povertyFact">;
  const mirror = await loadPovertyFactsFromMirror(db(rows));
  expect(() => assertPovertyParity(facts, mirror)).not.toThrow();
  expect(rows[0].importRunId).toBe("poverty-run-1");
  expect(rows.every(row => row.sourceDocumentId === `source.${row.sourceId}`)).toBe(true);
  await expect(loadPovertyFactsFromMirror(db([{ ...rows[0], sourceDocumentId: "source.other" }]))).rejects.toThrow(/source relation/);
});

describe("a new edition needs no code change", () => {
  /** A copy of the files the promoter reads, in a temporary repository root. */
  function copyRoot(): string {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "poverty-edition-"));
    fs.cpSync(research, path.join(copy, POVERTY_RESEARCH_DIRECTORY), { recursive: true });
    for (const relative of ["data/imports/poverty-annual.csv", "data/reports/poverty-validation.json"]) {
      fs.mkdirSync(path.dirname(path.join(copy, relative)), { recursive: true });
      fs.copyFileSync(path.join(root, relative), path.join(copy, relative));
    }
    return copy;
  }

  test("a year more in the package's coverage is accepted, and only then", async () => {
    const copy = copyRoot();
    try {
      const facts = await loadPovertyFacts();
      // Gini gains a year that the other workbooks do not print yet
      const gini = facts.filter(f => f.indicatorId.startsWith("gini."));
      const last = Math.max(...gini.map(f => f.year));
      const next = gini.filter(f => f.year === last).map(f => ({ ...f, year: last + 1 }));
      expect(() => validatePovertyFacts([...facts, ...next], copy)).toThrow(/outside the approved coverage/);
      const coverage = path.join(copy, POVERTY_RESEARCH_DIRECTORY, "coverage.csv");
      fs.writeFileSync(coverage, fs.readFileSync(coverage, "utf8").replace(new RegExp(`^(gini\\.\\w+,georgia,2006),${last},(\\d+)$`, "gm"), (_, series: string, n: string) => `${series},${last + 1},${Number(n) + 1}`));
      expect(() => validatePovertyFacts([...facts, ...next], copy)).not.toThrow();
      expect(() => validatePovertyFacts(facts, copy)).toThrow(/Incomplete poverty coverage/);
      // A coverage line that no longer starts in the fixed first year is a layout change
      fs.writeFileSync(coverage, fs.readFileSync(coverage, "utf8").replace(/^gini\.total_income,georgia,2006,/m, "gini.total_income,georgia,2007,"));
      expect(() => validatePovertyFacts(facts, copy)).toThrow(/Invalid poverty coverage line: gini.total_income:georgia/);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });

  test("an empty cell written self-closing does not take the next cell's value", async () => {
    const copy = copyRoot();
    try {
      // Gini 2006 by total incomes (B3) left empty, as <c r="B3" s="4"/>, between the filled A3 and C3
      const directory = path.join(copy, POVERTY_RESEARCH_DIRECTORY), workbook = path.join(directory, "official/303-gini-coefficients.xlsx");
      const parts = unzipSync(fs.readFileSync(workbook));
      const sheet = strFromU8(parts["xl/worksheets/sheet1.xml"]);
      expect(sheet).toMatch(/<c r="A3" s="\d+"><v>2006<\/v><\/c><c r="B3" s="\d+"><v>[^<]+<\/v><\/c><c r="C3"/);
      parts["xl/worksheets/sheet1.xml"] = strToU8(sheet.replace(/<c r="B3" s="(\d+)"><v>[^<]+<\/v><\/c>/, '<c r="B3" s="$1"/>'));
      const bytes = Buffer.from(zipSync(parts));
      fs.writeFileSync(workbook, bytes);
      const manifestPath = path.join(directory, "source-manifest.json");
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { local_file: string; sha256: string; bytes: number }[];
      Object.assign(manifest.find(source => source.local_file === "official/303-gini-coefficients.xlsx")!, { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length });
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
      // The blank cell is the one that fails; C3 (Gini by total cash inflows, read first) still holds its own value
      await expect(preparePovertyData(copy, "check")).rejects.toThrow(/^Poverty source cell mismatch: geostat_gini:1:B3$/);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });

  test("a rerun keeps every review date, and a changed row alone takes the run date", async () => {
    const copy = copyRoot();
    const before = process.env.DATA_REVIEWED_AT;
    try {
      process.env.DATA_REVIEWED_AT = "2027-06-01";
      await preparePovertyData(copy, "check"); // unchanged data: the committed dates stand, byte for byte
      const canonical = path.join(copy, "data/imports/poverty-annual.csv");
      const rows = records(canonical);
      // As if the previous edition had printed another value for one row
      const changed = rows.findIndex(row => row.indicator_id === "poverty.absolute" && row.group_id === "georgia" && row.year === "2025");
      const lines = fs.readFileSync(canonical, "utf8").split("\n");
      lines[changed + 1] = lines[changed + 1].replace(/^2025,poverty\.absolute,georgia,[^,]+,[^,]+,/, "2025,poverty.absolute,georgia,7.2,7.2,");
      fs.writeFileSync(canonical, lines.join("\n"));
      await preparePovertyData(copy, "write");
      const after = records(canonical);
      expect(after.filter(row => row.last_reviewed_at === "2027-06-01").map(row => `${row.indicator_id}:${row.group_id}:${row.year}`)).toEqual(["poverty.absolute:georgia:2025"]);
      expect(after.filter((_, i) => i !== changed)).toEqual(rows.filter((_, i) => i !== changed));
      const report = JSON.parse(fs.readFileSync(path.join(copy, "data/reports/poverty-validation.json"), "utf8")) as { reviewedAt: string };
      expect(report.reviewedAt).toBe("2027-06-01");
    } finally {
      if (before === undefined) delete process.env.DATA_REVIEWED_AT; else process.env.DATA_REVIEWED_AT = before;
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });
});
