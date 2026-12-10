import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { serializeBomCsvRows } from "../csvEscape";
import { keepReviewDates } from "../reviewDates";
import { loadReviewedAnomalies } from "./anomalies";
import { buildBreakRegister } from "./breaks";
import { parseCanonicalDemographyRows } from "./canonicalRows";
import { loadCitizenships } from "./citizenship";
import { groupMigrationByCitizenship, loadCitizenshipGroups } from "./citizenshipGroups";
import { loadDensityRows } from "./densityRows";
import { loadDemographyGeography } from "./geography";
import { readCensusAge } from "./readCensusAge";
import { readDensity } from "./readDensity";
import { readFertilityByAge } from "./readFertilityAge";
import { readMarriage } from "./readMarriage";
import { readMigration } from "./readMigration";
import { readAgeStructure, readPopulation } from "./readPopulation";
import { readVitalEvents } from "./readVital";
import { FAMILIES } from "./series";
import { DEMOGRAPHY_RAW_ROOT, loadDemographySources, withServedYears } from "./sourceFiles";
import { DemographyStopError } from "./stops";
import type { DemographyObservation } from "./types";
import { validateDemography } from "./validation";

/** The canonical file of each family and the dimension columns it adds to the shared ones. */
const FILES = [
  { family: "population", file: "data/imports/demography-population-annual.csv", dimensions: [] },
  { family: "structure", file: "data/imports/demography-structure-annual.csv", dimensions: ["sex", "age_group"] },
  { family: "vital", file: "data/imports/demography-vital-annual.csv", dimensions: [] },
  { family: "migration", file: "data/imports/demography-migration-annual.csv", dimensions: ["sex", "citizenship_id"] },
  { family: "density", file: "data/imports/demography-density-annual.csv", dimensions: [] },
  { family: "census", file: "data/imports/demography-census-2024-population.csv", dimensions: ["sex", "age_group", "settlement"] },
  { family: "fertility", file: "data/imports/demography-fertility-age-annual.csv", dimensions: ["age_group"] },
  { family: "midYear", file: "data/imports/demography-mid-year-annual.csv", dimensions: [] },
  { family: "marriage", file: "data/imports/demography-marriage-annual.csv", dimensions: ["sex"] },
] as const;
const BREAKS_FILE = "data/imports/demography-series-breaks.csv";
const REPORT_FILE = "data/reports/demography-validation.json";

const DIMENSION: Record<(typeof FILES)[number]["dimensions"][number], (row: DemographyObservation) => string> = {
  sex: (row) => row.sex ?? "",
  age_group: (row) => row.ageGroup ?? "",
  citizenship_id: (row) => row.citizenshipId ?? "",
  settlement: (row) => row.settlement ?? "",
};

/** The committed canonical files by path, whose rows a refresh may add to but never change. Empty on a first build. */
async function loadPreviousFiles(repositoryRoot: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const { file } of FILES) {
    try {
      files.set(file, await fs.readFile(path.join(repositoryRoot, file), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return files;
}

/** Every source the canonical files cite must be a registered source, or no reader could trace a number to its document. */
async function checkSourcesRegistered(repositoryRoot: string, observations: readonly DemographyObservation[]): Promise<void> {
  const text = await fs.readFile(path.join(repositoryRoot, "data/sources/source-documents.csv"), "utf8");
  const registered = new Set((parse(text, { bom: true, columns: true, skip_empty_lines: true }) as Array<{ source_id: string }>).map((row) => row.source_id));
  const missing = [...new Set(observations.map((row) => row.sourceId))].filter((sourceId) => !registered.has(sourceId));
  if (missing.length > 0) {
    throw new DemographyStopError("unregistered_source", `Served sources are not registered in data/sources/source-documents.csv: ${missing.join(", ")}`);
  }
}

/** Reads every family from the archive and validates the whole. Throws a named stop before anything is written. */
export async function prepareDemography(repositoryRoot: string) {
  const [sources, geography, anomalies, citizenships, previousFiles] = await Promise.all([
    loadDemographySources(repositoryRoot),
    loadDemographyGeography(repositoryRoot),
    loadReviewedAnomalies(repositoryRoot),
    loadCitizenships(repositoryRoot),
    loadPreviousFiles(repositoryRoot),
  ]);
  const previous = previousFiles.size > 0 ? [...previousFiles].flatMap(([file, text]) => parseCanonicalDemographyRows(text, file)) : undefined;
  const [density, groups] = await Promise.all([
    loadDensityRows(repositoryRoot, geography.regions.map((region) => region.id)),
    loadCitizenshipGroups(repositoryRoot, citizenships),
  ]);
  const migration = readMigration(sources, citizenships);
  const observations = [
    ...readPopulation(sources, geography),
    ...readAgeStructure(sources),
    ...readVitalEvents(sources, geography, anomalies),
    ...migration,
    ...groupMigrationByCitizenship(migration, groups),
    ...readDensity(sources, density),
    ...readCensusAge(sources, geography),
    ...readFertilityByAge(sources),
    ...readMarriage(sources, geography, anomalies),
  ];
  await checkSourcesRegistered(repositoryRoot, observations);
  // The manifest states each canonical input's served years; they are the years read, so a new year needs no hand edit.
  const served = new Map<string, { min: number; max: number }>();
  for (const row of observations) {
    const years = served.get(row.sourceId);
    served.set(row.sourceId, { min: Math.min(row.year, years?.min ?? row.year), max: Math.max(row.year, years?.max ?? row.year) });
  }
  const manifestFile = path.posix.join(DEMOGRAPHY_RAW_ROOT, sources.vintage, "source-manifest.csv");
  const manifest = withServedYears(await fs.readFile(path.join(repositoryRoot, manifestFile), "utf8"), served);
  const stated = sources.rows.map((row) => {
    const years = row.role === "canonical_input" ? served.get(row.sourceId) : undefined;
    return years ? { ...row, servedYearMin: years.min, servedYearMax: years.max } : row;
  });
  const report = validateDemography({ observations, sources: { ...sources, rows: stated }, geography, density, anomalies, previous });
  return { observations, report, breaks: buildBreakRegister(), previousFiles, manifest: { file: manifestFile, text: manifest } };
}

export function buildDemographyArtifacts(result: Awaited<ReturnType<typeof prepareDemography>>) {
  const artifacts = new Map<string, Buffer>();
  for (const { family, file, dimensions } of FILES) {
    const seriesIds: readonly string[] = FAMILIES[family];
    const headers = ["series_id", "geography_id", "year", ...dimensions, "value", "unit", "estimate_basis", "status", "source_id", "source_locator", "last_reviewed_at"];
    const rows = result.observations
      .filter((row) => seriesIds.includes(row.seriesId))
      .map((row): Array<string | number> => [
        row.seriesId,
        row.geographyId,
        row.year,
        ...dimensions.map((dimension) => DIMENSION[dimension](row)),
        row.value,
        row.unit,
        row.estimateBasis,
        row.status,
        row.sourceId,
        row.sourceLocator,
        row.lastReviewedAt,
      ]);
    // A row keeps its review date until its data changes; a new row (a year Geostat added) carries the run date.
    const kept = keepReviewDates(result.previousFiles.get(file) ?? null, headers, rows, { keyColumns: ["series_id", "geography_id", "year", ...dimensions] });
    artifacts.set(file, Buffer.from(serializeBomCsvRows([headers, ...kept]), "utf8"));
  }
  const breaks = serializeBomCsvRows([
    ["break_id", "applies_to", "reference_date", "reason", "source_note"],
    ...result.breaks.map((row) => [row.breakId, row.appliesTo.join(";"), row.referenceDate, row.reason, row.sourceNote]),
  ]);
  artifacts.set(BREAKS_FILE, Buffer.from(breaks, "utf8"));
  artifacts.set(REPORT_FILE, Buffer.from(`${JSON.stringify(result.report, null, 2)}\n`, "utf8"));
  artifacts.set(result.manifest.file, Buffer.from(result.manifest.text, "utf8"));
  return artifacts;
}

export async function writeDemographyArtifacts(write: boolean, repositoryRoot = path.resolve(process.cwd(), "../..")) {
  const result = await prepareDemography(repositoryRoot);
  const artifacts = buildDemographyArtifacts(result);
  for (const [relativePath, expected] of artifacts) {
    const target = path.join(repositoryRoot, relativePath);
    if (write) {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, expected);
      continue;
    }
    let actual: Buffer;
    try {
      actual = await fs.readFile(target);
    } catch {
      throw new Error(`Generated demography artifact is missing: ${relativePath}`);
    }
    if (!actual.equals(expected)) throw new Error(`Generated demography artifact is stale: ${relativePath}`);
  }
  return result.report;
}
