import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Decimal from "decimal.js";
import { parse } from "csv-parse/sync";
import * as XLSX from "xlsx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, expect, test } from "vitest";
import { prepareEconomicSectors, writeEconomicSectorsArtifacts } from "../../../lib/data/economicSectors/prepareEconomicSectors";

const root = path.resolve(process.cwd(), "../..");
const manifestPath = "docs/Raw Data/Economy/economic-sectors/source-manifest.json";
const temporary: string[] = [];

test("retains original XML decimal digits before GEL conversion and growth subtraction", async () => {
  const result = await prepareEconomicSectors(root);
  // Literal values independently inspected in the archived XML, not SheetJS numbers.
  expect(result.facts.find(f => f.seriesId === "sector.a" && f.year === 2010 && f.measure === "nominal")?.value).toBe("1963727396.7742849");
  expect(result.facts.find(f => f.seriesId === "sector.e" && f.year === 2011 && f.measure === "real_growth")?.value).toBe("-17.584777525302826");
  expect(result.validation.growthChecks.find(f => f.seriesId === "sector.b" && f.year === 2011)?.previousVolume).toBe("412.65746793035271");
  expect(result.facts.find(f => f.seriesId === "economy.gdp_total" && f.year === 2010 && f.measure === "nominal")?.value).toBe("22148652202.055619");
});
const originalReviewDate = process.env.DATA_REVIEWED_AT;
afterEach(async () => {
  if (originalReviewDate === undefined) delete process.env.DATA_REVIEWED_AT; else process.env.DATA_REVIEWED_AT = originalReviewDate;
  await Promise.all(temporary.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

// Compact generated sheets retain reviewed row/column coordinates, but use simple
// values: twenty sectors of 1m, basic total 20m, taxes 2m, subsidies 1m, GDP 21m.
// The years and the asterisks are the files' own: `lastYear` and `preliminary` decide what the generated headers say.
async function fixture(
  mutate?: (sheet: XLSX.WorkSheet, role: string) => void,
  rehash = true,
  { lastYear = 2025, preliminary = [lastYear] }: { lastYear?: number; preliminary?: number[] } = {},
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "economic-sectors-"));
  temporary.push(dir);
  const manifest = JSON.parse(await fs.readFile(path.join(root, manifestPath), "utf8"));
  const registry = JSON.parse(await fs.readFile(path.join(root, "data/taxonomy/economic-sectors.json"), "utf8"));
  const save = async (file: string, content: string | Buffer) => {
    await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fs.writeFile(path.join(dir, file), content);
  };
  await save("data/taxonomy/economic-sectors.json", JSON.stringify(registry));
  for (const entry of manifest.files) {
    const sheet = XLSX.utils.aoa_to_sheet([]);
    const put = (address: string, value: string | number) => { sheet[address] = { t: typeof value === "number" ? "n" : "s", v: value }; };
    const entryYears = Array.from({ length: lastYear - (entry.role === "growth" ? 2011 : 2010) + 1 }, (_, i) => i + (entry.role === "growth" ? 2011 : 2010));
    sheet["!ref"] = "A1:DZ36";
    put("A2", "NACE \nRev. 2 ");
    for (let i = 0; i < 20; i++) { put(`A${i + 3}`, registry[i].classificationCode); put(`B${i + 3}`, registry[i].officialName); }
    ["(=) GDP at basic prices", "(+) Taxes on products", "(-) Subsidies on products", "(=) GDP at market prices"].forEach((label, i) => put(`B${i + 23}`, label));
    put("B32", "* Revised data will be published on November 16, 2026.");
    put("B36", "Last update: 13.11.2026");
    entryYears.forEach((year: number, i: number) => {
      const c = 6 + i * 5;
      put(XLSX.utils.encode_cell({ r: 1, c }), preliminary.includes(year) ? `${year}*` : year);
      for (let r = 2; r <= 25; r++) put(XLSX.utils.encode_cell({ r, c }), entry.role === "growth" ? 100 : r < 22 ? 1 : [20, 2, 1, 21][r - 22]);
    });
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, entry.sheet);
    const original = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
    mutate?.(sheet, entry.role);
    const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
    entry.sha256 = createHash("sha256").update(rehash ? bytes : original).digest("hex");
    entry.bytes = (rehash ? bytes : original).length;
    await save(entry.file, bytes);
  }
  await save(manifestPath, JSON.stringify(manifest));
  await save("data/methodology/source-archives/economic-sectors.csv", "repository_source_path,retrieved_at\n" + manifest.files.map((entry: { file: string }) => `${entry.file},2026-12-10\n`).join(""));
  const nominalYears = Array.from({ length: lastYear - 2009 }, (_, i) => 2010 + i);
  await save("data/imports/gdp-overview-annual.csv", "series_id,year,value\n" + nominalYears.map((year: number) => `nominal_gel,${year},21000000\n`).join(""));
  return dir;
}

test("extracts every archived annual observation and reconciles all sixteen years", async () => {
  const result = await prepareEconomicSectors(root);
  expect(result.validation.counts).toEqual({ nominal: 336, share_of_gdp: 336, real_growth: 315 });
  expect(result.facts.filter(f => f.measure === "nominal" && f.seriesId !== "economy.gdp_total")).toHaveLength(320);
  expect(result.reconciliation).toHaveLength(16);
  for (const row of result.reconciliation) {
    expect(new Decimal(row.gvaDifferenceGel).abs().lte("0.01")).toBe(true);
    expect(new Decimal(row.gdpDifferenceGel).abs().lte("0.01")).toBe(true);
    expect(row.overviewGdpParity).toBe(true);
  }
  expect(result.validation.growthChecks).toHaveLength(315);
  expect(result.facts.find(f => f.seriesId === "sector.a" && f.year === 2010 && f.measure === "nominal")?.value).toBe("1963727396.7742849");
  expect(result.facts.find(f => f.seriesId === "sector.t" && f.year === 2025 && f.measure === "nominal")).toMatchObject({ value: "85693260.208949113", status: "published" });
  expect(result.facts.find(f => f.seriesId === "economy.gdp_total" && f.year === 2025 && f.measure === "real_growth")).toMatchObject({ value: "8.43936448426629", calculation: "index_to_growth" });
  // Geostat's November 2026 revision made 2025 final: no year carries an asterisk any more.
  expect(result.facts.filter(f => f.status === "preliminary")).toHaveLength(0);
});

test("allows exactly the 21 unsupported 2010 growth cells without inventing rates", async () => {
  const result = await prepareEconomicSectors(await fixture());
  expect(result.facts).toHaveLength(987);
  expect(result.validation.missingCells).toHaveLength(21);
  expect(result.validation.missingCells.every(cell => cell.year === 2010 && cell.measure === "real_growth")).toBe(true);
  expect(result.facts.filter(f => f.measure === "real_growth").every(f => f.value === "0")).toBe(true);
});

test("derives future validation counts and wording from the years the files carry", async () => {
  const result = await prepareEconomicSectors(await fixture(undefined, true, { lastYear: 2026 }));
  expect(result.validation.fullGridObservations).toBe(21 * 17 * 3);
  expect(result.validation.missingGrowthReason).toContain("2011-2026");
});

test("accepts any contiguous preliminary-year suffix ending at the latest year", async () => {
  const dir = await fixture(undefined, true, { preliminary: [2022, 2023, 2024, 2025] });

  await expect(prepareEconomicSectors(dir)).resolves.toMatchObject({ validation: { status: "PASS" } });
});

test("rejects preliminary years that are not the newest years", async () => {
  await expect(prepareEconomicSectors(await fixture(undefined, true, { preliminary: [2022, 2025] }))).rejects.toThrow(/newest annual years/);
});

test("rejects sources that carry different Geostat release dates", async () => {
  const dir = await fixture((sheet, role) => { if (role === "growth") sheet.B36 = { t: "s", v: "Last update: 19.06.2026" }; });
  await expect(prepareEconomicSectors(dir)).rejects.toThrow(/release date/);
});

test("rejects a file without a Last update note", async () => {
  const dir = await fixture((sheet, role) => { if (role === "nominal") sheet.B36 = { t: "s", v: "Updated sometime" }; });
  await expect(prepareEconomicSectors(dir)).rejects.toThrow(/release mismatch/);
});

test.each([
  ["duplicate annual headers", "nominal", "H2", 2010, /Duplicate annual/],
  ["quarterly-only header", "nominal", "G2", "2010 Q4", /Annual coverage/],
  ["shifted activity", "nominal", "A3", "B", /code\/label/],
  ["missing activity label", "growth", "B3", "", /code\/label/],
  ["wrong basic total", "nominal", "G23", 22, /GVA reconciliation/],
  ["wrong tax total", "nominal", "G24", 3, /GDP reconciliation/],
  ["missing nominal cell", "nominal", "G3", "", /numeric cell/],
  ["wrong index conversion evidence", "growth", "G3", 101, /Growth check/],
  ["wrong preliminary marker", "growth", "BY2", 2025, /preliminary/],
  ["missing previous volume", "growth_validation", "G3", "", /numeric cell/],
] as const)("rejects %s", async (_name, role, address, value, error) => {
  const dir = await fixture((sheet, current) => { if (current === role) sheet[address] = { t: typeof value === "number" ? "n" : "s", v: value }; });
  await expect(prepareEconomicSectors(dir)).rejects.toThrow(error);
});

test("rejects changed source bytes before workbook extraction", async () => {
  const dir = await fixture((sheet, role) => { if (role === "nominal") sheet.G3.v = 2; }, false);
  await expect(prepareEconomicSectors(dir)).rejects.toThrow(/hash mismatch/);
});

test("requires exact overview GDP parity", async () => {
  const dir = await fixture();
  await fs.appendFile(path.join(dir, "data/imports/gdp-overview-annual.csv"), "nominal_gel,2010,21000000.001\n");
  await expect(prepareEconomicSectors(dir)).rejects.toThrow(/overview GDP parity/);
});

test.each(["sourceId", "conversion"])("rejects an unreviewed growth %s", async field => {
  const dir = await fixture();
  const file = path.join(dir, manifestPath);
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  manifest.files.find((s: { role: string }) => s.role === "growth")[field] = "unreviewed";
  await fs.writeFile(file, JSON.stringify(manifest));
  await expect(prepareEconomicSectors(dir)).rejects.toThrow(/Unreviewed source mapping/);
});

test("writes BOM CSV with flat fields and checks exact bytes without rewriting stale files", async () => {
  const dir = await fixture();
  await writeEconomicSectorsArtifacts(true, dir);
  await writeEconomicSectorsArtifacts(false, dir);
  const file = path.join(dir, "data/imports/economic-sectors-annual.csv");
  const bytes = await fs.readFile(file);
  expect([...bytes.subarray(0, 3)]).toEqual([239, 187, 191]);
  const rows = parse(bytes, { columns: true, bom: true }) as Record<string, string>[];
  expect(rows).toHaveLength(987);
  expect(Object.keys(rows[0])).toEqual(["series_id", "year", "measure", "value", "unit", "valuation", "price_basis", "calculation", "status", "source_id", "source_locator", "last_reviewed_at"]);
  expect(rows.find(r => r.year === "2025")?.source_locator).toContain("2025*");
  await fs.appendFile(file, "\n");
  const stale = await fs.readFile(file);
  await expect(writeEconomicSectorsArtifacts(false, dir)).rejects.toThrow(/stale/);
  expect(await fs.readFile(file)).toEqual(stale);
});

// ---- a real archive copied into a temporary root: the recipe on a file with one more year ----------------------

const REAL_FILES = [
  "docs/Raw Data/Economy/economic-sectors",
  "docs/Raw Data/Economy/gdp-overview/sources/geostat_nominal_current.xlsx",
  "data/taxonomy/economic-sectors.json",
  "data/imports/gdp-overview-annual.csv",
  "data/imports/economic-sectors-annual.csv",
  "data/methodology/source-archives/economic-sectors.csv",
];
const OUTPUTS = ["data/imports/economic-sectors-annual.csv", "data/staging/economic-sectors-reconciliation.csv", "data/reports/economic-sectors-validation.json"];

async function copyRoot() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "economic-sectors-real-"));
  temporary.push(dir);
  for (const file of REAL_FILES) {
    await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fs.cp(path.join(root, file), path.join(dir, file), { recursive: true });
  }
  await fs.mkdir(path.join(dir, "data/staging"), { recursive: true });
  await fs.mkdir(path.join(dir, "data/reports"), { recursive: true });
  return dir;
}

const SHEET_XML = "xl/worksheets/sheet1.xml";

/**
 * Edits the worksheet XML of one archived workbook in the copy and records its new size and hash in the copy's manifest.
 * The XML is edited as text because SheetJS would rewrite every number with a shorter decimal than the original carries.
 */
async function editWorkbookXml(dir: string, role: string, edit: (xml: string, annual: { column: number; year: number }[], lastColumn: number) => string) {
  const manifestFile = path.join(dir, manifestPath);
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  const entry = manifest.files.find((f: { role: string }) => f.role === role);
  const original = await fs.readFile(path.join(dir, entry.file));
  const book = XLSX.read(original, { type: "buffer" });
  const sheet = book.Sheets[book.SheetNames[0]];
  const entries = unzipSync(original);
  entries[SHEET_XML] = strToU8(edit(strFromU8(entries[SHEET_XML]), annualColumns(sheet), XLSX.utils.decode_range(sheet["!ref"]!).e.c));
  const bytes = Buffer.from(zipSync(entries));
  await fs.writeFile(path.join(dir, entry.file), bytes);
  entry.sha256 = createHash("sha256").update(bytes).digest("hex");
  entry.bytes = bytes.length;
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
}

const cellPattern = (address: string) => new RegExp(`<c r="${address}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`);
const cellText = (xml: string, address: string) => /<v>([^<]+)<\/v>/.exec(cellPattern(address).exec(xml)![0])![1];
const setCell = (xml: string, address: string, cell: string) => xml.replace(cellPattern(address), () => cell);

const annualColumns = (sheet: XLSX.WorkSheet) => {
  const range = XLSX.utils.decode_range(sheet["!ref"]!);
  const columns: { column: number; year: number }[] = [];
  for (let column = range.s.c; column <= range.e.c; column++) {
    const match = /^(\d{4})\*?$/.exec(String(sheet[XLSX.utils.encode_cell({ r: 1, c: column })]?.v ?? "").trim());
    if (match) columns.push({ column, year: Number(match[1]) });
  }
  return columns;
};

/**
 * Adds the next year as a new last column: the last annual column's amounts times 1.1 (so every total still sums and
 * the constant-price volumes keep the index consistent) or, for the growth index, 110; the header carries an asterisk
 * when the year is preliminary.
 */
function appendYear(role: string, { preliminary = false }: { preliminary?: boolean } = {}) {
  return (xml: string, annual: { column: number; year: number }[], lastColumn: number) => {
    const last = annual.at(-1)!;
    const from = XLSX.utils.encode_col(last.column), to = XLSX.utils.encode_col(lastColumn + 1);
    let out = xml.replace(/<row\b[^>]*\br="(\d+)"[^>]*>[\s\S]*?<\/row>/g, (row, number) => {
      const r = Number(number);
      if (r < 2 || r > 26) return row;
      const style = /<c r="[A-Z]+\d+"( s="\d+")?/.exec(cellPattern(`${from}${r}`).exec(row)![0])![1] ?? "";
      const header = preliminary ? `<c r="${to}2"${style} t="inlineStr"><is><t>${last.year + 1}*</t></is></c>` : `<c r="${to}2"${style}><v>${last.year + 1}</v></c>`;
      const value = role === "growth" ? "110" : new Decimal(cellText(row, `${from}${r}`)).mul("1.1").toFixed();
      return row.replace(/<\/row>$/, `${r === 2 ? header : `<c r="${to}${r}"${style}><v>${value}</v></c>`}</row>`);
    });
    out = out.replace(/<dimension ref="A1:[A-Z]+(\d+)"\/>/, (_, rows) => `<dimension ref="A1:${to}${rows}"/>`);
    return out;
  };
}

/** Adds the new last year to the GDP overview copy at the nominal workbook's own GDP figure, as the GDP overview recipe would. */
async function addOverviewYear(dir: string) {
  const book = XLSX.read(await fs.readFile(path.join(dir, "docs/Raw Data/Economy/gdp-overview/sources/geostat_nominal_current.xlsx")), { type: "buffer" });
  const sheet = book.Sheets[book.SheetNames[0]];
  const last = annualColumns(sheet).at(-1)!;
  const gdp = new Decimal(String(Number(sheet[XLSX.utils.encode_cell({ r: 25, c: last.column })].v))).mul(1000000).toFixed();
  await fs.appendFile(path.join(dir, "data/imports/gdp-overview-annual.csv"), `nominal_gel,${last.year},${gdp},gel,published,sna_2008,source.geostat_national_gdp_sna_2008,GDP at current prices!X26,2026-12-10\n`);
}

test("economic sectors runs on a file with one more year, with no code edit", async () => {
  const before = await prepareEconomicSectors(root);
  const lastYear = before.reconciliation.at(-1)!.year;
  const dir = await copyRoot();
  for (const role of ["nominal", "growth", "growth_validation"]) await editWorkbookXml(dir, role, appendYear(role));
  await addOverviewYear(dir);

  process.env.DATA_REVIEWED_AT = "2027-01-20";
  const after = await prepareEconomicSectors(dir);

  // One more year: 21 series x (nominal + share + growth) new observations.
  expect(after.facts).toHaveLength(before.facts.length + 21 * 3);
  expect(after.validation.counts).toEqual({ nominal: 357, share_of_gdp: 357, real_growth: 336 });
  expect(after.facts.filter(f => f.year === lastYear + 1)).toHaveLength(63);
  const key = (f: { seriesId: string; year: number; measure: string }) => `${f.seriesId}|${f.year}|${f.measure}`;
  const earlier = after.facts.filter(f => f.year <= lastYear);
  expect(earlier.map(f => [key(f), f.value, f.status])).toEqual(before.facts.map(f => [key(f), f.value, f.status]));
  expect(earlier.map(f => f.lastReviewedAt)).toEqual(before.facts.map(f => f.lastReviewedAt));
  expect(after.facts.filter(f => f.year === lastYear + 1).every(f => f.lastReviewedAt === "2027-01-20" && f.status === "published")).toBe(true);
  expect(after.validation.reviewedAt).toBe("2027-01-20");
  expect(after.validation.fullGridObservations).toBe(21 * (lastYear + 1 - 2010 + 1) * 3);
  expect(after.validation.missingGrowthReason).toContain(`2011-${lastYear + 1}`);
  expect(after.reconciliation).toHaveLength(before.reconciliation.length + 1);
});

test("economic sectors re-run on unchanged files is byte-identical", async () => {
  const dir = await copyRoot();
  const read = () => Promise.all(OUTPUTS.map(file => fs.readFile(path.join(dir, file), "utf8")));
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  await writeEconomicSectorsArtifacts(true, dir);
  const first = await read();
  process.env.DATA_REVIEWED_AT = "2027-03-05";
  await writeEconomicSectorsArtifacts(true, dir);
  expect(await read()).toEqual(first);
  // ... and equal to what is committed, so the recipe has been run on the archived files.
  expect(first).toEqual(await Promise.all(OUTPUTS.map(file => fs.readFile(path.join(root, file), "utf8"))));
});

test("serves a newest year marked with an asterisk as preliminary and a year that lost it as published", async () => {
  const dir = await copyRoot();
  for (const role of ["nominal", "growth", "growth_validation"]) await editWorkbookXml(dir, role, appendYear(role, { preliminary: true }));
  const lastYear = (await prepareEconomicSectors(root)).reconciliation.at(-1)!.year;
  await addOverviewYear(dir);
  const result = await prepareEconomicSectors(dir);
  const status = (year: number) => [...new Set(result.facts.filter(f => f.year === year).map(f => f.status))];
  expect(status(lastYear + 1)).toEqual(["preliminary"]);
  expect(status(lastYear)).toEqual(["published"]);
  expect(result.facts.find(f => f.year === lastYear + 1)!.sourceLocator).toContain(`${lastYear + 1}*`);

  // Geostat later drops the asterisk from all three files: the same year is published.
  for (const role of ["nominal", "growth", "growth_validation"]) await editWorkbookXml(dir, role, (xml, annual) => {
    const newest = annual.at(-1)!;
    return setCell(xml, `${XLSX.utils.encode_col(newest.column)}2`, `<c r="${XLSX.utils.encode_col(newest.column)}2"><v>${newest.year}</v></c>`);
  });
  const cleared = await prepareEconomicSectors(dir);
  expect([...new Set(cleared.facts.filter(f => f.year === lastYear + 1).map(f => f.status))]).toEqual(["published"]);
});

test("moves the review date of a revised year only and leaves quarter columns out of the yearly series", async () => {
  const dir = await copyRoot();
  const before = await prepareEconomicSectors(dir);
  const lastYear = before.reconciliation.at(-1)!.year;
  // Geostat revises one past year: sector T up and sector S down by the same amount, so every total still reconciles.
  await editWorkbookXml(dir, "nominal", (xml, annual) => {
    const letter = XLSX.utils.encode_col(annual.find(entry => entry.year === lastYear - 1)!.column);
    const move = (row: number, by: number) => setCell(xml = xml, `${letter}${row}`, `<c r="${letter}${row}"><v>${new Decimal(cellText(xml, `${letter}${row}`)).plus(by).toFixed()}</v></c>`);
    xml = move(22, 1);
    return move(21, -1);
  });
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  const after = await prepareEconomicSectors(dir);
  const moved = after.facts.filter((f, i) => f.lastReviewedAt !== before.facts[i].lastReviewedAt);
  expect(moved.length).toBeGreaterThan(0);
  expect(new Set(moved.map(f => f.year))).toEqual(new Set([lastYear - 1]));
  expect(new Set(moved.map(f => f.seriesId))).toEqual(new Set(["sector.s", "sector.t"]));
  expect(moved.every(f => f.lastReviewedAt === "2027-01-20" && f.measure !== "real_growth")).toBe(true);

  // The files also carry quarter columns of the year after the last annual figure; none becomes a row.
  const book = XLSX.read(await fs.readFile(path.join(dir, "docs/Raw Data/Economy/gdp-overview/sources/geostat_nominal_current.xlsx")), { type: "buffer" });
  const quarterYears = Object.keys(book.Sheets[book.SheetNames[0]]).filter(key => /^[A-Z]+2$/.test(key))
    .map(key => /^[IV]+\s+(\d\d)\*?$/.exec(String(book.Sheets[book.SheetNames[0]][key].v).trim())?.[1])
    .filter((value): value is string => value !== undefined).map(value => 2000 + Number(value));
  expect(Math.max(...quarterYears)).toBeGreaterThan(lastYear);
  expect(Math.max(...after.facts.map(f => f.year))).toBe(lastYear);
});

test("stops and names the series when the new files no longer carry an observation the CSV has", async () => {
  const dir = await copyRoot();
  // Geostat drops the newest annual column from all three files.
  for (const role of ["nominal", "growth", "growth_validation"]) await editWorkbookXml(dir, role, (xml, annual) => {
    const letter = XLSX.utils.encode_col(annual.at(-1)!.column);
    return setCell(xml, `${letter}2`, `<c r="${letter}2" t="inlineStr"><is><t>I 99</t></is></c>`);
  });
  await expect(prepareEconomicSectors(dir)).rejects.toThrow(/no official row is removed/);
});
