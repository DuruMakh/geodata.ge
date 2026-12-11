import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { expect, test, vi } from "vitest";
import { loadMoneyBanksFactsFromMirror, moneyBanksMirrorCreateRows } from "../../../lib/db/mirrorRows";
import { assertMoneyBanksParity, loadMoneyBanksFacts, toClientMoneyBanksFact } from "../../../lib/data/moneyBanks/importMoneyBanks";
import type { Prisma } from "../../../lib/generated/prisma/client";
import { MONEY_BANKS_CSV_HEADERS, prepareMoneyBanksData } from "../../../lib/data/moneyBanks/prepareMoneyBanks";
import {
  MONEY_BANKS_INDICATORS, MONEY_BANKS_LOAN_AREAS, MONEY_BANKS_LOAN_INDUSTRIES, MONEY_BANKS_LOAN_PURPOSES, MONEY_BANKS_PUBLIC_SOURCES, MONEY_BANKS_SOURCES, loansRegionIndicator, moneyBanksSourceDocumentId, type MoneyBanksFact,
} from "../../../lib/data/moneyBanks/types";
import { expectedMoneyBanksKeys, moneyBanksDisplayDecimals, validateMoneyBanksFacts } from "../../../lib/data/moneyBanks/validation";

const root = path.resolve(process.cwd(), "../..");
const loadFacts = async (): Promise<MoneyBanksFact[]> =>
  (parse(await fs.readFile(path.join(root, "data/imports/money-banks-annual.csv")), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[]).map(row => ({
    year: Number(row.year), indicatorId: row.indicator_id as MoneyBanksFact["indicatorId"], value: row.value, publishedValue: row.published_value,
    unit: row.unit as MoneyBanksFact["unit"], basis: row.basis as "actual", valueStatus: row.value_status as MoneyBanksFact["valueStatus"],
    sourceId: row.source_id, sourceSheet: row.source_sheet, sourceCell: row.source_cell, lastReviewedAt: row.last_reviewed_at,
  }));
const find = (facts: readonly MoneyBanksFact[], indicatorId: string, year: number) => facts.find(f => f.indicatorId === indicatorId && f.year === year)!;
/** Sets an exact value and keeps its published rounding consistent, so only the rule under test fails. */
const setValue = (f: MoneyBanksFact, value: string) => {
  const decimals = moneyBanksDisplayDecimals(f.indicatorId);
  return Object.assign(f, { value, publishedValue: new Decimal(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toFixed(decimals) });
};

test("serves every reviewed value over the approved coverage", async () => {
  const facts = await loadFacts();
  const lastYear = Math.max(...facts.map(f => f.year));
  expect(facts).toHaveLength(expectedMoneyBanksKeys(lastYear).size);
  expect(new Set(facts.map(f => f.indicatorId))).toEqual(new Set(MONEY_BANKS_INDICATORS));
  expect(new Set(facts.map(f => f.sourceId))).toEqual(new Set(MONEY_BANKS_SOURCES));
  expect(facts.every(f => f.basis === "actual" && /^\d{4}-\d{2}-\d{2}$/.test(f.lastReviewedAt))).toBe(true);
  expect(find(facts, "money.m3", 2025).publishedValue).toBe("57680.2");
  expect(find(facts, "rates.policy", 2025).publishedValue).toBe("8.00");
  // Every NBG interest rate is printed to two decimals (cell format 0.00); FSI ratios and aggregates to one.
  expect(find(facts, "rates.loans_total", 2010).publishedValue).toBe("18.56");
  expect(["rates.loans_gel", "rates.loans_fx", "rates.deposits_total", "rates.deposits_gel", "rates.deposits_fx"].map(moneyBanksDisplayDecimals)).toEqual([2, 2, 2, 2, 2]);
  expect(["banks.roe", "money.m3", "deposits.fx_share"].map(moneyBanksDisplayDecimals)).toEqual([1, 1, 1]);
  expect(find(facts, "deposits.fx_share", 2025).publishedValue).toBe("48.6");
  expect(Math.min(...facts.filter(f => f.indicatorId === "rates.policy").map(f => f.year))).toBe(2008);
  // Every indicator ends on the same, last closed year.
  expect(new Set(MONEY_BANKS_INDICATORS.map(id => Math.max(...facts.filter(f => f.indicatorId === id).map(f => f.year))))).toEqual(new Set([lastYear]));
});

/** The committed facts with every indicator's last year repeated as the next year: the identities still hold. */
const withNextYear = (facts: readonly MoneyBanksFact[]) => {
  const lastYear = Math.max(...facts.map(f => f.year));
  return [...facts, ...facts.filter(f => f.year === lastYear).map(f => ({ ...f, year: lastYear + 1 }))];
};

test("validation accepts one more closed year for every indicator", async () => {
  const facts = withNextYear(await loadFacts());
  expect(() => validateMoneyBanksFacts(facts)).not.toThrow();
});

test("validation rejects a missing middle year, a moved first year and an indicator that stops early", async () => {
  const facts = await loadFacts();
  expect(() => validateMoneyBanksFacts(facts.filter(f => !(f.indicatorId === "money.m3" && f.year === 2010)))).toThrow(/Incomplete/);
  expect(() => validateMoneyBanksFacts(facts.filter(f => !(f.indicatorId === "money.m3" && f.year === 1995)))).toThrow(/Incomplete/);
  const next = withNextYear(facts);
  const lastYear = Math.max(...next.map(f => f.year));
  expect(() => validateMoneyBanksFacts(next.filter(f => !(f.indicatorId === "rates.policy" && f.year === lastYear)))).toThrow(/Incomplete/);
});

test("a re-run on unchanged files keeps every review date, so it writes the same bytes", async () => {
  const copy = await fs.mkdtemp(path.join(os.tmpdir(), "money-banks-"));
  await fs.cp(path.join(root, "docs/Raw Data/Money/nbg-money-banks-annual"), path.join(copy, "docs/Raw Data/Money/nbg-money-banks-annual"), { recursive: true });
  await fs.mkdir(path.join(copy, "data/imports"), { recursive: true });
  const committed = await fs.readFile(path.join(root, "data/imports/money-banks-annual.csv"));
  await fs.writeFile(path.join(copy, "data/imports/money-banks-annual.csv"), committed);
  vi.stubEnv("DATA_REVIEWED_AT", "2031-01-31");
  try {
    await prepareMoneyBanksData(copy, "write");
  } finally {
    vi.unstubAllEnvs();
  }
  expect((await fs.readFile(path.join(copy, "data/imports/money-banks-annual.csv"))).equals(committed)).toBe(true);
  await fs.rm(copy, { recursive: true, force: true });
});

test("the loan detail series and their years", async () => {
  const facts = await loadFacts();
  const span = (indicatorId: string) => { const years = facts.filter(f => f.indicatorId === indicatorId).map(f => f.year); return [Math.min(...years), Math.max(...years)]; };
  expect(MONEY_BANKS_INDICATORS).toHaveLength(87);
  expect(span("borrowers.total")[0]).toBe(2003);
  expect(span("borrowers.households")[0]).toBe(2015);
  expect(find(facts, "loans_region.region_racha_lechkhumi_kvemo_svaneti.fx", 2025).publishedValue).toBe("0.3");
  expect(find(facts, "borrowers.total", 2025).publishedValue).toBe("69035.7");
  expect(find(facts, "borrowers.households", 2025).publishedValue).toBe("37355.4");
  expect(find(facts, "loans_region.georgia.total", 2025).publishedValue).toBe("71780.2");
  expect(find(facts, "loans_region.region_tbilisi.total", 2025).publishedValue).toBe("52420.1");
  expect(find(facts, "households.purpose.home", 2025).valueStatus).toBe("calculated");
  expect(find(facts, "borrowers.businesses", 2025).valueStatus).toBe("official");
  expect(loansRegionIndicator("region_imereti", "gel")).toBe("loans_region.region_imereti.gel");
  expect(MONEY_BANKS_LOAN_AREAS).toHaveLength(12);
  expect(MONEY_BANKS_LOAN_INDUSTRIES).toHaveLength(11);
  expect(MONEY_BANKS_LOAN_PURPOSES).toHaveLength(7);
});

test("published values round from the value as Excel displays it, as NBG prints them", async () => {
  const facts = await loadFacts();
  // Interest rates publish to the two decimals NBG prints: 8.4499999999999993 is shown 8.45.
  expect(find(facts, "rates.deposits_gel", 2013)).toMatchObject({ value: "8.4499999999999993", publishedValue: "8.45" });
  expect(find(facts, "rates.deposits_fx", 2003)).toMatchObject({ value: "8.9499999999999993", publishedValue: "8.95" });
  validateMoneyBanksFacts(facts);
  // At one decimal the same stored value, shown 8.45 to 15 significant digits, publishes 8.5, so 8.4 (rounding the full double) is rejected.
  const ratio = find(facts, "banks.roa", 2015);
  Object.assign(ratio, { value: "8.4499999999999993", publishedValue: "8.5" });
  validateMoneyBanksFacts(facts);
  ratio.publishedValue = "8.4";
  expect(() => validateMoneyBanksFacts(facts)).toThrow(/published value/);
});

test("the canonical file is UTF-8 with a BOM and the agreed header", async () => {
  const bytes = await fs.readFile(path.join(root, "data/imports/money-banks-annual.csv"));
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(bytes.toString("utf8").slice(1).split("\n")[0]).toBe(MONEY_BANKS_CSV_HEADERS.join(","));
});

test("the series breaks are served with demography's columns, the bank-health ones first", async () => {
  const bytes = await fs.readFile(path.join(root, "data/imports/money-banks-series-breaks.csv"));
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const rows = parse(bytes, { columns: true, bom: true }) as Record<string, string>[];
  expect(Object.keys(rows[0])).toEqual(["break_id", "applies_to", "reference_date", "reason", "source_note"]);
  expect(rows.slice(0, 2).map(r => [r.break_id, r.applies_to, r.reference_date])).toEqual([
    ["fsi_method_2022", "banks.npl_ratio;banks.roe", "2022-01-01"],
    ["fsi_ifrs_2023", "banks.npl_ratio;banks.roa;banks.roe;banks.capital_ratio;banks.tier1_ratio", "2023-01-01"],
  ]);
});

test("validation rejects regions that do not add up to Georgia", async () => {
  const facts = (await loadFacts()).map(f => ({ ...f }));
  const f = find(facts, "loans_region.region_tbilisi.gel", 2020);
  setValue(f, new Decimal(f.value).plus(10).toFixed());
  expect(() => validateMoneyBanksFacts(facts)).toThrow(/regions differ from Georgia/);
});

test("the break register lists the four loan breaks", async () => {
  const rows = parse(await fs.readFile(path.join(root, "data/imports/money-banks-series-breaks.csv")), { columns: true, bom: true }) as Record<string, string>[];
  expect(rows.map(r => r.break_id)).toEqual(["fsi_method_2022", "fsi_ifrs_2023", "loans_activity_2014", "loans_overdue_2015", "loans_sector_2022", "loans_microbanks_2025"]);
});

test.each([
  ["an altered published value", (facts: MoneyBanksFact[]) => { facts[0].publishedValue = "0.99"; }, /published value/],
  ["a duplicate observation", (facts: MoneyBanksFact[]) => { facts.push({ ...facts[0] }); }, /Duplicate/],
  ["a missing observation", (facts: MoneyBanksFact[]) => { facts.pop(); }, /Incomplete/],
  ["a 2007 National Bank rate", (facts: MoneyBanksFact[]) => { facts.push({ ...find(facts, "rates.policy", 2008), year: 2007 }); }, /outside the approved coverage/],
  ["a 2014 legal-entity deposit", (facts: MoneyBanksFact[]) => { facts.push({ ...find(facts, "deposits.legal_entities", 2015), year: 2014 }); }, /outside the approved coverage/],
  ["lari plus foreign currency differing from total loans", (facts: MoneyBanksFact[]) => { const f = find(facts, "loans.gel", 2020); setValue(f, new Decimal(f.value).plus(1).toFixed()); }, /loans/],
  ["lari plus foreign currency differing from total deposits", (facts: MoneyBanksFact[]) => { const f = find(facts, "deposits.total", 2020); setValue(f, new Decimal(f.value).plus(1).toFixed()); }, /deposits/],
  ["people plus companies differing from all deposits", (facts: MoneyBanksFact[]) => { const f = find(facts, "deposits.legal_entities", 2020); setValue(f, new Decimal(f.value).plus(1).toFixed()); }, /deposits/],
  ["M1 above M2", (facts: MoneyBanksFact[]) => { setValue(find(facts, "money.m1", 2010), new Decimal(find(facts, "money.m2", 2010).value).plus(1).toFixed()); }, /order/],
  ["a foreign-currency share of 101", (facts: MoneyBanksFact[]) => { setValue(find(facts, "deposits.fx_share", 2025), "101"); }, /range/],
  ["a negative amount", (facts: MoneyBanksFact[]) => { setValue(find(facts, "money.m0", 2010), "-1"); }, /range/],
  ["a calculated status on M3", (facts: MoneyBanksFact[]) => { find(facts, "money.m3", 2020).valueStatus = "calculated"; }, /source contract/],
  ["an official status on total deposits", (facts: MoneyBanksFact[]) => { find(facts, "deposits.total", 2020).valueStatus = "official"; }, /source contract/],
  ["a bank-health row from the wrong file", (facts: MoneyBanksFact[]) => { find(facts, "banks.roa", 2021).sourceId = "nbg_fsi"; }, /source contract/],
  ["a share that does not follow its amounts", (facts: MoneyBanksFact[]) => { setValue(find(facts, "loans.fx_share", 2020), "10"); }, /calculated/],
  ["borrowers that do not add up to all loans", (facts: MoneyBanksFact[]) => { const f = find(facts, "borrowers.businesses", 2020); setValue(f, new Decimal(f.value).plus(1).toFixed()); }, /borrowers do not add up to all loans/],
  ["people and individual entrepreneurs that do not add up to households", (facts: MoneyBanksFact[]) => { const f = find(facts, "borrowers.individual_entrepreneurs", 2020); setValue(f, new Decimal(f.value).plus(1).toFixed()); }, /people and individual entrepreneurs do not add up to households/],
  ["industries that do not add up to businesses", (facts: MoneyBanksFact[]) => { const f = find(facts, "borrowers.industry.trade", 2020); setValue(f, new Decimal(f.value).plus(1).toFixed()); }, /industries do not add up to businesses/],
  ["an area whose lari plus foreign currency differs from its total", (facts: MoneyBanksFact[]) => { const f = find(facts, "loans_region.region_imereti.total", 2020); setValue(f, new Decimal(f.value).plus(1).toFixed()); }, /area lari plus foreign currency differs from its total/],
  ["a changed 2025 anchor", (facts: MoneyBanksFact[]) => { setValue(find(facts, "money.m3", 2025), "57680.3"); }, /anchor/],
] as const)("validation rejects %s", async (_, mutate, error) => {
  const facts = (await loadFacts()).map(f => ({ ...f }));
  mutate(facts);
  expect(() => validateMoneyBanksFacts(facts)).toThrow(error);
});

test("negative return on assets and equity are allowed", async () => {
  const facts = (await loadFacts()).map(f => ({ ...f }));
  expect(Math.min(...facts.filter(f => f.indicatorId === "banks.roe").map(f => Number(f.value)))).toBeLessThan(0);
  expect(() => validateMoneyBanksFacts(facts)).not.toThrow();
});

test("loading serves the same values as the canonical file", async () => {
  const facts = await loadMoneyBanksFacts();
  expect(facts).toEqual(await loadFacts());
});

test("loading refuses a canonical file whose fingerprint differs from the report", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "money-banks-"));
  try {
    await fs.mkdir(path.join(dir, "apps/web"), { recursive: true });
    await fs.mkdir(path.join(dir, "data/imports"), { recursive: true });
    await fs.mkdir(path.join(dir, "data/reports"), { recursive: true });
    const csv = await fs.readFile(path.join(root, "data/imports/money-banks-annual.csv"), "utf8");
    await fs.writeFile(path.join(dir, "data/imports/money-banks-annual.csv"), csv.replace("57680.2", "57680.3"));
    await fs.copyFile(path.join(root, "data/reports/money-banks-validation.json"), path.join(dir, "data/reports/money-banks-validation.json"));
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(path.join(dir, "apps/web"));
    try {
      await expect(loadMoneyBanksFacts()).rejects.toThrow(/fingerprint/);
    } finally {
      cwd.mockRestore();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("parity accepts equal decimals written differently and rejects a changed or missing value", async () => {
  const facts = await loadFacts();
  const m3 = facts.findIndex(f => f.indicatorId === "money.m3" && f.year === 2025);
  const policy = facts.findIndex(f => f.indicatorId === "rates.policy" && f.year === 2025);
  expect(facts[policy].value).toMatch(/^8(\.0+)?$/);
  expect(() => assertMoneyBanksParity(facts, facts.map(f => ({ ...f })))).not.toThrow();
  const rewritten = facts.map(f => ({ ...f }));
  rewritten[policy].value = "8";
  rewritten[policy].publishedValue = "8.00";
  const padded = rewritten.map(f => ({ ...f }));
  padded[policy].value = "8.00";
  expect(() => assertMoneyBanksParity(rewritten, padded)).not.toThrow();
  const changed = facts.map(f => ({ ...f }));
  changed[m3].value = new Decimal(changed[m3].value).plus("0.000001").toFixed();
  expect(() => assertMoneyBanksParity(facts, changed)).toThrow();
  expect(() => assertMoneyBanksParity(facts, facts.slice(1))).toThrow();
});

test("client facts carry numeric values in lari or percent with their display precision", async () => {
  const facts = await loadFacts();
  expect(toClientMoneyBanksFact(find(facts, "money.m3", 2025))).toMatchObject({ value: 57680200000, unit: "gel", decimals: 1, indicatorId: "money.m3", year: 2025, valueStatus: "official" });
  expect(toClientMoneyBanksFact(find(facts, "rates.policy", 2025))).toMatchObject({ value: 8, unit: "percent", decimals: 2 });
  expect(toClientMoneyBanksFact(find(facts, "banks.roe", 2025))).toMatchObject({ unit: "percent", decimals: 1 });
  expect(toClientMoneyBanksFact(find(facts, "deposits.fx_share", 2025))).toMatchObject({ value: 48.6, valueStatus: "calculated" });
});

test("the database mirror round-trips exact decimals and source relations", async () => {
  const facts = await loadFacts();
  const rows = moneyBanksMirrorCreateRows(facts, "money-run-1").map(row => ({ ...row, value: new Decimal(row.value as string), publishedValue: new Decimal(row.publishedValue as string) }));
  const db = (list: typeof rows) => ({ moneyBanksFact: { findMany: async () => list } }) as unknown as Pick<Prisma.TransactionClient, "moneyBanksFact">;
  const mirror = await loadMoneyBanksFactsFromMirror(db(rows));
  expect(() => assertMoneyBanksParity(facts, mirror)).not.toThrow();
  expect(rows[0].importRunId).toBe("money-run-1");
  expect(rows.every(row => row.sourceDocumentId === `source.${row.sourceId}`)).toBe(true);
  await expect(loadMoneyBanksFactsFromMirror(db([{ ...rows[0], sourceDocumentId: "source.other" }]))).rejects.toThrow(/source relation/);
});

test("every archived source has a source-document row", async () => {
  const csv = await fs.readFile(path.join(root, "data/sources/source-documents.csv"));
  const ids = new Set((parse(csv, { columns: true, bom: true }) as Record<string, string>[]).map(r => r.source_id));
  expect(MONEY_BANKS_PUBLIC_SOURCES.filter(id => !ids.has(moneyBanksSourceDocumentId(id)))).toEqual([]);
});
