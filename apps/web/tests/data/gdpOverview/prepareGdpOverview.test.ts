import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import * as XLSX from "xlsx";
import {
  prepareGdpOverview,
  validateGdpObservations,
  writeGdpOverviewArtifacts,
  GDP_SOURCE_ROOT,
} from "../../../lib/data/gdpOverview/prepareGdpOverview";

const REAL_ROOT = path.resolve(process.cwd(), "../..");
const PACKAGE = ["docs", "Raw Data", "Economy", "gdp-overview"];
const DATA_FILES = [
  ["data", "imports", "national-gdp-annual-1996-2025.csv"],
  ["data", "imports", "gdp-overview-annual.csv"],
  ["data", "reports", "gdp-overview-validation.json"],
];
const temporaryDirectories: string[] = [];
const originalReviewDate = process.env.DATA_REVIEWED_AT;

afterEach(async () => {
  if (originalReviewDate === undefined) delete process.env.DATA_REVIEWED_AT;
  else process.env.DATA_REVIEWED_AT = originalReviewDate;
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

/** A repository root holding only what the recipe reads and writes, copied from the real one. */
async function copyRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "geodata-gdp-overview-"));
  temporaryDirectories.push(root);
  await fs.cp(path.join(REAL_ROOT, ...PACKAGE), path.join(root, ...PACKAGE), { recursive: true });
  for (const file of DATA_FILES) {
    await fs.mkdir(path.dirname(path.join(root, ...file)), { recursive: true });
    await fs.copyFile(path.join(REAL_ROOT, ...file), path.join(root, ...file));
  }
  return root;
}

/** Edits the copied SNA 2008 workbook and records its new size and hash in the copied manifest. */
async function editCurrentWorkbook(root: string, edit: (sheet: XLSX.WorkSheet) => void) {
  const manifestPath = path.join(root, ...PACKAGE, "source-manifest.json");
  const workbookPath = path.join(root, ...PACKAGE, "sources", "geostat_nominal_current.xlsx");
  const book = XLSX.read(await fs.readFile(workbookPath), { type: "buffer", cellNF: true });
  edit(book.Sheets[book.SheetNames[0]!]!);
  const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
  await fs.writeFile(workbookPath, bytes);
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  const entry = manifest.files.find((file: { file: string }) => file.file === "sources/geostat_nominal_current.xlsx");
  entry.bytes = bytes.byteLength;
  entry.sha256 = createHash("sha256").update(bytes).digest("hex");
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
}

function annualColumns(sheet: XLSX.WorkSheet): { column: number; year: number }[] {
  const range = XLSX.utils.decode_range(sheet["!ref"]!);
  const columns: { column: number; year: number }[] = [];
  for (let column = range.s.c; column <= range.e.c; column += 1) {
    const header = String(sheet[XLSX.utils.encode_cell({ c: column, r: 1 })]?.v ?? "").trim();
    const match = /^(\d{4})\*?$/.exec(header);
    if (match) columns.push({ column, year: Number(match[1]) });
  }
  return columns;
}

/** Appends a copy of the last annual column as the next year; every amount times 1.1, the exchange rate as it is. */
function appendNextYear(sheet: XLSX.WorkSheet, { preliminary = false }: { preliminary?: boolean } = {}) {
  const range = XLSX.utils.decode_range(sheet["!ref"]!);
  const last = annualColumns(sheet).at(-1)!;
  const target = range.e.c + 1;
  for (let row = range.s.r; row <= range.e.r; row += 1) {
    const source = sheet[XLSX.utils.encode_cell({ c: last.column, r: row })];
    if (!source) continue;
    const copy = { ...source };
    if (row === 1) {
      copy.v = preliminary ? `${last.year + 1}*` : last.year + 1;
      copy.t = preliminary ? "s" : "n";
      delete copy.w;
    } else if (typeof source.v === "number") {
      const label = String(sheet[XLSX.utils.encode_cell({ c: 1, r: row })]?.v ?? "");
      if (!label.includes("Exchange rate")) copy.v = source.v * 1.1;
      delete copy.w;
    }
    sheet[XLSX.utils.encode_cell({ c: target, r: row })] = copy;
  }
  range.e.c = target;
  sheet["!ref"] = XLSX.utils.encode_range(range);
}

const readCsvText = (root: string) => fs.readFile(path.join(root, "data/imports/gdp-overview-annual.csv"), "utf8");
const dataRows = (csv: string) => csv.replace(/^\uFEFF/, "").trim().split("\n").slice(1).map((line) => line.split(","));

describe("GDP overview source integration", () => {
  it("serves a newest year marked with an asterisk as preliminary and clears it when the asterisk goes", async () => {
    const root = await copyRoot();
    const lastYear = Math.max(...(await prepareGdpOverview()).facts.filter((f) => f.seriesId === "nominal_gel").map((f) => f.year));
    await editCurrentWorkbook(root, (sheet) => appendNextYear(sheet, { preliminary: true }));
    const marked = await prepareGdpOverview(path.join(root, ...PACKAGE), path.join(root, ...DATA_FILES[0]!));
    const preliminary = marked.facts.filter((fact) => fact.status === "preliminary");
    expect(preliminary).toHaveLength(4);
    expect(new Set(preliminary.map((fact) => fact.year))).toEqual(new Set([lastYear + 1]));
    expect(marked.facts.filter((fact) => fact.year === lastYear && fact.accountingStandard)).toSatisfy(
      (rows: { status: string }[]) => rows.length === 4 && rows.every((row) => row.status === "published"),
    );

    await editCurrentWorkbook(root, (sheet) => {
      const newest = annualColumns(sheet).at(-1)!;
      sheet[XLSX.utils.encode_cell({ c: newest.column, r: 1 })] = { t: "n", v: newest.year };
    });
    const cleared = await prepareGdpOverview(path.join(root, ...PACKAGE), path.join(root, ...DATA_FILES[0]!));
    expect(cleared.facts.some((fact) => fact.status === "preliminary")).toBe(false);
  });

  it("GDP overview runs on a file with one more year, with no code edit", async () => {
    const before = await prepareGdpOverview();
    const lastYear = Math.max(...before.facts.filter((f) => f.seriesId === "nominal_gel").map((f) => f.year));
    const root = await copyRoot();
    await editCurrentWorkbook(root, (sheet) => appendNextYear(sheet));

    process.env.DATA_REVIEWED_AT = "2027-01-20";
    await writeGdpOverviewArtifacts(true, root);
    const rows = dataRows(await readCsvText(root));
    const committed = dataRows(await readCsvText(REAL_ROOT));

    const geostatSeries = 4;
    expect(rows).toHaveLength(committed.length + geostatSeries);
    expect(rows.filter((row) => row[1] === String(lastYear + 1)).map((row) => row[0]).sort()).toEqual([
      "nominal_gel",
      "nominal_usd",
      "per_capita_gel",
      "per_capita_usd",
    ]);
    // Every earlier row is what the CSV says today, review date included.
    expect(rows.filter((row) => Number(row[1]) <= lastYear)).toEqual(committed);
    expect(rows.filter((row) => row[1] === String(lastYear + 1)).every((row) => row.at(-1) === "2027-01-20")).toBe(true);
    await expect(writeGdpOverviewArtifacts(false, root)).resolves.toMatchObject({ status: "PASS" });
  });

  it("GDP overview re-run on unchanged files is byte-identical", async () => {
    const root = await copyRoot();
    const read = () => Promise.all(DATA_FILES.map((file) => fs.readFile(path.join(root, ...file), "utf8")));

    process.env.DATA_REVIEWED_AT = "2027-01-20";
    await writeGdpOverviewArtifacts(true, root);
    const first = await read();
    process.env.DATA_REVIEWED_AT = "2027-03-05";
    await writeGdpOverviewArtifacts(true, root);
    const second = await read();

    expect(second).toEqual(first);
    // ... and equal to what is committed, so the recipe has been run on the archived files.
    expect(first).toEqual(
      await Promise.all(DATA_FILES.map((file) => fs.readFile(path.join(REAL_ROOT, ...file), "utf8"))),
    );
  });

  it("moves the review date of a revised row only", async () => {
    const root = await copyRoot();
    const committed = dataRows(await readCsvText(root));
    await editCurrentWorkbook(root, (sheet) => {
      const column = annualColumns(sheet).find((entry) => entry.year === 2024)!.column;
      const range = XLSX.utils.decode_range(sheet["!ref"]!);
      for (let row = range.s.r; row <= range.e.r; row += 1) {
        if (String(sheet[XLSX.utils.encode_cell({ c: 1, r: row })]?.v ?? "").includes("GDP per capita, USD")) {
          sheet[XLSX.utils.encode_cell({ c: column, r: row })]!.v += 0.5;
        }
      }
    });

    process.env.DATA_REVIEWED_AT = "2027-01-20";
    await writeGdpOverviewArtifacts(true, root);
    const rows = dataRows(await readCsvText(root));
    const moved = rows.filter((row, index) => row.at(-1) !== committed[index]!.at(-1));
    expect(moved.map((row) => [row[0], row[1], row.at(-1)])).toEqual([["per_capita_usd", "2024", "2027-01-20"]]);
  });

  it("stops and names the observation when the files no longer carry the last year the CSV has", async () => {
    // Coverage checks alone let both World Bank series end a year early (they may trail Geostat by one year).
    const root = await copyRoot();
    const manifestPath = path.join(root, ...PACKAGE, "source-manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    let lastYear = "";
    for (const code of ["NY.GDP.MKTP.KD", "NY.GDP.MKTP.KD.ZG"]) {
      const file = `sources/${code}.json`;
      const response = JSON.parse(await fs.readFile(path.join(root, ...PACKAGE, file), "utf8"));
      lastYear = response[1][0].date;
      response[1][0].value = null;
      const bytes = Buffer.from(JSON.stringify(response));
      await fs.writeFile(path.join(root, ...PACKAGE, file), bytes);
      const entry = manifest.files.find((candidate: { file: string }) => candidate.file === file);
      entry.bytes = bytes.byteLength;
      entry.sha256 = createHash("sha256").update(bytes).digest("hex");
    }
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
    await expect(writeGdpOverviewArtifacts(true, root)).rejects.toThrow(
      new RegExp(`no longer carry 2 published observation\\(s\\), first real_growth_percent ${lastYear}; no official row is removed`),
    );
  });

  it("leaves the quarter columns of a year without an annual figure out of the series", async () => {
    const { facts } = await prepareGdpOverview();
    const workbook = XLSX.read(await fs.readFile(path.join(GDP_SOURCE_ROOT, "sources/geostat_nominal_current.xlsx")), { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]!]!;
    const lastAnnual = annualColumns(sheet).at(-1)!.year;
    const quarterYears = Object.keys(sheet)
      .filter((key) => /^[A-Z]+2$/.test(key))
      .map((key) => /^[IV]+\s+(\d\d)\*?$/.exec(String(sheet[key]!.v).trim())?.[1])
      .filter((value): value is string => value !== undefined)
      .map((value) => 2000 + Number(value));
    expect(Math.max(...quarterYears)).toBeGreaterThan(lastAnnual);
    expect(Math.max(...facts.filter((f) => f.seriesId === "nominal_gel").map((f) => f.year))).toBe(lastAnnual);
  });

  it("rejects tampered bytes and a rehashed wrong-country response", async () => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "gdp-source-test-"));
    try {
      await fs.cp(GDP_SOURCE_ROOT, temp, { recursive: true });
      const filename = path.join(temp, "sources/NY.GDP.MKTP.KD.json");
      const original = await fs.readFile(filename, "utf8");
      await fs.writeFile(filename, original + " ");
      await expect(prepareGdpOverview(temp)).rejects.toThrow(/hash mismatch/);
      const response = JSON.parse(original);
      response[1][0].countryiso3code = "USA";
      const bytes = Buffer.from(JSON.stringify(response));
      await fs.writeFile(filename, bytes);
      const manifestPath = path.join(temp, "source-manifest.json");
      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      const entry = manifest.files.find(
        (f: { file: string }) => f.file === "sources/NY.GDP.MKTP.KD.json",
      );
      entry.bytes = bytes.length;
      entry.sha256 = createHash("sha256").update(bytes).digest("hex");
      await fs.writeFile(manifestPath, JSON.stringify(manifest));
      await expect(prepareGdpOverview(temp)).rejects.toThrow(
        /country\/indicator mismatch/,
      );
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  });

  it("checks every observed World Bank growth year against its level series", async () => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "gdp-future-growth-test-"));
    try {
      await fs.cp(GDP_SOURCE_ROOT, temp, { recursive: true });
      const manifestPath = path.join(temp, "source-manifest.json");
      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));

      for (const [filename, value] of [
        ["NY.GDP.MKTP.KD.json", null],
        ["NY.GDP.MKTP.KD.ZG.json", 100],
      ] as const) {
        const sourcePath = path.join(temp, `sources/${filename}`);
        const response = JSON.parse(await fs.readFile(sourcePath, "utf8"));
        const latest = response[1].find((row: { date: string }) => row.date === "2025");
        response[1].push({
          ...latest,
          date: "2026",
          value: value ?? latest.value,
        });
        const bytes = Buffer.from(JSON.stringify(response));
        await fs.writeFile(sourcePath, bytes);
        const entry = manifest.files.find(
          (candidate: { file: string }) => candidate.file === `sources/${filename}`,
        );
        entry.bytes = bytes.length;
        entry.sha256 = createHash("sha256").update(bytes).digest("hex");
      }

      await fs.writeFile(manifestPath, JSON.stringify(manifest));
      await expect(prepareGdpOverview(temp)).rejects.toThrow(/growth\/level mismatch/);
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  });

  it("reproduces all six source series without rebasing or population estimates", async () => {
    const { facts, validation } = await prepareGdpOverview();
    expect(facts).toHaveLength(251);
    expect(validation.counts).toEqual({
      real_usd_2015: 66,
      real_growth_percent: 65,
      nominal_gel: 30,
      nominal_usd: 30,
      per_capita_gel: 30,
      per_capita_usd: 30,
    });
    expect(
      facts.find((f) => f.seriesId === "real_usd_2015" && f.year === 1960)
        ?.value,
    ).toBe("5243159135.67355");
    expect(
      facts.some(
        (f) => f.seriesId === "real_growth_percent" && f.year === 1960,
      ),
    ).toBe(false);
    expect(facts.filter((f) => f.status === "preliminary")).toHaveLength(0);
    expect(validation.budgetDenominatorUnchanged).toBe(true);
  });
  it("rejects missing, duplicate, invalid unit and nonfinite observations", async () => {
    const { facts } = await prepareGdpOverview();
    expect(() => validateGdpObservations(facts.slice(1))).toThrow(/coverage/i);
    expect(() => validateGdpObservations([...facts, facts[0]])).toThrow(
      /duplicate/i,
    );
    expect(() =>
      validateGdpObservations([
        { ...facts[0], unit: "percent" },
        ...facts.slice(1),
      ]),
    ).toThrow(/unit/i);
    expect(() =>
      validateGdpObservations([
        { ...facts[0], value: "NaN" },
        ...facts.slice(1),
      ]),
    ).toThrow(/finite/i);
  });
});
