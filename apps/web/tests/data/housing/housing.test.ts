import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import * as XLSX from "xlsx";
import { afterEach, expect, test, vi } from "vitest";
import { copyRoot, csvRows, linkWebModules, rebuildPackage, reviseCell, run, updateArchiveRow } from "../../helpers/recipeFixtures";
import { BUSINESS_REGIONS } from "../../../lib/data/business/types";
import { assertHousingParity, loadHousingFacts, toClientHousingFact } from "../../../lib/data/housing/importHousing";
import { housingMirrorCreateRows, loadHousingFactsFromMirror } from "../../../lib/db/mirrorRows";
import type { Prisma } from "../../../lib/generated/prisma/client";
import { HOUSING_CSV_HEADERS, prepareHousingData } from "../../../lib/data/housing/prepareHousing";
import {
  HOUSING_DISTRICTS, HOUSING_INDICATORS, HOUSING_MEASURES, HOUSING_PUBLIC_SOURCES, HOUSING_REGIONS, HOUSING_SOURCES, HOUSING_TYPES,
  housingSourceDocumentId, type HousingFact, type HousingIndicator,
} from "../../../lib/data/housing/types";
import {
  expectedHousingKeys, housingDisplayDecimals, housingLastYears, housingTypeKeys, housingTypeKeysFromCoverage, validateHousingFacts,
} from "../../../lib/data/housing/validation";

const root = path.resolve(process.cwd(), "../..");
const research = path.join(root, "docs/Raw Data/Housing/geostat-housing-annual");
const readCsv = async (file: string) => parse(await fs.readFile(file), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
const loadFacts = async (): Promise<HousingFact[]> =>
  (await readCsv(path.join(root, "data/imports/housing-annual.csv"))).map(row => ({
    year: Number(row.year), indicatorId: row.indicator_id as HousingIndicator, value: row.value, publishedValue: row.published_value,
    unit: row.unit as HousingFact["unit"], basis: row.basis as "actual", valueStatus: row.value_status as "official",
    sourceId: row.source_id, sourceSheet: row.source_sheet, sourceCell: row.source_cell, lastReviewedAt: row.last_reviewed_at,
  }));
const find = (facts: readonly HousingFact[], indicatorId: string, year: number) => facts.find(f => f.indicatorId === indicatorId && f.year === year)!;
/** Sets an exact value and keeps its published rounding consistent, so only the rule under test fails. */
const setValue = (f: HousingFact, value: string) => {
  const decimals = housingDisplayDecimals(f.indicatorId);
  return Object.assign(f, { value, publishedValue: new Decimal(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toFixed(decimals) });
};
const plus = (f: HousingFact, amount: string) => setValue(f, new Decimal(f.value).plus(amount).toFixed());

test("the committed canonical files match a fresh preparation from the research package", async () => {
  await expect(prepareHousingData(root, "check")).resolves.toBeUndefined();
}, 120_000);

test("serves every reviewed value of the research package over its coverage", async () => {
  const facts = await loadFacts();
  const report = JSON.parse(await fs.readFile(path.join(research, "validation-report.json"), "utf8")) as { primary_observation_count: number };
  expect(facts).toHaveLength(report.primary_observation_count);
  expect(HOUSING_INDICATORS).toHaveLength(181);
  expect(HOUSING_MEASURES).toHaveLength(7);
  expect(HOUSING_TYPES).toHaveLength(17);
  expect(HOUSING_DISTRICTS).toHaveLength(10);
  expect(HOUSING_REGIONS).toEqual(BUSINESS_REGIONS);
  expect(HOUSING_SOURCES).toHaveLength(6);
  expect(new Set(facts.map(f => f.indicatorId))).toEqual(new Set(HOUSING_INDICATORS));
  expect(new Set(facts.map(f => f.sourceId))).toEqual(new Set(HOUSING_SOURCES));
  expect(facts.every(f => f.basis === "actual" && f.valueStatus === "official" && /^\d{4}-\d{2}-\d{2}$/.test(f.lastReviewedAt))).toBe(true);
  expect(find(facts, "housing.permits_count.total", 2025).publishedValue).toBe("11578");
  expect(find(facts, "housing.completed_area.total", 2025).publishedValue).toBe("3509126");
  expect(find(facts, "housing.price_index.total", 2025).publishedValue).toBe("159.4");
  expect(find(facts, "housing.price_flat.district_vake", 2025)).toMatchObject({ value: "5873.77", publishedValue: "5874" });
  expect(housingLastYears(facts)).toEqual({ permits_count: 2025, permits_area: 2025, completed_count: 2025, completed_area: 2025, price_index: 2025, price_flat: 2025, price_house: 2025 });
});

test("the research package's archived sources are all inventoried", async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(research, "source-manifest.json"), "utf8")) as { source_id: string }[];
  expect(new Set(manifest.map(s => s.source_id))).toEqual(new Set(HOUSING_PUBLIC_SOURCES));
  expect(manifest).toHaveLength(HOUSING_PUBLIC_SOURCES.length);
});

test("the expected keys are the package's coverage, without its unavailable years", async () => {
  const keys = new Set<string>();
  for (const row of await readCsv(path.join(research, "coverage.csv"))) {
    const unavailable = row.unavailable_years ? row.unavailable_years.split(";").map(Number) : [];
    for (let year = Number(row.first_year); year <= Number(row.last_year); year++) if (!unavailable.includes(year)) keys.add(`${row.indicator_id}:${year}`);
  }
  const facts = await loadFacts();
  const coverage = await readCsv(path.join(research, "coverage.csv"));
  // The by-type columns of each year are the package's to say (it pins the years of the past); the facts print the same.
  expect(housingTypeKeysFromCoverage(coverage)).toEqual(housingTypeKeys(facts));
  const expected = expectedHousingKeys(housingLastYears(facts), housingTypeKeysFromCoverage(coverage));
  expect(expected).toEqual(keys);
  expect(expected.has("housing.completed_count.region_kakheti_residential:2006")).toBe(false);
  expect(expected.has("housing.completed_count.region_kakheti:2006")).toBe(true);
  expect(expected.has("housing.permits_count.type_holiday_camps:2022")).toBe(true);
  expect(expected.has("housing.permits_count.type_holiday_camps:2024")).toBe(false);
  expect(expected.has("housing.permits_count.type_preschool:2008")).toBe(false);
});

test("display precision is one decimal for the index and none otherwise", () => {
  expect(housingDisplayDecimals("housing.price_index.flats")).toBe(1);
  expect(housingDisplayDecimals("housing.price_flat.district_vake")).toBe(0);
  expect(housingDisplayDecimals("housing.permits_area.total")).toBe(0);
});

test("the canonical file is UTF-8 with a BOM and the agreed header", async () => {
  const bytes = await fs.readFile(path.join(root, "data/imports/housing-annual.csv"));
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(bytes.toString("utf8").slice(1).split("\n")[0]).toBe(HOUSING_CSV_HEADERS.join(","));
});

test.each([
  ["an altered published value", (facts: HousingFact[]) => { facts[0].publishedValue = "0.99"; }, /published value/],
  ["a duplicate observation", (facts: HousingFact[]) => { facts.push({ ...facts[0] }); }, /Duplicate/],
  ["a missing observation", (facts: HousingFact[]) => { facts.pop(); }, /Incomplete/],
  ["a lone row for the year after a measure's last", (facts: HousingFact[]) => { facts.push({ ...find(facts, "housing.price_index.total", 2025), year: 2026 }); }, /Incomplete/],
  ["permits numbers and areas ending in different years", (facts: HousingFact[]) => { for (const f of facts.filter(f => f.indicatorId.startsWith("housing.permits_count.") && f.year === 2025)) facts.push({ ...f, year: 2026 }); }, /end in different years/],
  ["a 2005 row", (facts: HousingFact[]) => { facts.push({ ...find(facts, "housing.permits_count.total", 2006), year: 2005 }); }, /outside the approved coverage/],
  ["a 2019 price index row", (facts: HousingFact[]) => { facts.push({ ...find(facts, "housing.price_index.total", 2020), year: 2019 }); }, /outside the approved coverage/],
  ["a 2020 district price row", (facts: HousingFact[]) => { facts.push({ ...find(facts, "housing.price_flat.district_vake", 2021), year: 2020 }); }, /outside the approved coverage/],
  ["a completed holiday camps row", (facts: HousingFact[]) => { facts.push({ ...find(facts, "housing.completed_count.type_other", 2022), indicatorId: "housing.completed_count.type_holiday_camps" }); }, /identity/],
  ["a completed residential row for a gap year", (facts: HousingFact[]) => { facts.push({ ...find(facts, "housing.completed_count.region_kakheti_residential", 2007), year: 2006 }); }, /outside the approved coverage/],
  ["regions not adding up in numbers", (facts: HousingFact[]) => { plus(find(facts, "housing.permits_count.region_guria", 2020), "1"); }, /permits_count regions do not add up/],
  ["regions drifting by a square metre in an ordinary year", (facts: HousingFact[]) => { plus(find(facts, "housing.permits_area.region_guria", 2020), "2"); }, /permits_area regions do not add up/],
  ["regions drifting from the recorded 2024 difference", (facts: HousingFact[]) => { plus(find(facts, "housing.permits_area.region_guria", 2024), "1"); }, /permits_area regions do not add up/],
  ["the recorded 2024 completed difference removed", (facts: HousingFact[]) => { plus(find(facts, "housing.completed_area.region_guria", 2024), "-1"); }, /completed_area regions do not add up/],
  ["types not adding up", (facts: HousingFact[]) => { plus(find(facts, "housing.completed_count.type_trade", 2020), "1"); }, /completed_count types do not add up/],
  ["a residential count above its region", (facts: HousingFact[]) => { setValue(find(facts, "housing.permits_count.region_guria_residential", 2020), "100000"); }, /residential/],
  ["a calculated status", (facts: HousingFact[]) => { (find(facts, "housing.permits_count.total", 2020) as { valueStatus: string }).valueStatus = "calculated"; }, /source contract/],
  ["a price from another sheet", (facts: HousingFact[]) => { find(facts, "housing.price_flat.district_vake", 2025).sourceSheet = "Detached houses"; }, /source contract/],
  ["a changed first-year anchor", (facts: HousingFact[]) => { setValue(find(facts, "housing.price_index.total", 2020), "107.3"); }, /anchor/],
  ["a changed first-year permits anchor", (facts: HousingFact[]) => { plus(find(facts, "housing.permits_count.total", 2006), "1"); }, /anchor|add up/],
  ["a changed workbook anchor", (facts: HousingFact[]) => { setValue(find(facts, "housing.price_flat.district_gldani", 2022), "2698"); }, /anchor/],
] as const)("validation rejects %s", async (_, mutate, error) => {
  const facts = (await loadFacts()).map(f => ({ ...f }));
  validateHousingFacts(facts);
  mutate(facts);
  expect(() => validateHousingFacts(facts)).toThrow(error);
});

test("loading serves the same values as the canonical file, keeping the trailing space of the 2012 sheet name", async () => {
  const facts = await loadHousingFacts();
  expect(facts).toHaveLength((await readCsv(path.join(root, "data/imports/housing-annual.csv"))).length);
  expect(facts).toEqual(await loadFacts());
  expect(find(facts, "housing.completed_count.type_residential", 2012).sourceSheet).toBe("2012 ");
});

test("loading refuses a canonical file whose fingerprint differs from the report", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "housing-"));
  try {
    await fs.mkdir(path.join(dir, "apps/web"), { recursive: true });
    await fs.mkdir(path.join(dir, "data/imports"), { recursive: true });
    await fs.mkdir(path.join(dir, "data/reports"), { recursive: true });
    const csv = await fs.readFile(path.join(root, "data/imports/housing-annual.csv"), "utf8");
    const altered = csv.replace("2025,housing.permits_count.total,11578,11578", "2025,housing.permits_count.total,11579,11579");
    expect(altered).not.toBe(csv);
    await fs.writeFile(path.join(dir, "data/imports/housing-annual.csv"), altered);
    await fs.copyFile(path.join(root, "data/reports/housing-validation.json"), path.join(dir, "data/reports/housing-validation.json"));
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(path.join(dir, "apps/web"));
    try {
      await expect(loadHousingFacts()).rejects.toThrow(/fingerprint/);
    } finally {
      cwd.mockRestore();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("parity accepts equal decimals written differently and rejects a changed or missing value", async () => {
  const facts = await loadFacts();
  const at = facts.findIndex(f => f.indicatorId === "housing.completed_count.total" && f.year === 2025);
  expect(facts[at].value).toBe("3393");
  expect(() => assertHousingParity(facts, facts.map(f => ({ ...f })))).not.toThrow();
  const padded = facts.map(f => ({ ...f }));
  padded[at].value = "3393.0";
  expect(() => assertHousingParity(facts, padded)).not.toThrow();
  const changed = facts.map(f => ({ ...f }));
  changed[at].value = "3394";
  changed[at].publishedValue = "3394";
  expect(() => assertHousingParity(facts, changed)).toThrow();
  expect(() => assertHousingParity(facts, facts.slice(1))).toThrow();
});

test("client facts carry numeric values with their unit family and display precision", async () => {
  const facts = await loadFacts();
  expect(toClientHousingFact(find(facts, "housing.permits_area.total", 2025))).toMatchObject({ year: 2025, indicatorId: "housing.permits_area.total", value: 11397190, unit: "area", decimals: 0 });
  expect(toClientHousingFact(find(facts, "housing.price_index.total", 2025))).toMatchObject({ value: 159.4, unit: "index", decimals: 1 });
  expect(toClientHousingFact(find(facts, "housing.permits_count.total", 2025))).toMatchObject({ value: 11578, unit: "count", decimals: 0 });
  expect(toClientHousingFact(find(facts, "housing.price_flat.district_vake", 2025))).toMatchObject({ unit: "price", decimals: 0 });
});

test("the database mirror round-trips exact decimals, the 2012 sheet name and source relations", async () => {
  const facts = await loadFacts();
  const rows = housingMirrorCreateRows(facts, "housing-run-1").map(row => ({ ...row, value: new Decimal(row.value as string), publishedValue: new Decimal(row.publishedValue as string) }));
  const db = (list: typeof rows) => ({ housingFact: { findMany: async () => list } }) as unknown as Pick<Prisma.TransactionClient, "housingFact">;
  const mirror = await loadHousingFactsFromMirror(db(rows));
  expect(() => assertHousingParity(facts, mirror)).not.toThrow();
  expect(mirror).toEqual(facts);
  expect(rows[0].importRunId).toBe("housing-run-1");
  expect(rows.every(row => row.sourceDocumentId === `source.${row.sourceId}`)).toBe(true);
  await expect(loadHousingFactsFromMirror(db([{ ...rows[0], sourceDocumentId: "source.other" }]))).rejects.toThrow(/source relation/);
});

test("every archived source has a source-document row", async () => {
  const csv = await fs.readFile(path.join(root, "data/sources/source-documents.csv"));
  const ids = new Set((parse(csv, { columns: true, bom: true }) as Record<string, string>[]).map(r => r.source_id));
  expect(HOUSING_PUBLIC_SOURCES.filter(id => !ids.has(housingSourceDocumentId(id)))).toEqual([]);
});

// ---- The recipe on files that change: a package prepared on a temporary copy of the repository's inputs ----------------

const PACKAGE = "docs/Raw Data/Housing/geostat-housing-annual";
const temporary: string[] = [];
afterEach(async () => {
  delete process.env.DATA_REVIEWED_AT;
  await Promise.all(temporary.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

/** A temporary copy of everything the Python recipe, the independent check and the promoter read, with the canonical CSV they replace. */
async function copyHousingRoot() {
  const dir = await copyRoot(temporary, root, "housing-run-", [
    PACKAGE, "docs/Raw Data/Unemployment/geostat-labour-force-annual/prepare.py", "data/methodology/source-archives/housing.csv",
    "data/imports/housing-annual.csv", "data/reports/housing-validation.json",
  ]);
  await linkWebModules(dir);
  return dir;
}

const CSV = "data/imports/housing-annual.csv";

test("housing runs on a file with one more year, with no code edit", async () => {
  const committed = await csvRows(root, CSV);
  const dir = await copyHousingRoot();
  run("python3", ["-I", path.join(dir, PACKAGE, "one_more_year.py"), dir], dir);
  rebuildPackage(dir, PACKAGE);
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  await prepareHousingData(dir, "write");
  const next = await csvRows(dir, CSV);
  // Every series that still runs gains its new year; permits of holiday camps ended in 2023.
  const series = new Set(committed.map(row => row.indicator_id));
  const running = [...series].filter(id => !id.includes("permits_") || !id.endsWith(".type_holiday_camps"));
  expect(next).toHaveLength(committed.length + running.length);
  const before = new Map(committed.map(row => [row.key, row]));
  const added = next.filter(row => !before.has(row.key));
  expect(added.map(row => row.indicator_id).sort()).toEqual([...running].sort());
  expect(added.every(row => row.last_reviewed_at === "2027-01-20")).toBe(true);
  for (const row of next.filter(row => before.has(row.key))) {
    const old = before.get(row.key)!;
    expect([row.value, row.published_value, row.last_reviewed_at]).toEqual([old.value, old.published_value, old.last_reviewed_at]);
  }
  const asFacts = (rows: typeof next) => rows.map(row => ({ year: Number(row.year), indicatorId: row.indicator_id }) as HousingFact);
  const expectedYears = Object.fromEntries(Object.entries(housingLastYears(asFacts(committed))).map(([measure, year]) => [measure, year + 1]));
  expect(housingLastYears(asFacts(next))).toEqual(expectedYears);
  const acceptance = JSON.parse(await fs.readFile(path.join(dir, "data/reports/housing-validation.json"), "utf8"));
  expect(acceptance).toMatchObject({ status: "passed", observations: next.length, reviewedAt: "2027-01-20", years: { min: 2006, max: Math.max(...asFacts(committed).map(f => f.year)) + 1 } });
  // Geostat renames each by-type workbook with its year range: the folder keeps one copy, and its archive row followed the zip with no hand edit.
  const newest = String(Math.max(...asFacts(committed).map(f => f.year)) + 1);
  const members = (await fs.readdir(path.join(dir, PACKAGE, "official/Permissions_ENG"))).filter(name => name.startsWith("0503EN020102c"));
  expect(members).toEqual([`0503EN020102c_Permissions by type_ 2006-${newest} ENG.xls`]);
  const archive = (await readCsv(path.join(dir, "data/methodology/source-archives/housing.csv"))).find(row => row.source_id === "geostat_housing_permits_types")!;
  expect(archive).toMatchObject({ official_filename: members[0], repository_source_path: `${PACKAGE}/official/Permissions_ENG/${members[0]}` });
  await expect(prepareHousingData(dir, "check")).resolves.toBeUndefined();
}, 240_000);

test("housing re-run on unchanged files is byte-identical", async () => {
  const dir = await copyHousingRoot();
  const outputs = ["data/imports/housing-annual.csv", "data/reports/housing-validation.json"];
  const read = () => Promise.all(outputs.map(file => fs.readFile(path.join(dir, file))));
  process.env.DATA_REVIEWED_AT = "2027-02-01";
  await prepareHousingData(dir, "write");
  const first = await read();
  process.env.DATA_REVIEWED_AT = "2027-03-15";
  await prepareHousingData(dir, "write");
  expect(await read()).toEqual(first);
  for (const [index, file] of outputs.entries()) expect(first[index]).toEqual(await fs.readFile(path.join(root, file)));
  await expect(prepareHousingData(dir, "check")).resolves.toBeUndefined();
}, 60_000);

const asHousingFacts = (rows: Record<string, string>[]) => rows.map(row => ({ year: Number(row.year), indicatorId: row.indicator_id }) as HousingFact);

test("housing serves nothing for a part year, on files that print one", async () => {
  const committed = await csvRows(root, CSV);
  const last = housingLastYears(asHousingFacts(committed));
  // The part years are built into the files, not read from the current edition's shape: the regional workbooks get a
  // "<year> January-March" pair after the new year, the by-type workbooks a sheet of that name, the price year a third quarter at most.
  const dir = await copyHousingRoot();
  run("python3", ["-I", path.join(dir, PACKAGE, "one_more_year.py"), dir, "--price-year-to-q3"], dir);
  rebuildPackage(dir, PACKAGE);
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  await prepareHousingData(dir, "write");
  const next = await csvRows(dir, CSV);
  const nextLast = housingLastYears(asHousingFacts(next));
  expect(nextLast).toEqual({
    permits_count: last.permits_count + 1, permits_area: last.permits_area + 1, completed_count: last.completed_count + 1, completed_area: last.completed_area + 1,
    price_index: last.price_index, price_flat: last.price_flat, price_house: last.price_house,
  });
  const official = path.join(dir, PACKAGE, "official");
  const text = (cell: XLSX.CellObject | undefined) => String(cell?.v ?? "").replace(/\s+/g, " ").trim();
  for (const file of ["0503EN020101_Permissions.xls", "0503EN020103_Completed-objects.xls"]) {
    const book = XLSX.read(await fs.readFile(path.join(official, file)), { type: "buffer" });
    const sheet = book.Sheets[book.SheetNames[0]]!;
    const headings = Object.entries(sheet).filter(([address, cell]) => /^[A-Z]+2$/.test(address) && (cell as XLSX.CellObject).t === "s").map(([, cell]) => text(cell as XLSX.CellObject));
    expect(headings).toContain(`${nextLast.permits_count + 1} January-March`);
  }
  for (const [file, sheetName, yearRow, measure] of [["RPPI-compared-to-2020-average.xlsx", "RPPI", 3, "price_index"], ["Residential-property-prices-in-Tbilisi-by-district.xlsx", "Flats", 4, "price_flat"]] as const) {
    const sheet = XLSX.read(await fs.readFile(path.join(official, file)), { type: "buffer" }).Sheets[sheetName]!;
    const heading = Object.entries(sheet).find(([address, cell]) => new RegExp(`^[A-Z]+${yearRow}$`).test(address) && (cell as XLSX.CellObject).v === nextLast[measure] + 1)!;
    const { c, r } = XLSX.utils.decode_cell(heading[0]);
    expect([0, 1, 2, 3].map(offset => text(sheet[XLSX.utils.encode_cell({ c: c + offset, r: r + 1 })]))).toEqual(["I", "II", "III", ""]);  // three quarters printed, not four
  }
  const before = new Set(committed.map(row => row.key));
  expect(next.filter(row => !before.has(row.key) && !/^housing\.(permits|completed)_/.test(row.indicator_id))).toEqual([]);  // no price row for the part year
  expect(next.filter(row => Number(row.year) > nextLast[row.indicator_id.split(".")[1] as keyof typeof nextLast])).toEqual([]);
}, 240_000);

test("housing moves a row's review date when Geostat revises a past value, and no other row's", async () => {
  const dir = await copyHousingRoot();
  const committed = await csvRows(root, CSV);
  const target = committed.find(row => row.indicator_id === "housing.price_flat.district_didube" && row.year === "2024")!;
  const relative = `${PACKAGE}/official/Residential-property-prices-in-Tbilisi-by-district.xlsx`;
  const revised = new Decimal(target.value).plus("0.1").toFixed();
  const bytes = reviseCell(await fs.readFile(path.join(dir, relative)), target.source_sheet, target.source_cell, revised);
  await fs.writeFile(path.join(dir, relative), bytes);
  await updateArchiveRow(path.join(dir, "data/methodology/source-archives/housing.csv"), relative, bytes);
  rebuildPackage(dir, PACKAGE);
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  await prepareHousingData(dir, "write");
  const next = await csvRows(dir, CSV);
  const before = new Map(committed.map(row => [row.key, row]));
  const moved = next.filter(row => row.last_reviewed_at !== before.get(row.key)!.last_reviewed_at);
  expect(moved.map(row => row.key)).toEqual([target.key]);
  expect(moved[0]).toMatchObject({ value: revised, last_reviewed_at: "2027-01-20" });
  expect(next.filter(row => row.value !== before.get(row.key)!.value).map(row => row.key)).toEqual([target.key]);
}, 240_000);

test("housing stops when the new files no longer carry a published row", async () => {
  const dir = await copyHousingRoot();
  const file = path.join(dir, "data/imports/housing-annual.csv");
  const csv = await fs.readFile(file, "utf8");
  const [header, first] = csv.split("\n");
  await fs.writeFile(file, `${csv.trimEnd()}\n${first.replace(/^\ufeff?\d{4}/, "1990")}\n`);
  expect(header).toContain("indicator_id");
  await expect(prepareHousingData(dir, "write")).rejects.toThrow(/no longer carry 1 published observation[\s\S]*no official row is removed/);
}, 60_000);

test("a new year's parts must reconcile in both directions, and its type columns are accepted as printed", async () => {
  const facts = (await loadFacts()).map(f => ({ ...f }));
  // A year nobody has recorded must reconcile within the tolerance, whether the regions fall short of Georgia or exceed it.
  const next = (measure: string) => facts.filter(f => f.indicatorId.startsWith(`housing.${measure}.`) && f.year === 2025).map(f => ({ ...f, year: 2026, sourceSheet: /type_|_residential/.test(f.indicatorId) ? "2026" : f.sourceSheet }));
  const withNextYear = (change: (rows: HousingFact[]) => void) => {
    const rows = ["permits_count", "permits_area", "completed_count", "completed_area"].flatMap(next);
    change(rows);
    return [...facts, ...rows, ...facts.filter(f => f.year === 2025 && /price_/.test(f.indicatorId)).map(f => ({ ...f, year: 2026 }))];
  };
  expect(() => validateHousingFacts(withNextYear(() => {}))).not.toThrow();
  expect(() => validateHousingFacts(withNextYear(rows => { plus(find(rows, "housing.permits_count.region_guria", 2026), "-1"); }))).toThrow(/permits_count regions do not add up/);
  expect(() => validateHousingFacts(withNextYear(rows => { plus(find(rows, "housing.permits_count.region_guria", 2026), "1"); }))).toThrow(/permits_count regions do not add up/);
  // Up to a square metre of area passes in a year nobody recorded; more is a failure that names the difference.
  expect(() => validateHousingFacts(withNextYear(rows => { plus(find(rows, "housing.completed_area.region_guria", 2026), "1"); }))).not.toThrow();
  expect(() => validateHousingFacts(withNextYear(rows => { plus(find(rows, "housing.completed_area.region_guria", 2026), "-1"); }))).not.toThrow();
  expect(() => validateHousingFacts(withNextYear(rows => { plus(find(rows, "housing.completed_area.region_guria", 2026), "2"); }))).toThrow(/completed_area regions do not add up to the total in 2026: parts minus total is 2, at most 1 is allowed/);
  expect(() => validateHousingFacts(withNextYear(rows => { plus(find(rows, "housing.completed_area.region_guria", 2026), "-2"); }))).toThrow(/completed_area regions do not add up to the total in 2026: parts minus total is -2/);
  expect(() => validateHousingFacts(withNextYear(rows => { plus(find(rows, "housing.permits_count.type_trade", 2026), "1"); }))).toThrow(/permits_count types do not add up/);
  // Geostat leaves a type column out in a year with no buildings of that type: that passes when the types still add up, and fails when
  // the missing column would have had values.
  const withoutHotels = (moveToOther: boolean) => withNextYear(rows => {
    const [hotels] = rows.splice(rows.findIndex(f => f.indicatorId === "housing.permits_count.type_hotels"), 1);
    if (moveToOther) plus(find(rows, "housing.permits_count.type_other", 2026), hotels.value);
  });
  expect(() => validateHousingFacts(withoutHotels(true))).not.toThrow();
  expect(() => validateHousingFacts(withoutHotels(false))).toThrow(/permits_count types do not add up/);
  // A column gained with values breaks the add-up too; with the package's coverage as the reference an unlisted series stops the run first.
  const withHolidayCamps = () => withNextYear(rows => { rows.push({ ...find(facts, "housing.permits_count.type_other", 2025), year: 2026, sourceSheet: "2026", indicatorId: "housing.permits_count.type_holiday_camps" }); });
  expect(() => validateHousingFacts(withHolidayCamps())).toThrow(/permits_count types do not add up/);
  const packageKeys = housingTypeKeys(withNextYear(() => {}));
  expect(() => validateHousingFacts(withHolidayCamps(), packageKeys)).toThrow(/outside the approved coverage/);
  expect(() => validateHousingFacts(withNextYear(() => {}), packageKeys)).not.toThrow();
  expect(() => validateHousingFacts(withNextYear(() => {}), new Set([...packageKeys].filter(key => key !== "housing.permits_count.type_hotels:2026")))).toThrow(/outside the approved coverage/);
});
