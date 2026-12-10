import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { describe, expect, test } from "vitest";
import * as XLSX from "xlsx";
import { loadDemographyGeography } from "../../../lib/data/demography/geography";
import { writeDemographyArtifacts } from "../../../lib/data/demography/prepareDemography";
import { readPopulation } from "../../../lib/data/demography/readPopulation";
import { loadDemographySources } from "../../../lib/data/demography/sourceFiles";
import { cleanUpTempRoots, copyPreparationInputs, editSource, repositoryRoot, VINTAGE_DIR } from "./helpers";

const FILES = {
  population: "data/imports/demography-population-annual.csv",
  structure: "data/imports/demography-structure-annual.csv",
  vital: "data/imports/demography-vital-annual.csv",
  migration: "data/imports/demography-migration-annual.csv",
  density: "data/imports/demography-density-annual.csv",
  census: "data/imports/demography-census-2024-population.csv",
  fertility: "data/imports/demography-fertility-age-annual.csv",
  midYear: "data/imports/demography-mid-year-annual.csv",
  marriage: "data/imports/demography-marriage-annual.csv",
  breaks: "data/imports/demography-series-breaks.csv",
  report: "data/reports/demography-validation.json",
};
const SHARED = ["series_id", "geography_id", "year"];
const TAIL = ["value", "unit", "estimate_basis", "status", "source_id", "source_locator", "last_reviewed_at"];

const readAll = async (root: string) =>
  Object.fromEntries(await Promise.all(Object.values(FILES).map(async (file) => [file, await fs.readFile(path.join(root, file))] as const)));
const rowsOf = async (root: string, file: string) =>
  parse(await fs.readFile(path.join(root, file), "utf8"), { bom: true, columns: true }) as Array<Record<string, string>>;

describe("preparing the demography files", () => {
  cleanUpTempRoots();

  test("writes the ten canonical files and the report, and a second write is byte-identical", async () => {
    const root = await copyPreparationInputs();
    const report = await writeDemographyArtifacts(true, root);
    const first = await readAll(root);
    await writeDemographyArtifacts(true, root);
    const second = await readAll(root);

    for (const file of Object.values(FILES)) expect(second[file]!.equals(first[file]!), file).toBe(true);
    expect(JSON.parse(first[FILES.report]!.toString("utf8"))).toEqual(report);
    expect(first[FILES.report]!.toString("utf8").endsWith("}\n")).toBe(true);
    await expect(writeDemographyArtifacts(false, root)).resolves.toEqual(report);
  });

  test("writes UTF-8 with a BOM, each family's columns and the reviewed row counts", async () => {
    const root = await copyPreparationInputs();
    await writeDemographyArtifacts(true, root);
    const header = async (file: string) => (await fs.readFile(path.join(root, file), "utf8")).split("\n")[0]!.replace(/^﻿/, "").split(",");

    expect(await header(FILES.population)).toEqual([...SHARED, ...TAIL]);
    expect(await header(FILES.structure)).toEqual([...SHARED, "sex", "age_group", ...TAIL]);
    expect(await header(FILES.vital)).toEqual([...SHARED, ...TAIL]);
    expect(await header(FILES.migration)).toEqual([...SHARED, "sex", "citizenship_id", ...TAIL]);
    expect(await header(FILES.density)).toEqual([...SHARED, ...TAIL]);
    expect(await header(FILES.census)).toEqual([...SHARED, "sex", "age_group", "settlement", ...TAIL]);
    expect(await header(FILES.fertility)).toEqual([...SHARED, "age_group", ...TAIL]);
    expect(await header(FILES.midYear)).toEqual([...SHARED, ...TAIL]);
    expect(await header(FILES.marriage)).toEqual([...SHARED, "sex", ...TAIL]);
    expect(await header(FILES.breaks)).toEqual(["break_id", "applies_to", "reference_date", "reason", "source_note"]);
    for (const file of Object.values(FILES)) expect((await fs.readFile(path.join(root, file))).subarray(0, 3).toString("hex"), file).toBe(file.endsWith(".json") ? "7b0a20" : "efbbbf");
    expect((await rowsOf(root, FILES.population)).length).toBe(923);
    expect((await rowsOf(root, FILES.structure)).length).toBe(1587);
    expect((await rowsOf(root, FILES.vital)).length).toBe(2595);
    expect((await rowsOf(root, FILES.migration)).length).toBe(1274 + 2 * 6 * 3 * 14);
    expect((await rowsOf(root, FILES.density)).length).toBe(13 + 11 * 12);
    expect((await rowsOf(root, FILES.census)).length).toBe(12 * 9 * 18 + 76 * 9);
    expect((await rowsOf(root, FILES.fertility)).length).toBe(7 * 12);
    expect((await rowsOf(root, FILES.midYear)).length).toBe(32 + 75 * 17);
    expect((await rowsOf(root, FILES.marriage)).length).toBe(2 * (32 + 75 * 17) + 6 * 32 + 32);
    const breaks = await rowsOf(root, FILES.breaks);
    expect(breaks).toHaveLength(1);
    expect(breaks[0]).toMatchObject({ break_id: "census_recalculation_2025", reference_date: "2025-01-01" });
    expect(breaks[0]!.applies_to.split(";")).toHaveLength(12);
    expect(breaks[0]!.applies_to.split(";")).toContain("demography.mid_year_population");
    expect(breaks[0]!.applies_to.split(";")).toContain("demography.age_specific_fertility_rate");
    expect(breaks[0]!.applies_to.split(";")).toContain("demography.population_density");
  });

  test("writes no row outside the coverage rules", async () => {
    const root = await copyPreparationInputs();
    await writeDemographyArtifacts(true, root);
    const start = { population: 2004, structure: 2004, vital: 2014, migration: 2012 };

    for (const family of ["population", "structure", "vital", "migration"] as const) {
      for (const row of await rowsOf(root, FILES[family])) {
        const georgia = row.geography_id === "country.georgia";
        expect(Number(row.year), `${family} ${row.series_id} ${row.geography_id}`).toBeGreaterThanOrEqual(georgia ? start[family] : 2015);
        if (family === "structure" || family === "migration") expect(georgia).toBe(true);
      }
    }
    const fertility = await rowsOf(root, FILES.fertility);
    expect(fertility.every((row) => row.geography_id === "country.georgia" && Number(row.year) >= 2014)).toBe(true);
    const census = await rowsOf(root, FILES.census);
    expect(census.every((row) => row.year === "2024" && row.estimate_basis === "census_count")).toBe(true);
    expect(census.filter((row) => row.series_id === "demography.census_population_by_age").every((row) => row.geography_id === "country.georgia" || row.geography_id.startsWith("region."))).toBe(true);
    const densities = await rowsOf(root, FILES.density);
    expect(Math.min(...densities.filter((row) => row.geography_id === "country.georgia").map((row) => Number(row.year)))).toBe(2014);
    expect(Math.min(...densities.filter((row) => row.geography_id !== "country.georgia").map((row) => Number(row.year)))).toBe(2015);
    expect(densities.every((row) => row.geography_id === "country.georgia" || row.geography_id.startsWith("region."))).toBe(true);
    const births = (await rowsOf(root, FILES.vital)).filter((row) => row.series_id === "demography.live_births");
    expect(Math.min(...births.filter((row) => row.geography_id === "country.georgia").map((row) => Number(row.year)))).toBe(2014);
    expect(Math.min(...births.filter((row) => row.geography_id !== "country.georgia").map((row) => Number(row.year)))).toBe(2015);
    for (const family of ["midYear", "marriage"] as const) {
      const rows = await rowsOf(root, FILES[family]);
      expect(Math.min(...rows.filter((row) => row.geography_id === "country.georgia").map((row) => Number(row.year))), family).toBe(1994);
      expect(Math.min(...rows.filter((row) => row.geography_id !== "country.georgia").map((row) => Number(row.year))), family).toBe(2009);
    }
  });

  test("the check fails when a committed file is stale or missing", async () => {
    const root = await copyPreparationInputs();
    await writeDemographyArtifacts(true, root);
    const target = path.join(root, FILES.structure);
    const committed = await fs.readFile(target);
    await fs.writeFile(target, Buffer.concat([committed, Buffer.from("\n")]));

    await expect(writeDemographyArtifacts(false, root)).rejects.toThrow(/stale: data\/imports\/demography-structure-annual\.csv/);
    await fs.rm(path.join(root, FILES.report));
    await fs.writeFile(target, committed);
    await expect(writeDemographyArtifacts(false, root)).rejects.toThrow(/missing: data\/reports\/demography-validation\.json/);
  });

  test("stops, writing nothing, when a served source is not registered", async () => {
    const root = await copyPreparationInputs();
    const registry = path.join(root, "data/sources/source-documents.csv");
    const rows = (await fs.readFile(registry, "utf8")).split("\n");
    await fs.writeFile(registry, rows.filter((row) => !row.startsWith("source.geostat_demography_births,")).join("\n"));

    await expect(writeDemographyArtifacts(true, root)).rejects.toMatchObject({
      condition: "unregistered_source",
      message: expect.stringContaining("source.geostat_demography_births"),
    });
    await expect(fs.access(path.join(root, FILES.population))).rejects.toThrow();
  });

  test("a write never overwrites a changed historical value", async () => {
    const root = await copyPreparationInputs();
    await writeDemographyArtifacts(true, root);
    const target = path.join(root, FILES.vital);
    const text = await fs.readFile(target, "utf8");
    const changed = text.replace(/^(demography\.live_births,country\.georgia,2020,)\d+/m, (_match, prefix: string) => `${prefix}1`);
    expect(changed).not.toBe(text);
    await fs.writeFile(target, changed);

    await expect(writeDemographyArtifacts(true, root)).rejects.toMatchObject({ condition: "revision" });
    expect(await fs.readFile(target, "utf8")).toBe(changed);
  });
});

describe("a new edition needs no code change", () => {
  cleanUpTempRoots();

  /** Table 01 with a column right of its last year: a copy of that year's cells, or only the year heading. */
  function withNextYear(sheet: XLSX.WorkSheet, copyValues: boolean) {
    const range = XLSX.utils.decode_range(sheet["!ref"]!);
    const header = 3; // row 4
    const last = range.e.c;
    expect(sheet[XLSX.utils.encode_cell({ r: header, c: last })].t).toBe("n");
    const year = Number(sheet[XLSX.utils.encode_cell({ r: header, c: last })].v) + 1;
    for (let r = 0; r <= range.e.r; r += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c: last })];
      if (r === header) sheet[XLSX.utils.encode_cell({ r, c: last + 1 })] = { t: "n", v: year };
      else if (copyValues && r > header && cell?.t === "n") sheet[XLSX.utils.encode_cell({ r, c: last + 1 })] = { ...cell };
    }
    sheet["!ref"] = XLSX.utils.encode_range({ s: range.s, e: { r: range.e.r, c: last + 1 } });
    return year;
  }

  test("a population table one year longer is read to its new year, and a year heading with no values is not a year yet", async () => {
    const [sources, geography] = await Promise.all([loadDemographySources(repositoryRoot), loadDemographyGeography(repositoryRoot)]);
    const before = readPopulation(sources, geography);
    const last = Math.max(...before.map((row) => row.year));
    let added = 0;
    const longer = readPopulation(editSource(sources, "source.geostat_municipal_population", (sheet) => { added = withNextYear(sheet, true); }), geography);
    expect(added).toBe(last + 1);
    const next = longer.filter((row) => row.year === added);
    expect(next).toHaveLength(before.filter((row) => row.year === last).length);
    for (const row of next) expect(row.value, row.geographyId).toBe(before.find((other) => other.geographyId === row.geographyId && other.year === last)!.value);
    expect(longer.filter((row) => row.year <= last)).toEqual(before);
    const empty = readPopulation(editSource(sources, "source.geostat_municipal_population", (sheet) => { withNextYear(sheet, false); }), geography);
    expect(empty).toEqual(before);
  });

  test("a rerun keeps every review date; a year the committed files lack takes the run date, and the manifest states it", async () => {
    const root = await copyPreparationInputs();
    for (const file of Object.values(FILES)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.copyFile(path.join(repositoryRoot, file), path.join(root, file));
    }
    const manifest = path.join(root, VINTAGE_DIR, "source-manifest.csv");
    const before = process.env.DATA_REVIEWED_AT;
    try {
      process.env.DATA_REVIEWED_AT = "2027-01-20";
      await writeDemographyArtifacts(false, root); // unchanged data: the committed dates and manifest stand, byte for byte
      // As if the previous edition had ended a year earlier: no births row for the last year, and the manifest said so
      const vital = await rowsOf(root, FILES.vital);
      const last = Math.max(...vital.filter((row) => row.series_id === "demography.live_births").map((row) => Number(row.year)));
      const lines = (await fs.readFile(path.join(root, FILES.vital), "utf8")).split("\n");
      await fs.writeFile(path.join(root, FILES.vital), lines.filter((line) => !line.startsWith("demography.live_births,") || !line.includes(`,${last},`)).join("\n"));
      const stated = await fs.readFile(manifest, "utf8");
      await fs.writeFile(manifest, stated.split("\n").map((line) => (line.includes("09-number-of-live-births") ? line.replace(`,2014,${last},persons,`, `,2014,${last - 1},persons,`) : line)).join("\n"));
      await expect(writeDemographyArtifacts(false, root)).rejects.toThrow(/stale/);

      await writeDemographyArtifacts(true, root);
      const after = await rowsOf(root, FILES.vital);
      const dated = after.filter((row) => row.last_reviewed_at === "2027-01-20");
      expect(dated.length).toBe(vital.filter((row) => row.series_id === "demography.live_births" && Number(row.year) === last).length);
      expect(dated.every((row) => row.series_id === "demography.live_births" && Number(row.year) === last)).toBe(true);
      expect(after.map(({ last_reviewed_at, ...row }) => row)).toEqual(vital.map(({ last_reviewed_at, ...row }) => row));
      expect(after.filter((row) => row.last_reviewed_at !== "2027-01-20")).toEqual(vital.filter((row) => !(row.series_id === "demography.live_births" && Number(row.year) === last)));
      expect(await fs.readFile(manifest, "utf8")).toBe(stated);
    } finally {
      if (before === undefined) delete process.env.DATA_REVIEWED_AT; else process.env.DATA_REVIEWED_AT = before;
    }
  });
});
