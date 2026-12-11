import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import * as XLSX from "xlsx";

import { csvEscape, serializeBomCsv, serializeBomCsvRows } from "../csvEscape";
import { assertGeneratedArtifactMatches } from "../generatedArtifacts";
import { keepReviewDates, reviewDateToday } from "../reviewDates";
import { assertNoOfficialRowRemoved, readPreviousCsv } from "../recipeRows";
import type {
  GdpAccountingStandard,
  NationalGdpFact,
  NationalGdpPreparationResult,
  NationalGdpSourceFact,
  NationalGdpValidationReport,
} from "./types";

type ManifestRow = {
  source_id: string;
  accounting_standard: GdpAccountingStandard;
  local_file: string;
  sha256: string;
  bytes: string;
  source_year_min: string;
  source_year_max: string;
};

const TRANSFORMATION =
  "Published one-decimal million GEL multiplied by 1,000,000; no estimate.";
const REPO_ROOT = path.resolve(process.cwd(), "../..");

// The CSV names keep the span they were first reviewed for. They are identifiers the
// budget, debt, spending-type and GDP pipelines and the public source locators quote,
// not a statement of coverage: the years come from the workbooks.
const PACKAGE_PARTS = ["docs", "Raw Data", "GDP", "national-nominal-gdp"] as const;
const STAGING_PARTS = ["data", "staging", "national-gdp-source-facts-1996-2025.csv"] as const;
const CANONICAL_PARTS = ["data", "imports", "national-gdp-annual-1996-2025.csv"] as const;
const REPORT_PARTS = ["data", "reports", "national-gdp-annual-1996-2025-validation.json"] as const;

// First years do not move: they are the "first year unchanged" check and the accounting-standard
// handoff. The last year of each workbook is read from its year headers.
const FIRST_YEAR: Record<GdpAccountingStandard, number> = {
  sna_1993: 1996,
  sna_2008: 2010,
};

function sourceByteKey(standard: GdpAccountingStandard): "sna1993" | "sna2008" {
  return standard === "sna_1993" ? "sna1993" : "sna2008";
}

export function validateGdpWorkbookTitle(sheet: XLSX.WorkSheet, sourceId: string): void {
  const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1:A1");
  const titles: string[] = [];
  for (let row = range.s.r; row <= Math.min(range.e.r, 1); row += 1) {
    for (let column = range.s.c; column <= range.e.c; column += 1) {
      const value = sheet[XLSX.utils.encode_cell({ c: column, r: row })]?.v;
      if (typeof value === "string") titles.push(value.replace(/\s+/g, " ").trim());
    }
  }
  const valid = titles.some(
    (title) =>
      title.startsWith("GROSS DOMESTIC PRODUCT") &&
      title.includes("(at current prices, mil. GEL)"),
  );
  if (!valid) {
    throw new Error(`${sourceId} is missing the expected current-price million-GEL title`);
  }
}

export function validatePublishedOneDecimal(cell: XLSX.CellObject | undefined, sourceCell: string): void {
  const decimalPlaces = String(cell?.z ?? "").match(/0\.(0+)/)?.[1]?.length;
  if (decimalPlaces !== 1) {
    throw new Error(`${sourceCell} is not published at one-decimal million-GEL precision`);
  }
}

function findMarketPriceRow(sheet: XLSX.WorkSheet): number {
  const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1:A1");
  for (let row = range.s.r; row <= range.e.r; row += 1) {
    for (let column = range.s.c; column <= Math.min(range.e.c, 2); column += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ c: column, r: row })];
      if (String(cell?.v ?? "").trim() === "(=) GDP at market prices") return row;
    }
  }
  throw new Error("Could not find Geostat's GDP at market prices row");
}

function extractSourceFacts(
  workbookBytes: Buffer,
  manifest: ManifestRow,
): NationalGdpSourceFact[] {
  const workbook = XLSX.read(workbookBytes, { type: "buffer", cellNF: true });
  const sourceSheet = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sourceSheet];
  if (!sheet) throw new Error(`Missing first worksheet for ${manifest.source_id}`);

  validateGdpWorkbookTitle(sheet, manifest.source_id);
  const marketPriceRow = findMarketPriceRow(sheet);
  const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1:A1");
  const rows: NationalGdpSourceFact[] = [];

  for (let column = range.s.c; column <= range.e.c; column += 1) {
    const header = String(
      sheet[XLSX.utils.encode_cell({ c: column, r: 1 })]?.v ?? "",
    ).trim();
    const match = /^(\d{4})(\*)?$/.exec(header);
    if (!match) continue;

    const year = Number(match[1]);
    const sourceCell = XLSX.utils.encode_cell({ c: column, r: marketPriceRow });
    const cell = sheet[sourceCell];
    validatePublishedOneDecimal(cell, `${sourceSheet}!${sourceCell}`);
    const rawValue = Number(cell?.v);
    if (!Number.isFinite(rawValue) || rawValue <= 0) {
      throw new Error(`Invalid GDP value at ${sourceSheet}!${sourceCell}`);
    }

    rows.push({
      year,
      gdpCurrentPricesMillionGel: Math.round(rawValue * 10) / 10,
      accountingStandard: manifest.accounting_standard,
      status: match[2] ? "preliminary" : "final_as_published",
      sourceId: manifest.source_id,
      sourceSheet,
      sourceCell,
      sourceUnit: "mil. GEL",
    });
  }

  // The workbook's own year headers say what it covers: they must start at the
  // pinned first year and run without a gap or a repeat.
  const years = rows.map((row) => row.year);
  const first = FIRST_YEAR[manifest.accounting_standard];
  const expected = Array.from({ length: years.length }, (_, index) => first + index);
  if (years.length === 0 || JSON.stringify(years) !== JSON.stringify(expected)) {
    throw new Error(
      `${manifest.source_id} annual columns must run from ${first} without a gap; found ${years.join(", ")}`,
    );
  }
  return rows;
}

export function validateNationalGdpSeries(
  sourceFacts: NationalGdpSourceFact[],
  canonicalFacts: NationalGdpFact[],
): number[] {
  const sourceKeys = new Set<string>();
  for (const row of sourceFacts) {
    const key = `${row.accountingStandard}:${row.year}`;
    if (sourceKeys.has(key)) throw new Error(`Duplicate GDP source year: ${key}`);
    sourceKeys.add(key);
  }

  const lastYear = {} as Record<GdpAccountingStandard, number>;
  for (const [standard, yearMin] of Object.entries(FIRST_YEAR) as [GdpAccountingStandard, number][]) {
    const years = sourceFacts
      .filter((row) => row.accountingStandard === standard)
      .map((row) => row.year);
    const yearMax = years.at(-1) ?? yearMin - 1;
    const expected = Array.from({ length: yearMax - yearMin + 1 }, (_, index) => yearMin + index);
    if (years.length === 0 || JSON.stringify(years) !== JSON.stringify(expected)) {
      throw new Error(`${standard} GDP source coverage must be contiguous from ${yearMin}`);
    }
    lastYear[standard] = yearMax;
  }

  const handoff = FIRST_YEAR.sna_2008;
  const canonicalYears = canonicalFacts.map((row) => row.year);
  const expectedCanonical = Array.from(
    { length: lastYear.sna_2008 - FIRST_YEAR.sna_1993 + 1 },
    (_, index) => FIRST_YEAR.sna_1993 + index,
  );
  if (JSON.stringify(canonicalYears) !== JSON.stringify(expectedCanonical)) {
    throw new Error(
      `Canonical GDP coverage must contain each year from ${FIRST_YEAR.sna_1993}–${lastYear.sna_2008} exactly once`,
    );
  }
  const sourceStatus = new Map(
    sourceFacts.map((row) => [`${row.accountingStandard}:${row.year}`, row.status]),
  );
  for (const row of canonicalFacts) {
    const expectedStandard = row.year < handoff ? "sna_1993" : "sna_2008";
    if (row.accountingStandard !== expectedStandard) {
      throw new Error(`Canonical GDP accounting-standard handoff is invalid for ${row.year}`);
    }
    // Geostat marks a preliminary year with an asterisk on the year header: the
    // canonical status is the workbook's, never a year written here.
    if (row.status !== sourceStatus.get(`${row.accountingStandard}:${row.year}`)) {
      throw new Error(`Canonical GDP status is invalid for ${row.year}`);
    }
  }
  const preliminary = canonicalFacts.filter((row) => row.status === "preliminary").map((row) => row.year);
  const finalYears = canonicalFacts.filter((row) => row.status !== "preliminary").map((row) => row.year);
  if (preliminary.length > 0 && Math.min(...preliminary) <= Math.max(...finalYears)) {
    throw new Error("Preliminary GDP years must be the newest years");
  }

  const standardsByYear = new Map<number, Set<GdpAccountingStandard>>();
  for (const row of sourceFacts) {
    const standards = standardsByYear.get(row.year) ?? new Set<GdpAccountingStandard>();
    standards.add(row.accountingStandard);
    standardsByYear.set(row.year, standards);
  }
  const overlapYears = [...standardsByYear.entries()]
    .filter(([, standards]) => standards.size === 2)
    .map(([year]) => year)
    .sort((left, right) => left - right);
  const expectedOverlap = Array.from(
    { length: Math.max(0, lastYear.sna_1993 - handoff + 1) },
    (_, index) => handoff + index,
  );
  if (JSON.stringify(overlapYears) !== JSON.stringify(expectedOverlap)) {
    throw new Error(`GDP source overlap must cover ${handoff}–${lastYear.sna_1993} exactly`);
  }
  return overlapYears;
}

export async function prepareNationalGdp({
  write,
  repositoryRoot = REPO_ROOT,
}: {
  write: boolean;
  repositoryRoot?: string;
}): Promise<NationalGdpPreparationResult> {
  const packageDir = path.join(repositoryRoot, ...PACKAGE_PARTS);
  const stagingPath = path.join(repositoryRoot, ...STAGING_PARTS);
  const canonicalPath = path.join(repositoryRoot, ...CANONICAL_PARTS);
  const reportPath = path.join(repositoryRoot, ...REPORT_PARTS);
  const manifestPath = path.join(packageDir, "source-manifest.csv");

  const manifestText = await fs.readFile(manifestPath, "utf8");
  const manifestRows = parse(manifestText, {
    bom: true,
    columns: true,
    skip_empty_lines: true,
    trim: true,
  }) as ManifestRow[];

  if (manifestRows.length !== 2) throw new Error("Expected exactly two national GDP sources");

  const sourceBytes = {} as NationalGdpValidationReport["sourceBytes"];
  const sourceHashes = {} as NationalGdpValidationReport["sourceHashes"];
  const extracted: NationalGdpSourceFact[] = [];

  for (const manifest of manifestRows) {
    const workbookBytes = await fs.readFile(path.join(packageDir, manifest.local_file));
    const hash = createHash("sha256").update(workbookBytes).digest("hex").toUpperCase();
    if (workbookBytes.byteLength !== Number(manifest.bytes) || hash !== manifest.sha256) {
      throw new Error(`Reviewed source mismatch for ${manifest.source_id}`);
    }
    const key = sourceByteKey(manifest.accounting_standard);
    sourceBytes[key] = workbookBytes.byteLength;
    sourceHashes[key] = hash;
    extracted.push(...extractSourceFacts(workbookBytes, manifest));
  }

  const sourceFacts = extracted.sort(
    (left, right) =>
      left.year - right.year || left.accountingStandard.localeCompare(right.accountingStandard),
  );
  const handoff = FIRST_YEAR.sna_2008;
  const reviewedToday = reviewDateToday();
  const canonicalFacts: NationalGdpFact[] = sourceFacts
    .filter((row) =>
      row.year < handoff
        ? row.accountingStandard === "sna_1993"
        : row.accountingStandard === "sna_2008",
    )
    .map((row) => ({
      ...row,
      gdpCurrentPricesGel: row.gdpCurrentPricesMillionGel * 1_000_000,
      transformation: TRANSFORMATION,
      lastReviewedAt: reviewedToday,
    }));
  const overlapYears = validateNationalGdpSeries(sourceFacts, canonicalFacts);

  // The manifest's year columns describe what the workbooks hold, so they follow the files.
  const yearsOf = (standard: GdpAccountingStandard) =>
    sourceFacts.filter((row) => row.accountingStandard === standard).map((row) => row.year);
  const manifestColumns = Object.keys(manifestRows[0] ?? {});
  const refreshedManifest = manifestRows.map((row) => {
    const years = yearsOf(row.accounting_standard);
    return {
      ...row,
      source_year_min: String(years[0]),
      source_year_max: String(years.at(-1)),
      selected_year_min: String(years[0]),
      selected_year_max: String(
        row.accounting_standard === "sna_1993" ? handoff - 1 : years.at(-1),
      ),
    };
  });
  const manifestContent = `${[
    manifestColumns,
    ...refreshedManifest.map((row) =>
      manifestColumns.map((column) => row[column as keyof ManifestRow]),
    ),
  ]
    .map((cells) => cells.map(csvEscape).join(","))
    .join("\n")}\n`;

  const stagingRows = sourceFacts.map((row) => ({
    year: row.year,
    gdp_current_prices_million_gel: row.gdpCurrentPricesMillionGel.toFixed(1),
    accounting_standard: row.accountingStandard,
    status: row.status,
    source_id: row.sourceId,
    source_sheet: row.sourceSheet,
    source_cell: row.sourceCell,
    source_unit: row.sourceUnit,
  }));
  const canonicalHeaders = [
    "year",
    "gdp_current_prices_million_gel",
    "gdp_current_prices_gel",
    "valuation",
    "accounting_standard",
    "status",
    "source_id",
    "source_sheet",
    "source_cell",
    "source_unit",
    "transformation",
    "last_reviewed_at",
  ];
  const previousCanonical = await readPreviousCsv(repositoryRoot, path.join(...CANONICAL_PARTS));
  const newCanonicalCells = canonicalFacts.map((row) => [
    row.year,
    row.gdpCurrentPricesMillionGel.toFixed(1),
    row.gdpCurrentPricesGel,
    "market_prices",
    row.accountingStandard,
    row.status,
    row.sourceId,
    row.sourceSheet,
    row.sourceCell,
    row.sourceUnit,
    row.transformation,
    row.lastReviewedAt,
  ]);
  assertNoOfficialRowRemoved(previousCanonical, canonicalHeaders, newCanonicalCells, ["year"], "The GDP workbooks");
  const canonicalCells = keepReviewDates(previousCanonical, canonicalHeaders, newCanonicalCells, { keyColumns: ["year"] });
  canonicalFacts.forEach((fact, index) => {
    fact.lastReviewedAt = String(canonicalCells[index]!.at(-1));
  });

  const validation: NationalGdpValidationReport = {
    status: "PASS",
    sourceHashesMatch: true,
    sourceBytes,
    sourceHashes,
    sourceFactCount: sourceFacts.length,
    canonicalFactCount: canonicalFacts.length,
    canonicalYearMin: canonicalFacts[0]?.year ?? 0,
    canonicalYearMax: canonicalFacts.at(-1)?.year ?? 0,
    overlapYears,
  };

  const artifacts = [
    {
      filePath: stagingPath,
      content: serializeBomCsv(Object.keys(stagingRows[0] ?? {}), stagingRows),
    },
    {
      filePath: canonicalPath,
      content: serializeBomCsvRows([canonicalHeaders, ...canonicalCells]),
    },
    { filePath: reportPath, content: `${JSON.stringify(validation, null, 2)}\n` },
    { filePath: manifestPath, content: manifestContent },
  ];

  if (write) {
    await Promise.all(
      artifacts.map(async (artifact) => {
        await fs.mkdir(path.dirname(artifact.filePath), { recursive: true });
        await fs.writeFile(artifact.filePath, artifact.content, "utf8");
      }),
    );
  } else {
    await Promise.all(
      artifacts.map((artifact) =>
        assertGeneratedArtifactMatches("national GDP", artifact.filePath, artifact.content),
      ),
    );
  }

  return { sourceFacts, canonicalFacts, validation };
}
