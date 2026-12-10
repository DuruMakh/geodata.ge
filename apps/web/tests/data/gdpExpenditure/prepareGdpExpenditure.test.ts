import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Decimal from "decimal.js";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, expect, test } from "vitest";
import { prepareGdpExpenditure, writeGdpExpenditureArtifacts } from "../../../lib/data/gdpExpenditure/prepareGdpExpenditure";
import { readCsvRecords } from "../../../lib/data/csv";
import { annualColumns, appendYear, cellText, editWorkbookBytes, setCell, sheetXmlOf, type SheetEdit } from "../../helpers/workbookXml";
import * as XLSX from "xlsx";

const root = path.resolve(process.cwd(), "../..");
const manifestPath = "docs/Raw Data/Economy/gdp-expenditure/source-manifest.json";
const temporary: string[] = [];
const originalReviewDate = process.env.DATA_REVIEWED_AT;
afterEach(async () => {
  if (originalReviewDate === undefined) delete process.env.DATA_REVIEWED_AT; else process.env.DATA_REVIEWED_AT = originalReviewDate;
  await Promise.all(temporary.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

const find = (facts: { seriesId: string; year: number; measure: string; value: string }[], seriesId: string, measure: string, year: number) =>
  facts.find(f => f.seriesId === seriesId && f.measure === measure && f.year === year)?.value;

test("the committed CSV and report are what the archived originals produce", async () => {
  await expect(writeGdpExpenditureArtifacts(false, root)).resolves.toMatchObject({ status: "PASS" });
});

test("serves 256 amounts, 256 shares and 210 growth rates from the published cells", async () => {
  const { facts, validation } = await prepareGdpExpenditure(root);
  expect(validation.counts).toEqual({ nominal: 256, share_of_gdp: 256, real_growth: 210 });
  expect(facts).toHaveLength(722);
  // Cell text read from the archived XML, not SheetJS doubles.
  expect(find(facts, "gdp_use.households", "nominal", 2025)).toBe("74525899274.462266");
  expect(Number(find(facts, "gdp_use.households", "share_of_gdp", 2025))).toBeCloseTo(68.74, 2);
  expect(Number(find(facts, "gdp_use.households_npish", "real_growth", 2025))).toBeCloseTo(8.823, 3);
  expect(Number(find(facts, "gdp_use.inventories", "nominal", 2017))).toBeLessThan(0);
  expect(Number(find(facts, "gdp_use.imports", "nominal", 2025))).toBeGreaterThan(0);
  expect(find(facts, "gdp_use.households", "real_growth", 2025)).toBeUndefined();
  expect(find(facts, "gdp_use.households_npish", "nominal", 2025)).toBeUndefined();
  expect(find(facts, "gdp_use.inventories", "real_growth", 2025)).toBeUndefined();
  // Geostat's November 2026 revision made 2025 final: no year carries an asterisk now.
  expect(facts.filter(f => f.status === "preliminary")).toHaveLength(0);
  expect(facts.some(f => f.year === 2026)).toBe(false);
});

test("GDP agrees with the Sectors page in every year", async () => {
  const { facts } = await prepareGdpExpenditure(root);
  const sectors = await readCsvRecords("../../data/imports/economic-sectors-annual.csv");
  for (let year = 2010; year <= 2025; year++) {
    const sector = sectors.find(r => r.series_id === "economy.gdp_total" && r.measure === "nominal" && r.year === String(year))!;
    expect(Math.abs(Number(find(facts, "economy.gdp_total", "nominal", year)) - Number(sector.value))).toBeLessThan(0.01);
  }
});

// A copy of the package whose one original is altered, optionally with the manifest's hash updated.
async function tampered(file: string, edit: (bytes: Buffer) => Buffer, rehash: boolean) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gdp-expenditure-"));
  temporary.push(dir);
  for (const relative of ["data/taxonomy/gdp-expenditure.json", "data/imports/economic-sectors-annual.csv", "data/methodology/source-archives/gdp-expenditure.csv", manifestPath]) {
    await fs.mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
    await fs.copyFile(path.join(root, relative), path.join(dir, relative));
  }
  const manifest = JSON.parse(await fs.readFile(path.join(root, manifestPath), "utf8"));
  for (const source of manifest.files) {
    let bytes: Buffer = await fs.readFile(path.join(root, source.file));
    if (path.basename(source.file) === file) {
      bytes = edit(bytes);
      if (rehash) Object.assign(source, { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length });
    }
    await fs.mkdir(path.dirname(path.join(dir, source.file)), { recursive: true });
    await fs.writeFile(path.join(dir, source.file), bytes);
  }
  await fs.writeFile(path.join(dir, manifestPath), JSON.stringify(manifest));
  return dir;
}

function editSheetXml(bytes: Buffer, edit: (xml: string) => string): Buffer {
  const entries = unzipSync(bytes);
  const name = Object.keys(entries).find(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))!;
  const xml = strFromU8(entries[name]);
  const next = edit(xml);
  expect(next).not.toBe(xml);
  entries[name] = strToU8(next);
  return Buffer.from(zipSync(entries));
}

test("a changed byte fails the checksum before any workbook is read", async () => {
  const dir = await tampered("08_GDP-by-use-categories.xlsx", bytes => Buffer.concat([bytes, Buffer.from([0])]), false);
  await expect(prepareGdpExpenditure(dir)).rejects.toThrow(/source hash mismatch/);
});

test("a household amount 1 GEL off breaks the consumption identity", async () => {
  // G10 is households 2010: 3478.764418181928 + 4028.83… for the quarters; the annual cell is 17004.858932345618.
  const dir = await tampered("08_GDP-by-use-categories.xlsx",
    bytes => editSheetXml(bytes, xml => xml.replace(/(<c r="G10"[^>]*><v>)17004\.85893234561\d*/, "$117004.859932345618")), true);
  await expect(prepareGdpExpenditure(dir)).rejects.toThrow(/identity failed: consumption 2010/);
});

test("a relabelled row is refused", async () => {
  const dir = await tampered("09_Real-GDP-growth-by-categories-of-use.xlsx", bytes => bytes, true);
  const manifest = JSON.parse(await fs.readFile(path.join(dir, manifestPath), "utf8"));
  manifest.files[1].rows["gdp_use.households_npish"][2] = "Households";
  await fs.writeFile(path.join(dir, manifestPath), JSON.stringify(manifest));
  await expect(prepareGdpExpenditure(dir)).rejects.toThrow(/code\/label mismatch: growth gdp_use.households_npish/);
});

// ---- the archived package copied into a temporary root: the recipe on files that change ------------------------------

const ROLES = { nominal: "08_GDP-by-use-categories.xlsx", growth: "09_Real-GDP-growth-by-categories-of-use.xlsx", growth_validation: "10_GDP-by-categories-of-use-at-constant-prices.xlsx" } as const;
const OUTPUTS = ["data/imports/gdp-expenditure-annual.csv", "data/reports/gdp-expenditure-validation.json"];

async function copyRoot() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gdp-expenditure-real-"));
  temporary.push(dir);
  const manifest = JSON.parse(await fs.readFile(path.join(root, manifestPath), "utf8"));
  for (const relative of ["data/taxonomy/gdp-expenditure.json", "data/imports/economic-sectors-annual.csv", "data/imports/gdp-expenditure-annual.csv", "data/methodology/source-archives/gdp-expenditure.csv", manifestPath, ...manifest.files.map((f: { file: string }) => f.file)]) {
    await fs.mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
    await fs.copyFile(path.join(root, relative), path.join(dir, relative));
  }
  await fs.mkdir(path.join(dir, "data/reports"), { recursive: true });
  return dir;
}

/** Edits the worksheet XML of one archived workbook in the copy and records its new size and hash in the copy's manifest. */
async function editWorkbook(dir: string, role: keyof typeof ROLES, edit: SheetEdit) {
  const manifestFile = path.join(dir, manifestPath);
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  const entry = manifest.files.find((f: { role: string }) => f.role === role);
  const bytes = editWorkbookBytes(await fs.readFile(path.join(dir, entry.file)), edit);
  await fs.writeFile(path.join(dir, entry.file), bytes);
  Object.assign(entry, { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length });
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
}

async function editAll(dir: string, edit: (role: keyof typeof ROLES) => SheetEdit) {
  for (const role of Object.keys(ROLES) as (keyof typeof ROLES)[]) await editWorkbook(dir, role, edit(role));
}
const addYear = (preliminary = false) => (role: keyof typeof ROLES) => appendYear({ growthIndex: role === "growth", preliminary });

/** Gives the Sectors page copy a GDP for the year the nominal workbook has just gained, as the Sectors recipe would. */
async function addSectorsGdp(dir: string) {
  const bytes = await fs.readFile(path.join(dir, "docs/Raw Data/Economy/gdp-expenditure/sources", ROLES.nominal));
  const sheet = XLSX.read(bytes, { type: "buffer" }).Sheets["GDP by categories of USE"];
  const last = annualColumns(sheet).at(-1)!;
  const gdp = new Decimal(cellText(sheetXmlOf(bytes), `${XLSX.utils.encode_col(last.column)}7`)).mul(1000000).toFixed();
  const file = path.join(dir, "data/imports/economic-sectors-annual.csv");
  await fs.appendFile(file, `economy.gdp_total,${last.year},nominal,${gdp},gel,market_prices,current_prices,published,published,source.geostat_national_gdp_sna_2008,x,2027-01-20\n`);
}

test("GDP by expenditure runs on a file with one more year, with no code edit", async () => {
  const before = await prepareGdpExpenditure(root);
  const lastYear = Math.max(...before.facts.map(f => f.year));
  const dir = await copyRoot();
  await editAll(dir, addYear());
  await addSectorsGdp(dir);

  process.env.DATA_REVIEWED_AT = "2027-01-20";
  const after = await prepareGdpExpenditure(dir);

  // 16 series with amounts and shares, 14 with a growth rate: 16 + 16 + 14 new observations.
  expect(after.facts).toHaveLength(before.facts.length + 46);
  expect(after.facts.filter(f => f.year === lastYear + 1)).toHaveLength(46);
  const key = (f: { seriesId: string; year: number; measure: string }) => `${f.seriesId}|${f.year}|${f.measure}`;
  const earlier = after.facts.filter(f => f.year <= lastYear);
  expect(earlier.map(f => [key(f), f.value, f.status, f.lastReviewedAt])).toEqual(before.facts.map(f => [key(f), f.value, f.status, f.lastReviewedAt]));
  expect(after.facts.filter(f => f.year === lastYear + 1).every(f => f.status === "published" && f.lastReviewedAt === "2027-01-20")).toBe(true);
  expect(after.validation.reviewedAt).toBe("2027-01-20");
  expect(after.validation.counts).toEqual({ nominal: 272, share_of_gdp: 272, real_growth: 224 });
  expect(after.validation.preliminaryYears).toEqual([]);
});

test("GDP by expenditure re-run on unchanged files is byte-identical", async () => {
  const dir = await copyRoot();
  const read = () => Promise.all(OUTPUTS.map(file => fs.readFile(path.join(dir, file), "utf8")));
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  await writeGdpExpenditureArtifacts(true, dir);
  const first = await read();
  process.env.DATA_REVIEWED_AT = "2027-03-05";
  await writeGdpExpenditureArtifacts(true, dir);
  expect(await read()).toEqual(first);
  // ... and equal to what is committed, so the recipe has been run on the archived files.
  expect(first).toEqual(await Promise.all(OUTPUTS.map(file => fs.readFile(path.join(root, file), "utf8"))));
});

test("serves a newest year marked with an asterisk as preliminary and a year that lost it as published", async () => {
  const dir = await copyRoot();
  await editAll(dir, addYear(true));
  await addSectorsGdp(dir);
  const lastYear = Math.max(...(await prepareGdpExpenditure(root)).facts.map(f => f.year));

  const result = await prepareGdpExpenditure(dir);
  const status = (year: number) => [...new Set(result.facts.filter(f => f.year === year).map(f => f.status))];
  expect(status(lastYear + 1)).toEqual(["preliminary"]);
  expect(status(lastYear)).toEqual(["published"]);
  expect(result.validation.preliminaryYears).toEqual([lastYear + 1]);
  expect(result.facts.find(f => f.year === lastYear + 1)!.sourceLocator).toContain(`${lastYear + 1}*`);

  // Geostat later drops the asterisk from all three files: the same year is published.
  await editAll(dir, () => (xml, annual) => {
    const letter = XLSX.utils.encode_col(annual.at(-1)!.column);
    return setCell(xml, `${letter}2`, `<c r="${letter}2"><v>${annual.at(-1)!.year}</v></c>`);
  });
  const cleared = await prepareGdpExpenditure(dir);
  expect([...new Set(cleared.facts.filter(f => f.year === lastYear + 1).map(f => f.status))]).toEqual(["published"]);
});

test("moves the review date of a revised year only and leaves quarter columns out of the yearly series", async () => {
  const dir = await copyRoot();
  const before = await prepareGdpExpenditure(dir);
  const lastYear = Math.max(...before.facts.map(f => f.year));
  // Geostat revises one past year: 1 GEL moves from collective to individual government consumption, so every identity holds.
  await editWorkbook(dir, "nominal", (xml, annual) => {
    const letter = XLSX.utils.encode_col(annual.find(entry => entry.year === lastYear - 1)!.column);
    const move = (row: number, by: number) => setCell(xml, `${letter}${row}`, `<c r="${letter}${row}"><v>${new Decimal(cellText(xml, `${letter}${row}`)).plus(by).toFixed()}</v></c>`);
    xml = move(13, 0.000001);
    return move(14, -0.000001);
  });
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  const after = await prepareGdpExpenditure(dir);
  const moved = after.facts.filter((f, i) => f.lastReviewedAt !== before.facts[i].lastReviewedAt);
  expect(moved.length).toBeGreaterThan(0);
  expect(new Set(moved.map(f => `${f.seriesId}|${f.year}`))).toEqual(new Set([`gdp_use.government_individual|${lastYear - 1}`, `gdp_use.government_collective|${lastYear - 1}`]));
  expect(moved.every(f => f.lastReviewedAt === "2027-01-20" && f.measure !== "real_growth")).toBe(true);

  // The files also carry quarter columns of the year after the last annual figure; none becomes a row.
  const book = XLSX.read(await fs.readFile(path.join(dir, "docs/Raw Data/Economy/gdp-expenditure/sources", ROLES.nominal)), { type: "buffer" });
  const quarterYears = Object.entries(book.Sheets[book.SheetNames[0]]).filter(([key]) => /^[A-Z]+2$/.test(key))
    .map(([, cell]) => /^[IV]+\s+(\d\d)\*?$/.exec(String(cell.v).trim())?.[1])
    .filter((value): value is string => value !== undefined).map(value => 2000 + Number(value));
  expect(Math.max(...quarterYears)).toBeGreaterThan(lastYear);
  expect(Math.max(...after.facts.map(f => f.year))).toBe(lastYear);
});

test("stops and names the series when the new files no longer carry an observation the CSV has", async () => {
  const dir = await copyRoot();
  // Geostat drops the newest annual column from all three files.
  await editAll(dir, () => (xml, annual) => {
    const letter = XLSX.utils.encode_col(annual.at(-1)!.column);
    return setCell(xml, `${letter}2`, `<c r="${letter}2" t="inlineStr"><is><t>I 99</t></is></c>`);
  });
  await expect(prepareGdpExpenditure(dir)).rejects.toThrow(/no official row is removed/);
});

test("rejects sources that carry different Geostat release dates", async () => {
  const dir = await copyRoot();
  // B24 of the growth file holds "Last update: 13.11.2026".
  await editWorkbook(dir, "growth", xml => setCell(xml, "B24", `<c r="B24" t="inlineStr"><is><t>Last update: 12.11.2026</t></is></c>`));
  await expect(prepareGdpExpenditure(dir)).rejects.toThrow(/release date/);
});
