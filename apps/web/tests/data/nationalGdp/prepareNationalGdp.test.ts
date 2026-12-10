import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import { assertGeneratedArtifactMatches } from "../../../lib/data/generatedArtifacts";
import {
  prepareNationalGdp,
  validateGdpWorkbookTitle,
  validateNationalGdpSeries,
  validatePublishedOneDecimal,
} from "../../../lib/data/nationalGdp/prepareNationalGdp";

const REAL_ROOT = path.resolve(process.cwd(), "../..");
const PACKAGE = ["docs", "Raw Data", "GDP", "national-nominal-gdp"];
const DATA_FILES = [
  ["data", "staging", "national-gdp-source-facts-1996-2025.csv"],
  ["data", "imports", "national-gdp-annual-1996-2025.csv"],
  ["data", "reports", "national-gdp-annual-1996-2025-validation.json"],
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
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "geodata-national-gdp-"));
  temporaryDirectories.push(root);
  await fs.cp(path.join(REAL_ROOT, ...PACKAGE), path.join(root, ...PACKAGE), { recursive: true });
  for (const file of DATA_FILES) {
    await fs.mkdir(path.dirname(path.join(root, ...file)), { recursive: true });
    await fs.copyFile(path.join(REAL_ROOT, ...file), path.join(root, ...file));
  }
  return root;
}

/** Edits the copied SNA 2008 workbook in place and records its new size and hash in the copied manifest. */
async function editCurrentWorkbook(root: string, edit: (sheet: XLSX.WorkSheet) => void) {
  const manifestPath = path.join(root, ...PACKAGE, "source-manifest.csv");
  const workbookPath = path.join(root, ...PACKAGE, "official", "03_GDP-at-Current-Prices.xlsx");
  const book = XLSX.read(await fs.readFile(workbookPath), { type: "buffer", cellNF: true });
  edit(book.Sheets[book.SheetNames[0]!]!);
  const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
  await fs.writeFile(workbookPath, bytes);
  const hash = createHash("sha256").update(bytes).digest("hex").toUpperCase();
  const lines = (await fs.readFile(manifestPath, "utf8")).split("\n");
  const index = lines.findIndex((line) => line.includes("03_GDP-at-Current-Prices.xlsx,"));
  const cells = lines[index]!.split(",");
  const hashAt = cells.findIndex((cell) => /^[0-9A-F]{64}$/.test(cell));
  cells[hashAt] = hash;
  cells[hashAt + 1] = String(bytes.byteLength);
  lines[index] = cells.join(",");
  await fs.writeFile(manifestPath, lines.join("\n"));
}

/** The annual columns of the sheet: year header text (with any asterisk) by column index. */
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

/** Appends a copy of the last annual column as the next year, every figure times 1.1. */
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
      copy.v = source.v * 1.1;
      delete copy.w;
    }
    sheet[XLSX.utils.encode_cell({ c: target, r: row })] = copy;
  }
  range.e.c = target;
  sheet["!ref"] = XLSX.utils.encode_range(range);
}

describe("prepareNationalGdp", () => {
  it("preserves the reviewed Geostat captures", async () => {
    const result = await prepareNationalGdp({ write: false });

    expect(result.validation.sourceHashesMatch).toBe(true);
    expect(result.validation.sourceBytes).toEqual({
      sna1993: 94_214,
      sna2008: 50_331,
    });
  });

  it("keeps the overlap in staging and selects one canonical row per year", async () => {
    const result = await prepareNationalGdp({ write: false });

    expect(result.sourceFacts.filter((row) => row.year === 2010)).toHaveLength(2);
    expect(result.canonicalFacts).toHaveLength(30);
    expect(result.canonicalFacts.map((row) => row.year)).toEqual(
      Array.from({ length: 30 }, (_, index) => 1996 + index),
    );
    expect(
      result.canonicalFacts
        .filter((row) => row.year <= 2009)
        .every((row) => row.accountingStandard === "sna_1993"),
    ).toBe(true);
    expect(
      result.canonicalFacts
        .filter((row) => row.year >= 2010)
        .every((row) => row.accountingStandard === "sna_2008"),
    ).toBe(true);
  });

  it("pins published market-price values and 2025 status", async () => {
    const result = await prepareNationalGdp({ write: false });
    const byYear = new Map(result.canonicalFacts.map((row) => [row.year, row]));

    expect(byYear.get(1996)?.gdpCurrentPricesGel).toBe(3_868_500_000);
    expect(byYear.get(2005)?.gdpCurrentPricesGel).toBe(11_620_900_000);
    expect(byYear.get(2009)?.gdpCurrentPricesGel).toBe(17_986_000_000);
    expect(byYear.get(2010)?.gdpCurrentPricesGel).toBe(22_148_700_000);
    expect(byYear.get(2024)?.gdpCurrentPricesGel).toBe(93_022_300_000);
    expect(byYear.get(2025)).toMatchObject({
      gdpCurrentPricesGel: 108_418_100_000,
      status: "final_as_published",
    });
  });

  it("fails when a generated artifact differs byte-for-byte", async () => {
    const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "geodata-gdp-check-"));
    const artifactPath = path.join(tempDirectory, "artifact.csv");
    await fs.writeFile(artifactPath, "stale\n", "utf8");

    await expect(
      assertGeneratedArtifactMatches("national GDP", artifactPath, "generated\n"),
    ).rejects.toThrow("Generated national GDP artifact is stale");
  });

  it("names the dataset in the staleness error so one generator is never blamed for another", async () => {
    const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "geodata-label-check-"));
    const artifactPath = path.join(tempDirectory, "artifact.csv");
    await fs.writeFile(artifactPath, "stale\n", "utf8");

    await expect(
      assertGeneratedArtifactMatches("Geostat municipal indicators", artifactPath, "generated\n"),
    ).rejects.toThrow("Generated Geostat municipal indicators artifact is stale");
  });

  it("rejects unexpected workbook titles and units", () => {
    const valid = XLSX.utils.aoa_to_sheet([
      ["GROSS DOMESTIC PRODUCT\n(at current prices, mil. GEL)"],
    ]);
    const wrongBasis = XLSX.utils.aoa_to_sheet([
      ["GROSS DOMESTIC PRODUCT\n(at constant prices, mil. GEL)"],
    ]);
    const wrongUnit = XLSX.utils.aoa_to_sheet([
      ["GROSS DOMESTIC PRODUCT\n(at current prices, GEL)"],
    ]);

    expect(() => validateGdpWorkbookTitle(valid, "source.test")).not.toThrow();
    expect(() => validateGdpWorkbookTitle(wrongBasis, "source.test")).toThrow(
      "current-price million-GEL title",
    );
    expect(() => validateGdpWorkbookTitle(wrongUnit, "source.test")).toThrow(
      "current-price million-GEL title",
    );
  });

  it("rejects a source cell not published to one decimal place", () => {
    expect(() =>
      validatePublishedOneDecimal({ t: "n", v: 3868.55, z: "#,##0.0" }, "B2"),
    ).not.toThrow();
    expect(() =>
      validatePublishedOneDecimal({ t: "n", v: 3868.55, z: "#,##0.00" }, "B2"),
    ).toThrow("one-decimal million-GEL precision");
  });

  it("rejects duplicate and incomplete source coverage", async () => {
    const result = await prepareNationalGdp({ write: false });

    expect(() =>
      validateNationalGdpSeries(
        [...result.sourceFacts, result.sourceFacts[0]],
        result.canonicalFacts,
      ),
    ).toThrow("Duplicate GDP source year");
    expect(() =>
      validateNationalGdpSeries(result.sourceFacts.slice(1), result.canonicalFacts),
    ).toThrow("GDP source coverage must be");
  });

  it("rejects canonical gaps, wrong handoffs, and a status that differs from the workbook", async () => {
    const result = await prepareNationalGdp({ write: false });

    expect(() =>
      validateNationalGdpSeries(result.sourceFacts, result.canonicalFacts.slice(1)),
    ).toThrow("Canonical GDP coverage");
    expect(() =>
      validateNationalGdpSeries(
        result.sourceFacts,
        result.canonicalFacts.map((row) =>
          row.year === 2010 ? { ...row, accountingStandard: "sna_1993" } : row,
        ),
      ),
    ).toThrow("accounting-standard handoff");
    expect(() =>
      validateNationalGdpSeries(
        result.sourceFacts,
        result.canonicalFacts.map((row) =>
          row.year === result.canonicalFacts.at(-1)!.year
            ? { ...row, status: row.status === "preliminary" ? "final_as_published" : "preliminary" }
            : row,
        ),
      ),
    ).toThrow(`status is invalid for ${result.canonicalFacts.at(-1)!.year}`);
  });

  it("national GDP runs on a file with one more year, with no code edit", async () => {
    const before = await prepareNationalGdp({ write: false });
    const lastYear = before.canonicalFacts.at(-1)!.year;
    const root = await copyRoot();
    await editCurrentWorkbook(root, (sheet) => appendNextYear(sheet));

    process.env.DATA_REVIEWED_AT = "2027-01-20";
    const after = await prepareNationalGdp({ write: true, repositoryRoot: root });

    expect(after.canonicalFacts).toHaveLength(before.canonicalFacts.length + 1);
    expect(after.sourceFacts).toHaveLength(before.sourceFacts.length + 1);
    expect(after.validation.canonicalYearMax).toBe(lastYear + 1);
    const earlier = after.canonicalFacts.filter((row) => row.year <= lastYear);
    expect(earlier.map((row) => [row.year, row.gdpCurrentPricesGel, row.status])).toEqual(
      before.canonicalFacts.map((row) => [row.year, row.gdpCurrentPricesGel, row.status]),
    );
    const added = after.canonicalFacts.at(-1)!;
    expect(added).toMatchObject({ year: lastYear + 1, status: "final_as_published", lastReviewedAt: "2027-01-20" });
    // The fixture scales the unrounded workbook figure by 1.1; the recipe then rounds to one decimal.
    expect(
      Math.abs(added.gdpCurrentPricesMillionGel - before.canonicalFacts.at(-1)!.gdpCurrentPricesMillionGel * 1.1),
    ).toBeLessThan(0.1);
    // Unchanged years keep the review date they already had.
    expect(earlier.map((row) => row.lastReviewedAt)).toEqual(
      before.canonicalFacts.map((row) => row.lastReviewedAt),
    );
    // The manifest's year columns follow the workbook.
    const manifest = await fs.readFile(path.join(root, ...PACKAGE, "source-manifest.csv"), "utf8");
    expect(manifest).toContain(`,2010,${lastYear + 1},2010,${lastYear + 1},`);
    await expect(prepareNationalGdp({ write: false, repositoryRoot: root })).resolves.toBeDefined();
  });

  it("national GDP re-run on unchanged files is byte-identical", async () => {
    const root = await copyRoot();
    const read = () =>
      Promise.all(
        [...DATA_FILES, [...PACKAGE, "source-manifest.csv"]].map((file) =>
          fs.readFile(path.join(root, ...file)),
        ),
      );

    process.env.DATA_REVIEWED_AT = "2027-01-20";
    await prepareNationalGdp({ write: true, repositoryRoot: root });
    const first = await read();
    process.env.DATA_REVIEWED_AT = "2027-03-05";
    await prepareNationalGdp({ write: true, repositoryRoot: root });
    const second = await read();

    expect(second.map((bytes) => bytes.toString("utf8"))).toEqual(
      first.map((bytes) => bytes.toString("utf8")),
    );
    // ... and equal to what is committed, so the recipe has been run on the archived files.
    const committed = await Promise.all(
      [...DATA_FILES, [...PACKAGE, "source-manifest.csv"]].map((file) =>
        fs.readFile(path.join(REAL_ROOT, ...file)),
      ),
    );
    expect(first.map((bytes) => bytes.toString("utf8"))).toEqual(
      committed.map((bytes) => bytes.toString("utf8")),
    );
  });

  it("serves a newest year marked with an asterisk as preliminary and a year that lost it as final", async () => {
    const root = await copyRoot();
    await editCurrentWorkbook(root, (sheet) => appendNextYear(sheet, { preliminary: true }));
    const result = await prepareNationalGdp({ write: true, repositoryRoot: root });
    const last = result.canonicalFacts.at(-1)!;
    const previous = result.canonicalFacts.at(-2)!;
    expect(last.status).toBe("preliminary");
    expect(previous.status).toBe("final_as_published");
    expect(previous.year).toBe(last.year - 1);

    // Geostat later drops the asterisk: the same year is final.
    await editCurrentWorkbook(root, (sheet) => {
      const newest = annualColumns(sheet).at(-1)!;
      sheet[XLSX.utils.encode_cell({ c: newest.column, r: 1 })] = { t: "n", v: newest.year };
    });
    const cleared = await prepareNationalGdp({ write: true, repositoryRoot: root });
    expect(cleared.canonicalFacts.at(-1)).toMatchObject({ year: last.year, status: "final_as_published" });
  });

  it("moves the review date of a revised year only and leaves quarter columns out of the yearly series", async () => {
    const root = await copyRoot();
    const before = await prepareNationalGdp({ write: false });
    const revisedYear = before.canonicalFacts.at(-2)!.year;
    await editCurrentWorkbook(root, (sheet) => {
      const column = annualColumns(sheet).find((entry) => entry.year === revisedYear)!.column;
      const range = XLSX.utils.decode_range(sheet["!ref"]!);
      for (let row = range.s.r; row <= range.e.r; row += 1) {
        if (String(sheet[XLSX.utils.encode_cell({ c: 1, r: row })]?.v ?? "").includes("GDP at market prices")) {
          sheet[XLSX.utils.encode_cell({ c: column, r: row })]!.v += 100;
        }
      }
    });

    process.env.DATA_REVIEWED_AT = "2027-01-20";
    const after = await prepareNationalGdp({ write: true, repositoryRoot: root });
    const moved = after.canonicalFacts.filter(
      (row, index) => row.lastReviewedAt !== before.canonicalFacts[index]!.lastReviewedAt,
    );
    expect(moved.map((row) => [row.year, row.lastReviewedAt])).toEqual([[revisedYear, "2027-01-20"]]);

    // The workbook also carries quarter columns of the year after the last annual figure; none becomes a row.
    const workbook = XLSX.read(
      await fs.readFile(path.join(REAL_ROOT, ...PACKAGE, "official", "03_GDP-at-Current-Prices.xlsx")),
      { type: "buffer" },
    );
    const sheet = workbook.Sheets[workbook.SheetNames[0]!]!;
    const lastAnnual = annualColumns(sheet).at(-1)!.year;
    expect(before.canonicalFacts.at(-1)!.year).toBe(lastAnnual);
    const quarterYears = Object.keys(sheet)
      .filter((key) => /^[A-Z]+2$/.test(key))
      .map((key) => /^[IV]+\s+(\d\d)\*?$/.exec(String(sheet[key]!.v).trim())?.[1])
      .filter((value): value is string => value !== undefined)
      .map((value) => 2000 + Number(value));
    expect(Math.max(...quarterYears)).toBeGreaterThan(lastAnnual);
  });

  it("stops and names the problem when an annual column disappears from the file", async () => {
    const root = await copyRoot();
    await editCurrentWorkbook(root, (sheet) => {
      const middle = annualColumns(sheet)[10]!;
      sheet[XLSX.utils.encode_cell({ c: middle.column, r: 1 })] = { t: "s", v: "removed" };
    });
    await expect(prepareNationalGdp({ write: true, repositoryRoot: root })).rejects.toThrow(
      /annual columns must run from 2010 without a gap/,
    );
  });

  it("stops and names the year when the file no longer carries the last year the CSV has", async () => {
    const root = await copyRoot();
    let lastYear = 0;
    await editCurrentWorkbook(root, (sheet) => {
      const last = annualColumns(sheet).at(-1)!;
      lastYear = last.year;
      sheet[XLSX.utils.encode_cell({ c: last.column, r: 1 })] = { t: "s", v: "removed" };
    });
    await expect(prepareNationalGdp({ write: true, repositoryRoot: root })).rejects.toThrow(
      new RegExp(`no longer carry 1 published observation\\(s\\), first ${lastYear}; no official row is removed`),
    );
  });
});
