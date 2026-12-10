import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Decimal from "decimal.js";
import * as XLSX from "xlsx";
import { afterEach, describe, expect, test } from "vitest";
import { cellText, editWorkbookBytes, appendYear, setCell, type SheetEdit } from "../../helpers/workbookXml";
import {
  buildRegionalEconomyArtifacts,
  prepareRegionalEconomies,
  writeRegionalEconomyArtifacts,
} from "../../../lib/data/regionalEconomies/prepareRegionalEconomies";
import { loadRegionalSourceEvidence } from "../../../lib/data/regionalEconomies/sourceEvidence";
import { REGIONAL_GDP_TOTAL } from "../../../lib/data/regionalEconomies/types";

const repositoryRoot = path.resolve(process.cwd(), "../..");
const D = Decimal.clone({ precision: 50 });

describe("regional economy preparation", () => {
  test("regenerates the complete reviewed regional fact and control sets", async () => {
    const result = await prepareRegionalEconomies(repositoryRoot);

    expect(result.observations).toHaveLength(6_930);
    expect(result.reconciliation).toHaveLength(495);
    expect(result.report.sourceCounts).toEqual({
      regionalTotals: 165,
      regionalSectorAmounts: 3_300,
      reconciliationRows: 495,
    });
    expect(result.report.missingValues).toBe(0);
    expect(result.report.duplicateKeys).toBe(0);
    expect(result.report.allRegionAccountsReconcile).toBe(true);
    expect(result.report.allRegionTotalsReconcileToNational).toBe(true);
    expect(result.report.nationalSectorPublicationDifferences).toHaveLength(7);
  });

  test("retains exact source precision for representative regions, zero and small values", async () => {
    const { observations } = await prepareRegionalEconomies(repositoryRoot);
    const value = (regionId: string, seriesId: string, year: number, measure = "nominal") =>
      observations.find((row) => row.regionId === regionId && row.seriesId === seriesId && row.year === year && row.measure === measure)?.value;

    expect(value("region.imereti", REGIONAL_GDP_TOTAL, 2024)).toBe("7203151022.6438331");
    expect(value("region.imereti", "sector.a", 2024)).toBe("715676721.66770501");
    expect(value("region.imereti", "sector.a", 2024, "share_of_region_gdp")).toBe("9.93560622868940159803");
    expect(value("region.tbilisi", REGIONAL_GDP_TOTAL, 2024)).toBe("49374720708.906709");
    expect(value("region.adjara", REGIONAL_GDP_TOTAL, 2024)).toBe("8634024526.8968592");
    expect(value("region.racha_lechkhumi_kvemo_svaneti", "sector.i", 2010)).toBe("0");
    expect(value("region.racha_lechkhumi_kvemo_svaneti", "sector.t", 2024)).toBe("135181.11270837582");
  });

  test("emits every published amount directly from exact workbook XML text", async () => {
    const evidence = await loadRegionalSourceEvidence(repositoryRoot);
    const { observations } = await prepareRegionalEconomies(repositoryRoot);
    const nominal = new Map(
      observations
        .filter((row) => row.measure === "nominal")
        .map((row) => [`${row.regionId}:${row.seriesId}:${row.year}`, row.value]),
    );

    for (const sheet of evidence.activitySheets) {
      for (const year of sheet.years) {
        expect(nominal.get(`${sheet.regionId}:${REGIONAL_GDP_TOTAL}:${year}`)).toBe(
          new D(evidence.totalSheet.cell(sheet.regionId, year).value).mul(1_000_000).toFixed(),
        );
        for (const activity of sheet.activities) {
          expect(nominal.get(`${sheet.regionId}:${activity.seriesId}:${year}`)).toBe(
            new D(sheet.cell(year, activity.row).value).mul(1_000_000).toFixed(),
          );
        }
      }
    }
  });

  test("fails closed around the seven reviewed national publication differences", async () => {
    const { report } = await prepareRegionalEconomies(repositoryRoot);
    expect(report.nationalSectorPublicationDifferences).toEqual([
      { year: 2020, seriesId: "sector.a", regionalMinusNationalMillionGel: "-45.000000000000721" },
      { year: 2020, seriesId: "sector.c", regionalMinusNationalMillionGel: "-34.999999999999393" },
      { year: 2020, seriesId: "sector.r", regionalMinusNationalMillionGel: "79.999999999999974" },
      { year: 2021, seriesId: "sector.c", regionalMinusNationalMillionGel: "-60.000000000020284" },
      { year: 2021, seriesId: "sector.f", regionalMinusNationalMillionGel: "60.0000000000005447" },
      { year: 2022, seriesId: "sector.k", regionalMinusNationalMillionGel: "-4.9999999999998745" },
      { year: 2022, seriesId: "sector.o", regionalMinusNationalMillionGel: "4.999999999999802" },
    ]);
  });

  test("builds byte-stable BOM CSV and validation artifacts", async () => {
    const result = await prepareRegionalEconomies(repositoryRoot);
    const artifacts = buildRegionalEconomyArtifacts(result);
    const canonical = artifacts.get("data/imports/regional-economies-annual.csv")!;
    const reconciliation = artifacts.get("data/staging/regional-economies-reconciliation.csv")!;
    const report = JSON.parse(artifacts.get("data/reports/regional-economies-validation.json")!.toString("utf8"));

    expect(canonical.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(canonical.toString("utf8").split("\n")[0]).toBe(
      "\ufeffregion_id,series_id,year,measure,value,unit,valuation,price_basis,calculation,status,source_id,source_locator,last_reviewed_at",
    );
    expect(canonical.toString("utf8").trimEnd().split("\n")).toHaveLength(6_931);
    expect(reconciliation.toString("utf8").trimEnd().split("\n")).toHaveLength(496);
    expect(report.sourceCounts.reconciliationRows).toBe(495);
  });
});

// ---- the archived files copied into a temporary root: the recipe on files that change ------------------------------

const manifestPath = "docs/Raw Data/Economy/regional-economies/source-manifest.json";
const OUTPUTS = [
  "data/imports/regional-economies-annual.csv",
  "data/staging/regional-economies-reconciliation.csv",
  "data/reports/regional-economies-validation.json",
];
const temporary: string[] = [];
const originalReviewDate = process.env.DATA_REVIEWED_AT;
afterEach(async () => {
  if (originalReviewDate === undefined) delete process.env.DATA_REVIEWED_AT; else process.env.DATA_REVIEWED_AT = originalReviewDate;
  await Promise.all(temporary.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function copyRoot() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "regional-economies-"));
  temporary.push(dir);
  const manifest = JSON.parse(await fs.readFile(path.join(repositoryRoot, manifestPath), "utf8"));
  for (const relative of [
    manifestPath, "data/taxonomy/municipal-regions.json", "data/taxonomy/economic-sectors.json",
    "data/methodology/source-archives/regional-economies.csv", ...OUTPUTS,
    ...manifest.sources.map((source: { file: string }) => source.file),
  ]) {
    await fs.mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
    await fs.copyFile(path.join(repositoryRoot, relative), path.join(dir, relative));
  }
  return dir;
}

const ROLE_SHEETS: Record<string, number[]> = {
  regional_totals: [1],
  regional_activities: Array.from({ length: 11 }, (_, index) => index + 1),
  national_validation: [1],
};

/** Edits the worksheet XML of one archived workbook in the copy and records its new size and hash in the copy's manifest. */
async function editWorkbook(dir: string, role: string, edit: SheetEdit) {
  const manifestFile = path.join(dir, manifestPath);
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  const entry = manifest.sources.find((source: { role: string }) => source.role === role);
  const bytes = editWorkbookBytes(await fs.readFile(path.join(dir, entry.file)), edit, ROLE_SHEETS[role]);
  await fs.writeFile(path.join(dir, entry.file), bytes);
  Object.assign(entry, { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length });
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
}

const letter = (annual: { column: number }[]) => XLSX.utils.encode_col(annual.at(-1)!.column);

/**
 * Geostat publishes one more year: both regional workbooks gain a column (last year's figures times 1.1) and the national
 * workbook's column for that year is set to the same figures, so the regions still add up to the nation.
 */
async function addRegionalYear(dir: string) {
  await editWorkbook(dir, "regional_totals", appendYear());
  await editWorkbook(dir, "regional_activities", appendYear());
  await editWorkbook(dir, "national_validation", (xml, annual) => {
    const byYear = new Map(annual.map((entry) => [entry.year, XLSX.utils.encode_col(entry.column)]));
    const from = byYear.get(2024)!, to = byYear.get(2025)!;
    for (let row = 3; row <= 26; row++) {
      xml = setCell(xml, `${to}${row}`, `<c r="${to}${row}"><v>${new Decimal(cellText(xml, `${from}${row}`)).mul("1.1").toFixed()}</v></c>`);
    }
    return xml;
  });
}

describe("regional economies recipe on files that change", () => {
  test("regional economies runs on a file with one more year, with no code edit", async () => {
    const before = await prepareRegionalEconomies(repositoryRoot);
    const dir = await copyRoot();
    await addRegionalYear(dir);

    process.env.DATA_REVIEWED_AT = "2027-01-20";
    const after = await prepareRegionalEconomies(dir);

    // 11 regions x (total + 20 activities) x (amount + share) new observations, and 11 x 3 reconciliation rows.
    expect(after.observations).toHaveLength(before.observations.length + 11 * 21 * 2);
    expect(after.reconciliation).toHaveLength(before.reconciliation.length + 11 * 3);
    expect(after.report.coverage).toMatchObject({ firstYear: 2010, lastYear: 2025 });
    expect(after.report.sourceCounts).toMatchObject({ regionalTotals: 176, regionalSectorAmounts: 3_520 });
    const key = (row: { regionId: string; seriesId: string; year: number; measure: string }) => `${row.regionId}|${row.seriesId}|${row.year}|${row.measure}`;
    const earlier = after.observations.filter((row) => row.year <= 2024);
    expect(earlier.map((row) => [key(row), row.value, row.lastReviewedAt])).toEqual(
      before.observations.map((row) => [key(row), row.value, row.lastReviewedAt]),
    );
    const added = after.observations.filter((row) => row.year === 2025);
    expect(added).toHaveLength(462);
    expect(added.every((row) => row.status === "published" && row.lastReviewedAt === "2027-01-20")).toBe(true);
    expect(after.report.reviewedAt).toBe("2027-01-20");
    // The new year is held to the same reconciliation as every other.
    await expect(writeRegionalEconomyArtifacts(true, dir)).resolves.toMatchObject({ coverage: { lastYear: 2025 } });
    await expect(writeRegionalEconomyArtifacts(false, dir)).resolves.toBeDefined();
  });

  test("regional economies re-run on unchanged files is byte-identical", async () => {
    const dir = await copyRoot();
    const read = () => Promise.all(OUTPUTS.map((file) => fs.readFile(path.join(dir, file), "utf8")));
    process.env.DATA_REVIEWED_AT = "2027-01-20";
    await writeRegionalEconomyArtifacts(true, dir);
    const first = await read();
    process.env.DATA_REVIEWED_AT = "2027-03-05";
    await writeRegionalEconomyArtifacts(true, dir);
    expect(await read()).toEqual(first);
    // ... and equal to what is committed, so the recipe has been run on the archived files.
    expect(first).toEqual(await Promise.all(OUTPUTS.map((file) => fs.readFile(path.join(repositoryRoot, file), "utf8"))));
  });

  test("moves the review date of a revised year only", async () => {
    const dir = await copyRoot();
    const before = await prepareRegionalEconomies(dir);
    // Geostat revises Tbilisi's 2024 sectors A and B by one million GEL in opposite directions, in the regional and the
    // national workbook alike, so every total and every regional/national comparison still holds.
    const move = (rows: [number, number][]): SheetEdit => (xml, annual) => {
      const column = XLSX.utils.encode_col(annual.find((entry) => entry.year === 2024)!.column);
      for (const [row, by] of rows) {
        xml = setCell(xml, `${column}${row}`, `<c r="${column}${row}"><v>${new Decimal(cellText(xml, `${column}${row}`)).plus(by).toFixed()}</v></c>`);
      }
      return xml;
    };
    const manifest = JSON.parse(await fs.readFile(path.join(dir, manifestPath), "utf8"));
    const activities = manifest.sources.find((source: { role: string }) => source.role === "regional_activities");
    const tbilisi = editWorkbookBytes(await fs.readFile(path.join(dir, activities.file)), move([[3, 1], [4, -1]]), [1]);
    await fs.writeFile(path.join(dir, activities.file), tbilisi);
    Object.assign(activities, { sha256: createHash("sha256").update(tbilisi).digest("hex"), bytes: tbilisi.length });
    await fs.writeFile(path.join(dir, manifestPath), JSON.stringify(manifest));
    await editWorkbook(dir, "national_validation", move([[3, 1], [4, -1]]));

    process.env.DATA_REVIEWED_AT = "2027-01-20";
    const after = await prepareRegionalEconomies(dir);
    const moved = after.observations.filter((row, index) => row.lastReviewedAt !== before.observations[index].lastReviewedAt);
    expect(moved.map((row) => `${row.regionId}|${row.seriesId}|${row.year}|${row.measure}`).sort()).toEqual([
      "region.tbilisi|sector.a|2024|nominal", "region.tbilisi|sector.a|2024|share_of_region_gdp",
      "region.tbilisi|sector.b|2024|nominal", "region.tbilisi|sector.b|2024|share_of_region_gdp",
    ]);
    expect(moved.every((row) => row.lastReviewedAt === "2027-01-20")).toBe(true);
  });

  test("a year the review did not list must reconcile to the national sector figures", async () => {
    const dir = await copyRoot();
    await editWorkbook(dir, "national_validation", (xml, annual) => {
      const column = XLSX.utils.encode_col(annual.find((entry) => entry.year === 2024)!.column);
      return setCell(xml, `${column}3`, `<c r="${column}3"><v>${new Decimal(cellText(xml, `${column}3`)).plus(1).toFixed()}</v></c>`);
    });
    await expect(prepareRegionalEconomies(dir)).rejects.toThrow(/unreviewed year: 2024 sector\.a/);
  });

  test("a reviewed year must keep exactly its reviewed differences", async () => {
    const dir = await copyRoot();
    await editWorkbook(dir, "national_validation", (xml, annual) => {
      const column = XLSX.utils.encode_col(annual.find((entry) => entry.year === 2020)!.column);
      return setCell(xml, `${column}5`, `<c r="${column}5"><v>${new Decimal(cellText(xml, `${column}5`)).plus(1).toFixed()}</v></c>`);
    });
    await expect(prepareRegionalEconomies(dir)).rejects.toThrow(/differences changed/);
  });

  test("stops and names the observation when the new files no longer carry a year the CSV has", async () => {
    const dir = await copyRoot();
    const drop: SheetEdit = (xml, annual) => setCell(xml, `${letter(annual)}2`, `<c r="${letter(annual)}2" t="inlineStr"><is><t>I 99</t></is></c>`);
    await editWorkbook(dir, "regional_totals", drop);
    await editWorkbook(dir, "regional_activities", drop);
    await expect(prepareRegionalEconomies(dir)).rejects.toThrow(/no official row is removed/);
  });

  test("rejects sheets that carry different release dates", async () => {
    const dir = await copyRoot();
    const manifest = JSON.parse(await fs.readFile(path.join(dir, manifestPath), "utf8"));
    const activities = manifest.sources.find((source: { role: string }) => source.role === "regional_activities");
    // B28 holds "Last update: DD.MM.YYYY" on the Tbilisi sheet.
    const edited = editWorkbookBytes(await fs.readFile(path.join(dir, activities.file)), (xml) => setCell(xml, "B28", `<c r="B28" t="inlineStr"><is><t>Last update: 01.01.2026</t></is></c>`), [1]);
    await fs.writeFile(path.join(dir, activities.file), edited);
    Object.assign(activities, { sha256: createHash("sha256").update(edited).digest("hex"), bytes: edited.length });
    await fs.writeFile(path.join(dir, manifestPath), JSON.stringify(manifest));
    await expect(prepareRegionalEconomies(dir)).rejects.toThrow(/one release date/);
  });
});
