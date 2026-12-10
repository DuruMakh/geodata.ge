import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, expect, test, vi } from "vitest";
import { cellPattern } from "../../helpers/workbookXml";
import { copyRoot } from "../../helpers/recipeFixtures";
import { assertBusinessParity, loadBusinessFacts, toClientBusinessFact } from "../../../lib/data/business/importBusiness";
import { businessMirrorCreateRows, loadBusinessFactsFromMirror } from "../../../lib/db/mirrorRows";
import type { Prisma } from "../../../lib/generated/prisma/client";
import { BUSINESS_CSV_HEADERS, prepareBusinessData } from "../../../lib/data/business/prepareBusiness";
import { BUSINESS_INDICATORS, BUSINESS_PUBLIC_SOURCES, BUSINESS_SOURCES, businessSourceDocumentId, type BusinessFact, type BusinessIndicator } from "../../../lib/data/business/types";
import { businessDisplayDecimals, businessLastYears, expectedBusinessKeys, validateBusinessFacts } from "../../../lib/data/business/validation";

const root = path.resolve(process.cwd(), "../..");
const research = path.join(root, "docs/Raw Data/Business/geostat-business-annual");
const readCsv = async (file: string) => parse(await fs.readFile(file), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
const loadFacts = async (): Promise<BusinessFact[]> =>
  (await readCsv(path.join(root, "data/imports/business-annual.csv"))).map(row => ({
    year: Number(row.year), indicatorId: row.indicator_id as BusinessIndicator, value: row.value, publishedValue: row.published_value,
    unit: row.unit as BusinessFact["unit"], basis: row.basis as "actual", valueStatus: row.value_status as "official",
    sourceId: row.source_id, sourceSheet: row.source_sheet, sourceCell: row.source_cell, lastReviewedAt: row.last_reviewed_at,
  }));
const find = (facts: readonly BusinessFact[], indicatorId: string, year: number) => facts.find(f => f.indicatorId === indicatorId && f.year === year)!;
/** Sets an exact value and keeps its published rounding consistent, so only the rule under test fails. */
const setValue = (f: BusinessFact, value: string) => {
  const decimals = businessDisplayDecimals(f.indicatorId);
  return Object.assign(f, { value, publishedValue: new Decimal(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toFixed(decimals) });
};
const plus = (f: BusinessFact, amount: string) => setValue(f, new Decimal(f.value).plus(amount).toFixed());

test("the committed canonical files match a fresh preparation from the research package", async () => {
  await expect(prepareBusinessData(root, "check")).resolves.toBeUndefined();
}, 60_000);

test("serves every reviewed value of the research package over its coverage", async () => {
  const facts = await loadFacts();
  const report = JSON.parse(await fs.readFile(path.join(research, "validation-report.json"), "utf8")) as { primary_observation_count: number };
  expect(facts).toHaveLength(report.primary_observation_count);
  expect(BUSINESS_INDICATORS).toHaveLength(284);
  expect(new Set(facts.map(f => f.indicatorId))).toEqual(new Set(BUSINESS_INDICATORS));
  expect(new Set(facts.map(f => f.sourceId))).toEqual(new Set(BUSINESS_SOURCES));
  expect(facts.every(f => f.basis === "actual" && f.valueStatus === "official" && /^\d{4}-\d{2}-\d{2}$/.test(f.lastReviewedAt))).toBe(true);
  expect(find(facts, "business.turnover.total", 2025).publishedValue).toBe("253725.5");
  expect(find(facts, "business.turnover.size_large", 2025).publishedValue).toBe("173004.5");
  expect(find(facts, "business.active.total", 2024).publishedValue).toBe("249543");
  expect(businessLastYears(facts)).toMatchObject({ turnover: 2025, profit: 2025, active: 2025, death_rate: 2025 });
});

test("the expected keys are the package's coverage, without its unavailable years", async () => {
  const keys = new Set<string>();
  for (const row of await readCsv(path.join(research, "coverage.csv"))) {
    const unavailable = row.unavailable_years ? row.unavailable_years.split(";").map(Number) : [];
    for (let year = Number(row.first_year); year <= Number(row.last_year); year++) if (!unavailable.includes(year)) keys.add(`${row.indicator_id}:${year}`);
  }
  const expected = expectedBusinessKeys(businessLastYears(await loadFacts()));
  expect(expected).toEqual(keys);
  // Geostat's December 2026 edition prints the section death rates of 2016 and 2019 as well.
  expect(expected.has("business.death_rate.sector_a:2016")).toBe(true);
  expect(expected.has("business.death_rate.total:2016")).toBe(true);
});

test("published values round from the value as Excel displays it", async () => {
  const facts = await loadFacts();
  expect(find(facts, "business.turnover.sector_a", 2004)).toMatchObject({ value: "25.863899825519319", publishedValue: "25.9" });
  expect(find(facts, "business.employed.size_medium", 2006)).toMatchObject({ value: "99592.295662591016", publishedValue: "99592" });
});

test("the canonical file is UTF-8 with a BOM and the agreed header", async () => {
  const bytes = await fs.readFile(path.join(root, "data/imports/business-annual.csv"));
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(bytes.toString("utf8").slice(1).split("\n")[0]).toBe(BUSINESS_CSV_HEADERS.join(","));
});

test("the 2006 survey-scope break covers every sales and jobs series", async () => {
  const rows = await readCsv(path.join(root, "data/imports/business-series-breaks.csv"));
  expect(rows.map(r => [r.break_id, r.reference_date])).toEqual([["survey_scope_2006", "2006-01-01"]]);
  expect(new Set(rows[0].applies_to.split(";"))).toEqual(new Set(BUSINESS_INDICATORS.filter(id => /^business\.(turnover|employed)\./.test(id))));
});

test.each([
  ["an altered published value", (facts: BusinessFact[]) => { facts[0].publishedValue = "0.99"; }, /published value/],
  ["a duplicate observation", (facts: BusinessFact[]) => { facts.push({ ...facts[0] }); }, /Duplicate/],
  ["a missing observation", (facts: BusinessFact[]) => { facts.pop(); }, /Incomplete/],
  ["a 2005 survey region row", (facts: BusinessFact[]) => { facts.push({ ...find(facts, "business.turnover.region_guria", 2006), year: 2005 }); }, /region before 2006/],
  ["a lone row for the year after a measure's last", (facts: BusinessFact[]) => { facts.push({ ...find(facts, "business.turnover.total", 2025), year: 2026 }); }, /Incomplete/],
  ["a 2013 active-firms row", (facts: BusinessFact[]) => { facts.push({ ...find(facts, "business.active.total", 2014), year: 2013 }); }, /outside the approved coverage/],
  ["sizes not adding up to the total", (facts: BusinessFact[]) => { plus(find(facts, "business.turnover.size_small", 2020), "10"); }, /turnover sizes do not add up/],
  ["regions drifting from their recorded difference", (facts: BusinessFact[]) => { plus(find(facts, "business.turnover.region_guria", 2025), "0.1"); }, /turnover regions do not add up/],
  ["firm sections not adding up exactly", (facts: BusinessFact[]) => { plus(find(facts, "business.active.sector_unknown", 2020), "1"); }, /active sections do not add up/],
  ["a birth rate that disagrees with births per active firm", (facts: BusinessFact[]) => { setValue(find(facts, "business.birth_rate.total", 2020), "30.0"); }, /birth_rate is not births per 100 active firms/],
  ["a calculated status", (facts: BusinessFact[]) => { (find(facts, "business.turnover.total", 2020) as { valueStatus: string }).valueStatus = "calculated"; }, /source contract/],
  ["a section O row", (facts: BusinessFact[]) => { facts.push({ ...find(facts, "business.active.sector_n", 2020), indicatorId: "business.active.sector_o" as BusinessIndicator }); }, /identity/],
  ["a changed anchor", (facts: BusinessFact[]) => { setValue(find(facts, "business.turnover.size_large", 1999), "766.0"); }, /anchor/],
] as const)("validation rejects %s", async (_, mutate, error) => {
  const facts = (await loadFacts()).map(f => ({ ...f }));
  validateBusinessFacts(facts);
  mutate(facts);
  expect(() => validateBusinessFacts(facts)).toThrow(error);
});

test("loading serves the same values as the canonical file", async () => {
  const facts = await loadBusinessFacts();
  expect(facts).toHaveLength((await readCsv(path.join(root, "data/imports/business-annual.csv"))).length);
  expect(facts).toEqual(await loadFacts());
});

test("loading refuses a canonical file whose fingerprint differs from the report", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "business-"));
  try {
    await fs.mkdir(path.join(dir, "apps/web"), { recursive: true });
    await fs.mkdir(path.join(dir, "data/imports"), { recursive: true });
    await fs.mkdir(path.join(dir, "data/reports"), { recursive: true });
    const csv = await fs.readFile(path.join(root, "data/imports/business-annual.csv"), "utf8");
    const altered = csv.replace("253725.5", "253725.6");
    expect(altered).not.toBe(csv);
    await fs.writeFile(path.join(dir, "data/imports/business-annual.csv"), altered);
    await fs.copyFile(path.join(root, "data/reports/business-validation.json"), path.join(dir, "data/reports/business-validation.json"));
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(path.join(dir, "apps/web"));
    try {
      await expect(loadBusinessFacts()).rejects.toThrow(/fingerprint/);
    } finally {
      cwd.mockRestore();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("parity accepts equal decimals written differently and rejects a changed or missing value", async () => {
  const facts = await loadFacts();
  const employed = facts.findIndex(f => f.indicatorId === "business.employed.total" && f.year === 2025);
  expect(facts[employed].value).toBe("899026");
  expect(() => assertBusinessParity(facts, facts.map(f => ({ ...f })))).not.toThrow();
  const padded = facts.map(f => ({ ...f }));
  padded[employed].value = "899026.0";
  expect(() => assertBusinessParity(facts, padded)).not.toThrow();
  const changed = facts.map(f => ({ ...f }));
  changed[employed].value = "899027";
  changed[employed].publishedValue = "899027";
  expect(() => assertBusinessParity(facts, changed)).toThrow();
  expect(() => assertBusinessParity(facts, facts.slice(1))).toThrow();
});

test("client facts carry numeric values in lari, persons, firms or percent with their display precision", async () => {
  const facts = await loadFacts();
  expect(toClientBusinessFact(find(facts, "business.turnover.total", 2025))).toMatchObject({ year: 2025, indicatorId: "business.turnover.total", value: 253725500000, unit: "gel", decimals: 1 });
  expect(toClientBusinessFact(find(facts, "business.employed.total", 2025))).toMatchObject({ value: 899026, unit: "persons", decimals: 0 });
  expect(toClientBusinessFact(find(facts, "business.active.total", 2024))).toMatchObject({ value: 249543, unit: "enterprises", decimals: 0 });
  const rate = find(facts, "business.birth_rate.total", 2020);
  expect(toClientBusinessFact(rate)).toMatchObject({ value: Number(rate.publishedValue), unit: "percent", decimals: 1 });
});

test("the database mirror round-trips exact decimals and source relations", async () => {
  const facts = await loadFacts();
  const rows = businessMirrorCreateRows(facts, "business-run-1").map(row => ({ ...row, value: new Decimal(row.value as string), publishedValue: new Decimal(row.publishedValue as string) }));
  const db = (list: typeof rows) => ({ businessFact: { findMany: async () => list } }) as unknown as Pick<Prisma.TransactionClient, "businessFact">;
  const mirror = await loadBusinessFactsFromMirror(db(rows));
  expect(() => assertBusinessParity(facts, mirror)).not.toThrow();
  expect(rows[0].importRunId).toBe("business-run-1");
  expect(rows.every(row => row.sourceDocumentId === `source.${row.sourceId}`)).toBe(true);
  await expect(loadBusinessFactsFromMirror(db([{ ...rows[0], sourceDocumentId: "source.other" }]))).rejects.toThrow(/source relation/);
});

test("every archived source has a source-document row", async () => {
  const csv = await fs.readFile(path.join(root, "data/sources/source-documents.csv"));
  const ids = new Set((parse(csv, { columns: true, bom: true }) as Record<string, string>[]).map(r => r.source_id));
  expect(BUSINESS_PUBLIC_SOURCES.filter(id => !ids.has(businessSourceDocumentId(id)))).toEqual([]);
});

// ---- The recipe on files that change: a package prepared on a temporary copy of the repository's inputs ----------------

const PACKAGE = "docs/Raw Data/Business/geostat-business-annual";
const temporary: string[] = [];
afterEach(async () => {
  delete process.env.DATA_REVIEWED_AT;
  await Promise.all(temporary.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

/** A temporary copy of everything the Python recipe, the independent check and the promoter read, with the canonical CSV they replace. */
async function copyBusinessRoot() {
  const dir = await copyRoot(temporary, root, "business-run-", [
    PACKAGE, "docs/Raw Data/Unemployment/geostat-labour-force-annual/prepare.py", "docs/Raw Data/_tools/extra_year.py", "data/methodology/source-archives/business.csv",
    "data/imports/business-annual.csv", "data/imports/business-series-breaks.csv", "data/reports/business-validation.json",
  ]);
  // verify_independent.mjs finds SheetJS through ../../../../apps/web.
  await fs.mkdir(path.join(dir, "apps/web"), { recursive: true });
  await fs.writeFile(path.join(dir, "apps/web/package.json"), "{}");
  await fs.symlink(path.resolve(process.cwd(), "node_modules"), path.join(dir, "apps/web/node_modules"), "dir");
  return dir;
}

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
}

/** The research package regenerated from its archived workbooks, as `python3 prepare.py` and `node verify_independent.mjs` do. */
function rebuildPackage(dir: string) {
  const directory = path.join(dir, PACKAGE);
  run("python3", ["-I", path.join(directory, "prepare.py")], dir);
  run("node", [path.join(directory, "verify_independent.mjs")], dir);
}

async function csvRows(dir: string): Promise<(Record<string, string> & { key: string })[]> {
  return (await readCsv(path.join(dir, "data/imports/business-annual.csv"))).map(row => ({ ...row, key: `${row.indicator_id}:${row.year}` }));
}

test("business runs on a file with one more year, with no code edit", async () => {
  const committed = await csvRows(root);
  const dir = await copyBusinessRoot();
  run("python3", ["-I", path.join(dir, PACKAGE, "one_more_year.py"), dir], dir);
  rebuildPackage(dir);
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  await prepareBusinessData(dir, "write");
  const next = await csvRows(dir);
  const series = new Set(committed.map(row => row.indicator_id));
  expect(next).toHaveLength(committed.length + series.size);
  const before = new Map(committed.map(row => [row.key, row]));
  const added = next.filter(row => !before.has(row.key));
  expect(added.map(row => row.indicator_id).sort()).toEqual([...series].sort());
  expect(added.every(row => row.last_reviewed_at === "2027-01-20")).toBe(true);
  for (const row of next.filter(row => before.has(row.key))) {
    const old = before.get(row.key)!;
    expect([row.value, row.published_value, row.last_reviewed_at]).toEqual([old.value, old.published_value, old.last_reviewed_at]);
  }
  const asFacts = (rows: typeof next) => rows.map(row => ({ year: Number(row.year), indicatorId: row.indicator_id }) as BusinessFact);
  const lastYears = businessLastYears(asFacts(next));
  const expectedYears = Object.fromEntries(Object.entries(businessLastYears(asFacts(committed))).map(([measure, year]) => [measure, year + 1]));
  expect(lastYears).toEqual(expectedYears);
  expect(Object.keys(lastYears)).toEqual(expect.arrayContaining(["turnover", "employed", "investment", "profit", "loss", "active", "births", "deaths"]));
  const acceptance = JSON.parse(await fs.readFile(path.join(dir, "data/reports/business-validation.json"), "utf8"));
  expect(acceptance).toMatchObject({ status: "passed", observations: next.length, reviewedAt: "2027-01-20", years: { min: Math.min(...asFacts(committed).map(f => f.year)), max: Math.max(...asFacts(next).map(f => f.year)) } });
}, 180_000);

test("business re-run on unchanged files is byte-identical", async () => {
  const dir = await copyBusinessRoot();
  const outputs = ["data/imports/business-annual.csv", "data/imports/business-series-breaks.csv", "data/reports/business-validation.json"];
  const read = () => Promise.all(outputs.map(file => fs.readFile(path.join(dir, file))));
  process.env.DATA_REVIEWED_AT = "2027-02-01";
  await prepareBusinessData(dir, "write");
  const first = await read();
  process.env.DATA_REVIEWED_AT = "2027-03-15";
  await prepareBusinessData(dir, "write");
  expect(await read()).toEqual(first);
  for (const [index, file] of outputs.entries()) expect(first[index]).toEqual(await fs.readFile(path.join(root, file)));
  await expect(prepareBusinessData(dir, "check")).resolves.toBeUndefined();
}, 60_000);

/** The workbook with one stored number replaced: `cell` of the named sheet. */
function reviseCell(bytes: Buffer, sheetName: string, cell: string, value: string): Buffer {
  const entries = unzipSync(bytes);
  const workbook = strFromU8(entries["xl/workbook.xml"]), relations = strFromU8(entries["xl/_rels/workbook.xml.rels"]);
  const id = new RegExp(`<sheet [^>]*name="${sheetName}"[^>]*r:id="([^"]+)"`).exec(workbook)![1];
  const target = new RegExp(`<Relationship [^>]*Id="${id}"[^>]*Target="([^"]+)"|<Relationship [^>]*Target="([^"]+)"[^>]*Id="${id}"`).exec(relations)!;
  const file = `xl/${(target[1] ?? target[2]).replace(/^\/?(xl\/)?/, "")}`;
  const xml = strFromU8(entries[file]);
  entries[file] = strToU8(xml.replace(cellPattern(cell), match => match.replace(/<v>[^<]*<\/v>/, `<v>${value}</v>`)));
  return Buffer.from(zipSync(entries));
}

test("business moves a row's review date when Geostat revises a past value, and no other row's", async () => {
  const dir = await copyBusinessRoot();
  const committed = await csvRows(root);
  const target = committed.find(row => row.indicator_id === "business.profit.region_imereti" && row.year === "2015")!;
  const file = path.join(dir, PACKAGE, "official/0502EN0114_Profit-and-loss.xlsx");
  const revised = new Decimal(target.value).plus("0.1").toFixed();
  const bytes = reviseCell(await fs.readFile(file), target.source_sheet, target.source_cell, revised);
  await fs.writeFile(file, bytes);
  // The archive row of the file follows it, as the update tool leaves it.
  const archive = path.join(dir, "data/methodology/source-archives/business.csv");
  const text = (await fs.readFile(archive, "utf8")).split("\n").map(line => {
    if (!line.includes("official/0502EN0114_Profit-and-loss.xlsx")) return line;
    const cells = line.split(",");
    const index = cells.findIndex(cell => /^[0-9a-f]{64}$/.test(cell));
    return [...cells.slice(0, index - 1), String(bytes.length), createHash("sha256").update(bytes).digest("hex"), ...cells.slice(index + 1)].join(",");
  }).join("\n");
  await fs.writeFile(archive, text);
  rebuildPackage(dir);
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  await prepareBusinessData(dir, "write");
  const next = await csvRows(dir);
  const before = new Map(committed.map(row => [row.key, row]));
  const moved = next.filter(row => row.last_reviewed_at !== before.get(row.key)!.last_reviewed_at);
  expect(moved.map(row => row.key)).toEqual([target.key]);
  expect(moved[0]).toMatchObject({ value: revised, last_reviewed_at: "2027-01-20" });
  expect(next.filter(row => row.value !== before.get(row.key)!.value).map(row => row.key)).toEqual([target.key]);
}, 180_000);

test("business stops when the new files no longer carry a published row", async () => {
  const dir = await copyBusinessRoot();
  const file = path.join(dir, "data/imports/business-annual.csv");
  const csv = await fs.readFile(file, "utf8");
  const [header, first] = csv.split("\n");
  await fs.writeFile(file, `${csv.trimEnd()}\n${first.replace(/^\ufeff?\d{4}/, "1990")}\n`);
  expect(header).toContain("indicator_id");
  await expect(prepareBusinessData(dir, "write")).rejects.toThrow(/no longer carry 1 published observation[\s\S]*no official row is removed/);
}, 60_000);

test("firm regions add up exactly in every year; a new year's survey parts must reconcile too", async () => {
  const facts = (await loadFacts()).map(f => ({ ...f }));
  // A firm measure's regions must equal Georgia exactly: a shortfall stops the run as an excess does, in every year.
  for (const year of [2014, 2020, 2025]) {
    for (const measure of ["active", "births", "deaths"]) {
      expect(() => validateBusinessFacts(facts.map(f => ({ ...f })).map(f => { if (f.indicatorId === `business.${measure}.region_tbilisi` && f.year === year) plus(f, "-5"); return f; }))).toThrow(/regions do not add up/);
    }
  }
  // A survey year nobody has recorded must reconcile within the tolerance, in either direction.
  const next = facts.filter(f => f.indicatorId.startsWith("business.profit.") && f.year === 2025).map(f => ({ ...f, year: 2026 }));
  // The copied year carries 2025's recorded printed shortfall (-7.4); balancing one region makes it a year that reconciles.
  const withNextYear = (change: (rows: BusinessFact[]) => void) => { const rows = next.map(f => ({ ...f })); plus(find(rows, "business.profit.region_guria", 2026), "7.4"); change(rows); return [...facts, ...rows]; };
  expect(() => validateBusinessFacts(withNextYear(() => {}))).not.toThrow();
  expect(() => validateBusinessFacts(withNextYear(rows => { plus(find(rows, "business.profit.region_guria", 2026), "-20"); }))).toThrow(/profit regions do not add up/);
  expect(() => validateBusinessFacts(withNextYear(rows => { plus(find(rows, "business.profit.region_guria", 2026), "20"); }))).toThrow(/profit regions do not add up/);
  expect(() => validateBusinessFacts(withNextYear(rows => { plus(find(rows, "business.profit.size_large", 2026), "20"); }))).toThrow(/profit sizes do not add up/);
});
