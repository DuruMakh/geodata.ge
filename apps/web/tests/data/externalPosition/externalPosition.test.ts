import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { expect, test, vi } from "vitest";
import { loadExternalPositionFactsFromMirror, externalPositionMirrorCreateRows } from "../../../lib/db/mirrorRows";
import { assertExternalPositionParity, loadExternalPositionFacts, toClientExternalPositionFact } from "../../../lib/data/externalPosition/importExternalPosition";
import type { Prisma } from "../../../lib/generated/prisma/client";
import { EXTERNAL_POSITION_CSV_HEADERS, prepareExternalPositionData } from "../../../lib/data/externalPosition/prepareExternalPosition";
import { EXTERNAL_POSITION_INDICATORS, EXTERNAL_POSITION_PUBLIC_SOURCES, EXTERNAL_POSITION_SOURCES, externalPositionSourceDocumentId, type ExternalPositionFact } from "../../../lib/data/externalPosition/types";
import { expectedExternalPositionKeys, validateExternalPositionFacts } from "../../../lib/data/externalPosition/validation";

const root = path.resolve(process.cwd(), "../..");
const loadFacts = async (): Promise<ExternalPositionFact[]> =>
  (parse(await fs.readFile(path.join(root, "data/imports/external-position-annual.csv")), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[]).map(row => ({
    year: Number(row.year), indicatorId: row.indicator_id as ExternalPositionFact["indicatorId"], value: row.value, publishedValue: row.published_value,
    unit: row.unit as "usd_million", periodEnd: row.period_end, basis: row.basis as "actual", valueStatus: row.value_status as "official",
    sourceId: row.source_id, sourceSheet: row.source_sheet, sourceCell: row.source_cell, lastReviewedAt: row.last_reviewed_at,
  }));
const find = (facts: readonly ExternalPositionFact[], indicatorId: string, year: number) => facts.find(f => f.indicatorId === indicatorId && f.year === year)!;
/** Sets an exact value and keeps its published rounding consistent, so only the rule under test fails. */
const setValue = (f: ExternalPositionFact, value: string) =>
  Object.assign(f, { value, publishedValue: new Decimal(value).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1) });
const isDebt = (f: ExternalPositionFact) => f.indicatorId.startsWith("ext_debt.");
/** The last year each family serves: the year of its latest point, or of its last 31 December when it has none. */
const lastYearOf = (facts: readonly ExternalPositionFact[], debt: boolean) => Math.max(...facts.filter(f => isDebt(f) === debt).map(f => f.year));
/** NBG publishes the next 31 December: the family's latest point becomes a closed year and a new point follows it. */
const withNextYear = (facts: readonly ExternalPositionFact[], debt: boolean, point: string | null) => {
  const last = lastYearOf(facts, debt);
  const closed = facts.map(f => (isDebt(f) === debt && f.year === last ? { ...f, periodEnd: `${last}-12-31` } : f));
  return point === null ? closed : [...closed, ...closed.filter(f => isDebt(f) === debt && f.year === last).map(f => ({ ...f, year: last + 1, periodEnd: point }))];
};

test("the canonical file is current with its research package", async () => {
  await expect(prepareExternalPositionData(root, "check")).resolves.toBeUndefined();
});

test("serves every reviewed value over the approved coverage", async () => {
  const facts = await loadFacts();
  expect(expectedExternalPositionKeys({ ext_debt: lastYearOf(facts, true), reserves: lastYearOf(facts, false) }).size).toBe(facts.length);
  expect(new Set(facts.map(f => f.indicatorId))).toEqual(new Set(EXTERNAL_POSITION_INDICATORS));
  expect(new Set(facts.map(f => f.sourceId))).toEqual(new Set(EXTERNAL_POSITION_SOURCES));
  expect(facts.every(f => f.basis === "actual" && f.valueStatus === "official" && f.unit === "usd_million" && /^\d{4}-\d{2}-\d{2}$/.test(f.lastReviewedAt))).toBe(true);
  // Only a family's last year may end before 31 December, and then on one date for all its indicators.
  for (const debt of [true, false]) {
    const last = lastYearOf(facts, debt);
    const early = facts.filter(f => isDebt(f) === debt && f.periodEnd !== `${f.year}-12-31`);
    expect(early.every(f => f.year === last && f.periodEnd.startsWith(`${last}-`))).toBe(true);
    expect(new Set(early.map(f => f.periodEnd)).size).toBeLessThanOrEqual(1);
  }
  expect(find(facts, "ext_debt.total", 2025).publishedValue).toBe("27046.9");
  expect(find(facts, "ext_debt.government", 2025).publishedValue).toBe("9202.9");
  expect(find(facts, "reserves.total", 2025).publishedValue).toBe("6159.3");
  expect(find(facts, "reserves.total", 1995).publishedValue).toBe("196.2");
  expect(Math.min(...facts.filter(f => f.indicatorId === "ext_debt.total").map(f => f.year))).toBe(2006);
  expect(Math.min(...facts.filter(f => f.indicatorId === "reserves.total").map(f => f.year))).toBe(1995);
  expect(find(facts, "reserves.gold", 2010).value).toBe("0");
});

test("the canonical file is UTF-8 with a BOM and the agreed header", async () => {
  const bytes = await fs.readFile(path.join(root, "data/imports/external-position-annual.csv"));
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(bytes.toString("utf8").slice(1).split("\n")[0]).toBe(EXTERNAL_POSITION_CSV_HEADERS.join(","));
});

test("the file passes validation", async () => {
  const facts = await loadFacts();
  expect(() => validateExternalPositionFacts(facts)).not.toThrow();
});

test.each([
  ["an altered published value", (facts: ExternalPositionFact[]) => { facts[0].publishedValue = "0.99"; }, /published value/],
  ["a duplicate observation", (facts: ExternalPositionFact[]) => { facts.push({ ...facts[0] }); }, /Duplicate/],
  ["a missing observation", (facts: ExternalPositionFact[]) => { facts.pop(); }, /Incomplete/],
  ["a 2005 total debt row", (facts: ExternalPositionFact[]) => { facts.push({ ...find(facts, "ext_debt.total", 2006), year: 2005, periodEnd: "2005-12-31" }); }, /outside the approved coverage/],
  ["a second non-December row", (facts: ExternalPositionFact[]) => { find(facts, "ext_debt.total", 2024).periodEnd = "2024-06-30"; }, /period end/],
  ["a 2025 row dated 2025-09-30", (facts: ExternalPositionFact[]) => { find(facts, "reserves.total", 2025).periodEnd = "2025-09-30"; }, /period end/],
  ["two latest dates in one family", (facts: ExternalPositionFact[]) => {
    const f = find(facts, "ext_debt.total", lastYearOf(facts, true));
    f.periodEnd = f.periodEnd === `${f.year}-12-31` ? `${f.year}-06-30` : `${f.year}-12-31`;
  }, /period end/],
  ["a latest point dated outside its year", (facts: ExternalPositionFact[]) => {
    const last = lastYearOf(facts, false);
    for (const f of facts.filter(f => !isDebt(f) && f.year === last)) f.periodEnd = `${last + 1}-03-31`;
  }, /period end/],
  ["debt parts that do not add up", (facts: ExternalPositionFact[]) => { const f = find(facts, "ext_debt.government", 2020); setValue(f, new Decimal(f.value).plus(1).toFixed()); }, /groups/],
  ["a reserves residual of 31 million USD", (facts: ExternalPositionFact[]) => {
    const parts = ["reserves.fx", "reserves.gold", "reserves.sdr"].reduce((sum, id) => sum.plus(find(facts, id, 2020).value), new Decimal(0));
    setValue(find(facts, "reserves.total", 2020), parts.plus(31).toFixed());
  }, /residual/],
  ["a unit other than usd_million", (facts: ExternalPositionFact[]) => { (facts[0] as { unit: string }).unit = "gel_million"; }, /source contract/],
  ["a calculated status", (facts: ExternalPositionFact[]) => { (find(facts, "ext_debt.total", 2020) as { valueStatus: string }).valueStatus = "calculated"; }, /source contract/],
  ["a debt row from the reserves workbook", (facts: ExternalPositionFact[]) => { find(facts, "ext_debt.total", 2020).sourceId = "nbg_official_reserve_assets"; }, /source contract/],
  ["a negative amount", (facts: ExternalPositionFact[]) => { setValue(find(facts, "reserves.sdr", 2010), "-1"); }, /range/],
  ["gold before 2024 that is not the published zero", (facts: ExternalPositionFact[]) => { setValue(find(facts, "reserves.gold", 2010), "5"); }, /gold/],
  ["gold of zero from 2024", (facts: ExternalPositionFact[]) => { setValue(find(facts, "reserves.gold", 2025), "0"); }, /gold/],
  ["a changed 2025 anchor", (facts: ExternalPositionFact[]) => { setValue(find(facts, "reserves.total", 2025), new Decimal(find(facts, "reserves.total", 2025).value).plus(1).toFixed()); }, /anchor/],
] as const)("validation rejects %s", async (_, mutate, error) => {
  const facts = (await loadFacts()).map(f => ({ ...f }));
  mutate(facts);
  expect(() => validateExternalPositionFacts(facts)).toThrow(error);
});

test("validation accepts the next closed year, with or without a later point", async () => {
  const facts = await loadFacts();
  const last = lastYearOf(facts, false);
  expect(() => validateExternalPositionFacts(withNextYear(facts, false, `${last + 1}-03-31`))).not.toThrow();
  expect(() => validateExternalPositionFacts(withNextYear(facts, false, null))).not.toThrow();
  expect(() => validateExternalPositionFacts(withNextYear(withNextYear(facts, true, null), false, `${last + 1}-11-30`))).not.toThrow();
});

test("validation rejects a missing middle year, a moved first year and an indicator that stops early", async () => {
  const facts = await loadFacts();
  expect(() => validateExternalPositionFacts(facts.filter(f => !(f.indicatorId === "reserves.fx" && f.year === 2010)))).toThrow(/Incomplete/);
  expect(() => validateExternalPositionFacts(facts.filter(f => !(f.indicatorId === "ext_debt.total" && f.year === 2006)))).toThrow(/Incomplete/);
  const next = withNextYear(facts, false, `${lastYearOf(facts, false) + 1}-03-31`);
  expect(() => validateExternalPositionFacts(next.filter(f => !(f.indicatorId === "reserves.sdr" && f.year === lastYearOf(next, false))))).toThrow(/Incomplete/);
});

test("a re-run on unchanged files keeps every review date, so it writes the same bytes", async () => {
  const copy = await fs.mkdtemp(path.join(os.tmpdir(), "external-position-"));
  await fs.cp(path.join(root, "docs/Raw Data/External/nbg-external-position"), path.join(copy, "docs/Raw Data/External/nbg-external-position"), { recursive: true });
  await fs.mkdir(path.join(copy, "data/imports"), { recursive: true });
  const committed = await fs.readFile(path.join(root, "data/imports/external-position-annual.csv"));
  await fs.writeFile(path.join(copy, "data/imports/external-position-annual.csv"), committed);
  vi.stubEnv("DATA_REVIEWED_AT", "2031-01-31");
  try {
    await prepareExternalPositionData(copy, "write");
  } finally {
    vi.unstubAllEnvs();
  }
  expect((await fs.readFile(path.join(copy, "data/imports/external-position-annual.csv"))).equals(committed)).toBe(true);
  await fs.rm(copy, { recursive: true, force: true });
});

test("loading serves the canonical file", async () => {
  expect(await loadExternalPositionFacts()).toEqual(await loadFacts());
});

test("loading refuses a canonical file whose fingerprint differs from the report", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "external-position-"));
  try {
    await fs.mkdir(path.join(dir, "apps/web"), { recursive: true });
    await fs.mkdir(path.join(dir, "data/imports"), { recursive: true });
    await fs.mkdir(path.join(dir, "data/reports"), { recursive: true });
    const csv = await fs.readFile(path.join(root, "data/imports/external-position-annual.csv"), "utf8");
    expect(csv).toContain("27046.9");
    await fs.writeFile(path.join(dir, "data/imports/external-position-annual.csv"), csv.replace("27046.9", "27046.8"));
    await fs.copyFile(path.join(root, "data/reports/external-position-validation.json"), path.join(dir, "data/reports/external-position-validation.json"));
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(path.join(dir, "apps/web"));
    try {
      await expect(loadExternalPositionFacts()).rejects.toThrow(/fingerprint/);
    } finally {
      cwd.mockRestore();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("parity accepts equal decimals written differently and rejects a changed value, a changed period end or a missing row", async () => {
  const facts = await loadFacts();
  const total = facts.findIndex(f => f.indicatorId === "ext_debt.total" && f.year === 2025);
  expect(facts[total].publishedValue).toBe("27046.9");
  expect(() => assertExternalPositionParity(facts, facts.map(f => ({ ...f })))).not.toThrow();
  const padded = facts.map(f => ({ ...f }));
  padded[total].value = `${facts[total].value}0`;
  expect(() => assertExternalPositionParity(facts, padded)).not.toThrow();
  const changed = facts.map(f => ({ ...f }));
  changed[total].value = new Decimal(changed[total].value).plus("0.000001").toFixed();
  expect(() => assertExternalPositionParity(facts, changed)).toThrow();
  const moved = facts.map(f => ({ ...f }));
  const latest = moved.findIndex(f => f.indicatorId === "ext_debt.total" && f.year === lastYearOf(facts, true));
  moved[latest].periodEnd = moved[latest].periodEnd === `${moved[latest].year}-12-31` ? `${moved[latest].year}-06-30` : `${moved[latest].year}-12-31`;
  expect(() => assertExternalPositionParity(facts, moved)).toThrow();
  expect(() => assertExternalPositionParity(facts, facts.slice(1))).toThrow();
});

test("client facts carry dollars and mark the single latest point of each indicator", async () => {
  const facts = await loadFacts();
  const latest = find(facts, "reserves.total", lastYearOf(facts, false));
  expect(toClientExternalPositionFact(latest)).toEqual({
    year: latest.year, indicatorId: "reserves.total", value: Number(latest.publishedValue) * 1e6, latestPeriod: !latest.periodEnd.endsWith("-12-31"), periodEnd: latest.periodEnd, sourceId: "nbg_official_reserve_assets",
  });
  expect(toClientExternalPositionFact(find(facts, "reserves.total", 2025))).toMatchObject({ value: 6159300000, latestPeriod: false, periodEnd: "2025-12-31" });
  const points = facts.filter(f => !f.periodEnd.endsWith("-12-31"));
  expect(facts.filter(f => toClientExternalPositionFact(f).latestPeriod)).toEqual(points);
  expect(new Set(points.map(f => f.indicatorId)).size).toBe(points.length);
});

test("the database mirror round-trips exact decimals, period ends and source relations", async () => {
  const facts = await loadFacts();
  const rows = externalPositionMirrorCreateRows(facts, "external-run-1").map(row => ({ ...row, value: new Decimal(row.value as string), publishedValue: new Decimal(row.publishedValue as string) }));
  const db = (list: typeof rows) => ({ externalPositionFact: { findMany: async () => list } }) as unknown as Pick<Prisma.TransactionClient, "externalPositionFact">;
  const mirror = await loadExternalPositionFactsFromMirror(db(rows));
  expect(() => assertExternalPositionParity(facts, mirror)).not.toThrow();
  expect(rows[0].importRunId).toBe("external-run-1");
  expect(rows.every(row => row.sourceDocumentId === `source.${row.sourceId}`)).toBe(true);
  await expect(loadExternalPositionFactsFromMirror(db([{ ...rows[0], sourceDocumentId: "source.other" }]))).rejects.toThrow(/source relation/);
});

test("every archived source has a source-document row", async () => {
  const csv = await fs.readFile(path.join(root, "data/sources/source-documents.csv"));
  const ids = new Set((parse(csv, { columns: true, bom: true }) as Record<string, string>[]).map(r => r.source_id));
  expect(EXTERNAL_POSITION_PUBLIC_SOURCES.filter(id => !ids.has(externalPositionSourceDocumentId(id)))).toEqual([]);
});
