import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { describe, expect, test } from "vitest";
import { loadWagesFactsFromMirror, wagesMirrorCreateRows } from "../../../lib/db/mirrorRows";
import { assertWagesParity, loadWagesFacts, toClientWagesFact } from "../../../lib/data/wages/importWages";
import { prepareWagesData } from "../../../lib/data/wages/prepareWages";
import { validateWagesFacts } from "../../../lib/data/wages/validation";
import { WAGES_RESEARCH_DIRECTORY, type WagesFact } from "../../../lib/data/wages/types";
import type { Prisma } from "../../../lib/generated/prisma/client";

const find = (facts: readonly WagesFact[], indicatorId: string, dimension: string, groupId: string, sectorId: string, year: number) =>
  facts.find(f => f.indicatorId === indicatorId && f.dimension === dimension && f.groupId === groupId && f.sectorId === sectorId && f.year === year)!;

const root = path.resolve(process.cwd(), "../..");
const records = (file: string) => parse(fs.readFileSync(file), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];

test("serves every published value and the unavailable public-sector mining cells (1,917 and 12 in the 2025 edition)", async () => {
  const facts = await loadWagesFacts();
  expect(facts.filter(f => f.value !== null).length).toBeGreaterThanOrEqual(1917); // a new year only adds rows
  const unavailable = facts.filter(f => f.value === null);
  expect(unavailable.length).toBeGreaterThanOrEqual(12);
  expect(new Set(unavailable.map(f => `${f.dimension}:${f.groupId}:${f.sectorId}`))).toEqual(new Set(["ownership:public:sector.b"]));
  expect(find(facts, "average_monthly_nominal_earnings", "national", "georgia", "total", 2025).publishedValue).toBe("2165.2");
  expect(find(facts, "median_monthly_earnings", "national", "georgia", "total", 2025).publishedValue).toBe("1531");
  expect(Math.min(...facts.map(f => f.year))).toBe(1995);
  expect(new Set(facts.filter(f => f.indicatorId === "median_monthly_earnings").map(f => f.valueStatus))).toEqual(new Set(["administrative"]));
});

test("client facts carry the published figure", async () => {
  const facts = await loadWagesFacts();
  expect(toClientWagesFact(find(facts, "average_monthly_nominal_earnings", "national", "georgia", "total", 2025))).toMatchObject({ value: 2165.2, valueStatus: "survey_estimate" });
  expect(toClientWagesFact(find(facts, "median_monthly_earnings", "national", "georgia", "total", 2025))).toMatchObject({ value: 1531 });
  expect(toClientWagesFact(find(facts, "average_monthly_nominal_earnings", "ownership", "public", "sector.b", 2025))).toMatchObject({ value: null, valueStatus: "unavailable" });
});

test.each([
  ["an altered published value", (facts: WagesFact[]) => { const f = facts.find(x => x.value !== null)!; f.publishedValue = new Decimal(f.publishedValue!).plus(1).toFixed(); }, /published value/],
  ["a missing observation", (facts: WagesFact[]) => { facts.pop(); }, /Incomplete/],
  ["a duplicate observation", (facts: WagesFact[]) => { facts.push({ ...facts[0] }); }, /Duplicate/],
  ["an extra indicator", (facts: WagesFact[]) => { facts.push({ ...facts[0], indicatorId: "real_wage" as WagesFact["indicatorId"] }); }, /identity/],
  ["a NACE Rev.1.1 section", (facts: WagesFact[]) => { facts.push({ ...facts.find(x => x.sectorId === "sector.a")!, sectorId: "sector.t" as WagesFact["sectorId"] }); }, /identity/],
  ["an industry year before 2014", (facts: WagesFact[]) => { facts.push({ ...facts.find(x => x.sectorId === "sector.a")!, year: 2013 }); }, /outside the approved coverage/],
  ["a lost unavailable cell", (facts: WagesFact[]) => { const f = facts.find(x => x.value === null)!; Object.assign(f, { value: "1000", publishedValue: "1000.0", valueStatus: "survey_estimate", sourceNumberFormat: "0.0" }); }, /unavailable/],
] as const)("validation rejects %s", async (_, mutate, error) => {
  const facts = (await loadWagesFacts()).map(f => ({ ...f }));
  mutate(facts);
  expect(() => validateWagesFacts(facts)).toThrow(error);
});

test("the database mirror round-trips exact decimals, nulls and source relations, and parity rejects a changed value", async () => {
  const facts = await loadWagesFacts();
  const rows = wagesMirrorCreateRows(facts, "wages-run-1").map(row => ({ ...row, value: row.value === null ? null : new Decimal(row.value as string), publishedValue: row.publishedValue === null ? null : new Decimal(row.publishedValue as string) }));
  const db = (list: typeof rows) => ({ wagesFact: { findMany: async () => list } }) as unknown as Pick<Prisma.TransactionClient, "wagesFact">;
  const mirror = await loadWagesFactsFromMirror(db(rows));
  expect(() => assertWagesParity(facts, mirror)).not.toThrow();
  expect(rows[0].importRunId).toBe("wages-run-1");
  expect(rows.every(row => row.sourceDocumentId === `source.${row.sourceId}`)).toBe(true);
  await expect(loadWagesFactsFromMirror(db([{ ...rows[0], sourceDocumentId: "source.other" }]))).rejects.toThrow(/source relation/);
  const changed = mirror.map(f => ({ ...f }));
  const target = changed.find(f => f.value !== null)!;
  target.value = new Decimal(target.value!).plus("0.00000001").toFixed();
  expect(() => assertWagesParity(facts, changed)).toThrow();
});

describe("a new edition needs no code change", () => {
  /** A copy of the files the promoter reads, in a temporary repository root. */
  function copyRoot(): string {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "wages-edition-"));
    fs.cpSync(path.join(root, WAGES_RESEARCH_DIRECTORY), path.join(copy, WAGES_RESEARCH_DIRECTORY), { recursive: true });
    for (const relative of ["data/imports/wages-annual.csv", "data/reports/wages-validation.json"]) {
      fs.mkdirSync(path.dirname(path.join(copy, relative)), { recursive: true });
      fs.copyFileSync(path.join(root, relative), path.join(copy, relative));
    }
    return copy;
  }

  test("a year more in the package's coverage is accepted, and only then", async () => {
    const copy = copyRoot();
    try {
      const facts = await loadWagesFacts();
      const last = Math.max(...facts.map(f => f.year));
      const next = facts.filter(f => f.year === last).map(f => ({ ...f, year: last + 1 }));
      expect(() => validateWagesFacts([...facts, ...next], copy)).toThrow(/outside the approved coverage/);
      // As the package writes it for a workbook one year longer: every series one year more, "…" cells included
      const coverage = path.join(copy, WAGES_RESEARCH_DIRECTORY, "coverage.csv");
      fs.writeFileSync(coverage, fs.readFileSync(coverage, "utf8")
        .replace(new RegExp(`,${last},(\\d+),$`, "gm"), (_, n: string) => `,${last + 1},${Number(n) + 1},`)
        .replace(new RegExp(`\\|${last}$`, "m"), `|${last}|${last + 1}`));
      expect(() => validateWagesFacts([...facts, ...next], copy)).not.toThrow();
      expect(() => validateWagesFacts(facts, copy)).toThrow(/Incomplete wages coverage/);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });

  test("a rerun keeps every review date, and a changed row alone takes the run date", async () => {
    const copy = copyRoot();
    const before = process.env.DATA_REVIEWED_AT;
    try {
      process.env.DATA_REVIEWED_AT = "2027-01-20";
      await prepareWagesData(copy, "check"); // unchanged data: the committed dates stand, byte for byte
      const canonical = path.join(copy, "data/imports/wages-annual.csv");
      const rows = records(canonical);
      // As if the previous edition had printed another value for one row
      const changed = rows.findIndex(row => row.sector_id === "total" && row.dimension === "national" && row.indicator_id === "average_monthly_nominal_earnings" && row.year === "2025");
      const lines = fs.readFileSync(canonical, "utf8").split("\n");
      lines[changed + 1] = lines[changed + 1].replace(/^2025,average_monthly_nominal_earnings,national,georgia,total,[^,]+,[^,]+,/, "2025,average_monthly_nominal_earnings,national,georgia,total,1,1.0,");
      fs.writeFileSync(canonical, lines.join("\n"));
      await prepareWagesData(copy, "write");
      const after = records(canonical);
      expect(after.filter(row => row.last_reviewed_at === "2027-01-20").map(row => `${row.indicator_id}:${row.group_id}:${row.sector_id}:${row.year}`)).toEqual(["average_monthly_nominal_earnings:georgia:total:2025"]);
      expect(after.filter((_, i) => i !== changed)).toEqual(rows.filter((_, i) => i !== changed));
      const report = JSON.parse(fs.readFileSync(path.join(copy, "data/reports/wages-validation.json"), "utf8")) as { reviewedAt: string };
      expect(report.reviewedAt).toBe("2027-01-20");
    } finally {
      if (before === undefined) delete process.env.DATA_REVIEWED_AT; else process.env.DATA_REVIEWED_AT = before;
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });
});
