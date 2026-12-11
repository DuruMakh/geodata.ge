import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { describe, expect, test } from "vitest";
import type { BreakRow } from "../../../lib/data/demography/breaks";
import { assertCrimeParity, loadCrimeBreaks, loadCrimeFacts, loadServedCrimeData, toClientCrimeFact } from "../../../lib/data/crime/importCrime";
import { crimeMirrorCreateRows, loadCrimeFactsFromMirror } from "../../../lib/db/mirrorRows";
import type { Prisma } from "../../../lib/generated/prisma/client";
import { CRIME_INDICATORS, CRIME_PUBLIC_SOURCES, CRIME_RESEARCH_DIRECTORY, CRIME_SOURCES, CRIME_UNITS, crimeFactKey, crimeSourceDocumentId, type CrimeFact, type CrimeSeriesBreak } from "../../../lib/data/crime/types";
import { CRIME_CSV_HEADERS, prepareCrimeData } from "../../../lib/data/crime/prepareCrime";
import { expectedCrimeKeys, validateCrimeFacts } from "../../../lib/data/crime/validation";

const root = path.resolve(process.cwd(), "../..");
const research = path.join(root, CRIME_RESEARCH_DIRECTORY);
const records = (file: string) => parse(fs.readFileSync(file), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
const loadFacts = (): CrimeFact[] =>
  records(path.join(root, "data/imports/crime-annual.csv")).map(row => ({
    year: Number(row.year), indicatorId: row.indicator_id as CrimeFact["indicatorId"], value: row.value, publishedValue: row.published_value,
    unit: row.unit as CrimeFact["unit"], basis: row.basis as "actual", valueStatus: row.value_status as "official", sourceId: row.source_id,
    sourceSheet: row.source_sheet, sourceCell: row.source_cell, lastReviewedAt: row.last_reviewed_at,
  }));
const find = (facts: readonly CrimeFact[], indicatorId: string, year: number) => facts.find(f => f.indicatorId === indicatorId && f.year === year)!;
/** Changes a value and keeps its published text consistent, so only a cross-check can notice. */
const setValue = (fact: CrimeFact, value: string) => Object.assign(fact, { value, publishedValue: value });
const plusOne = (fact: CrimeFact) => setValue(fact, String(Number(fact.value) + 1));

test("the canonical file carries the package's observations and prepare check passes", async () => {
  const report = JSON.parse(fs.readFileSync(path.join(research, "validation-report.json"), "utf8")) as { primary_observation_count: number };
  const facts = loadFacts();
  expect(report.primary_observation_count).toBeGreaterThanOrEqual(1262); // the 2025 edition; a new year only adds rows
  expect(facts).toHaveLength(report.primary_observation_count);
  expect(expectedCrimeKeys(root).size).toBe(facts.length);
  expect(new Set(facts.map(f => f.indicatorId))).toEqual(new Set(CRIME_INDICATORS));
  expect(new Set(facts.map(f => f.unit))).toEqual(new Set(CRIME_UNITS));
  expect(new Set(facts.map(f => f.sourceId))).toEqual(new Set(CRIME_SOURCES));
  expect(CRIME_SOURCES.every(id => CRIME_PUBLIC_SOURCES.includes(id))).toBe(true);
  expect(CRIME_PUBLIC_SOURCES).toHaveLength(22);
  expect(new Set(facts.map(crimeFactKey)).size).toBe(facts.length);
  expect(Math.max(...facts.map(f => f.year))).toBeGreaterThanOrEqual(2025);
  expect(() => validateCrimeFacts(facts, root)).not.toThrow();
  await expect(prepareCrimeData(root, "check")).resolves.toBeUndefined();
});

test("every row is the package row, plus the review date", () => {
  const canonical = records(path.join(root, "data/imports/crime-annual.csv"));
  const original = records(path.join(research, "crime-annual.csv"));
  expect(Object.keys(canonical[0])).toEqual(CRIME_CSV_HEADERS);
  expect(canonical.map(({ last_reviewed_at, ...row }) => row)).toEqual(original);
  expect(canonical.every(row => /^\d{4}-\d{2}-\d{2}$/.test(row.last_reviewed_at) && row.last_reviewed_at >= "2026-10-16")).toBe(true);
  expect(fs.readFileSync(path.join(root, "data/imports/crime-annual.csv")).subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
});

test("the series breaks are the package's two counting changes, copied as is", () => {
  const copy = path.join(root, "data/imports/crime-series-breaks.csv");
  expect(fs.readFileSync(copy)).toEqual(fs.readFileSync(path.join(research, "crime-series-breaks.csv")));
  const breaks: CrimeSeriesBreak[] = records(copy).map((row): BreakRow => ({ breakId: row.break_id, appliesTo: row.applies_to.split(";"), referenceDate: row.reference_date, reason: row.reason, sourceNote: row.source_note }));
  expect(breaks.map(b => b.breakId)).toEqual(["registration_2018", "drunk_driving_coverage_2025"]);
  expect(breaks[0].appliesTo).toHaveLength(12);
  expect(breaks[1].appliesTo).toEqual(["crime.road.accidents_drunk"]);
  expect(breaks.every(b => b.appliesTo.every(id => (CRIME_INDICATORS as readonly string[]).includes(id)))).toBe(true);
});

test.each([
  ["an altered published value", (facts: CrimeFact[]) => { facts[0].publishedValue = "1"; }, /published value/],
  ["a duplicate observation", (facts: CrimeFact[]) => { facts.push({ ...facts[0] }); }, /Duplicate/],
  ["a missing observation", (facts: CrimeFact[]) => { facts.pop(); }, /Incomplete/],
  ["a 2014 recorded-crimes row", (facts: CrimeFact[]) => { facts.push({ ...find(facts, "crime.recorded.total", 2015), year: 2014 }); }, /outside the approved coverage/],
  ["a 2013 victims row", (facts: CrimeFact[]) => { facts.push({ ...find(facts, "crime.victims.total", 2011), year: 2013 }); }, /outside the approved coverage/],
  ["a 2009 pretrial prison row", (facts: CrimeFact[]) => { facts.push({ ...find(facts, "crime.prison.pretrial", 2010), year: 2009 }); }, /outside the approved coverage/],
  ["a 2002 drunk-driving row", (facts: CrimeFact[]) => { facts.push({ ...find(facts, "crime.road.accidents_drunk", 2003), year: 2002 }); }, /outside the approved coverage/],
  ["a 2026 row", (facts: CrimeFact[]) => { facts.push({ ...find(facts, "crime.recorded.total", 2025), year: 2026 }); }, /outside the approved coverage/],
  ["an unknown indicator", (facts: CrimeFact[]) => { facts.push({ ...facts[0], indicatorId: "crime.recorded.unknown" as CrimeFact["indicatorId"] }); }, /Invalid crime identity/],
  ["convicted types that do not add up", (facts: CrimeFact[]) => { plusOne(find(facts, "crime.convicted.type_theft", 2025)); }, /convicts by type do not add up/i],
  ["convicted ages that do not add up", (facts: CrimeFact[]) => { plusOne(find(facts, "crime.convicted.age_30_49", 2001)); }, /convicts by age do not add up/i],
  ["convicted sexes that do not add up", (facts: CrimeFact[]) => { plusOne(find(facts, "crime.convicted.sex_men", 2010)); }, /convicts by sex do not add up/i],
  ["convicted sentences that do not add up", (facts: CrimeFact[]) => { plusOne(find(facts, "crime.convicted.sentence_fine", 2025)); }, /convicts by sentence do not add up/i],
  ["recorded groups that do not add up", (facts: CrimeFact[]) => { plusOne(find(facts, "crime.recorded.property", 2018)); }, /recorded crime groups do not add up/i],
  ["prison sexes that do not add up", (facts: CrimeFact[]) => { plusOne(find(facts, "crime.prison.women", 2001)); }, /women and men do not add up/],
  ["prison ages that do not add up", (facts: CrimeFact[]) => { plusOne(find(facts, "crime.prison.juveniles", 2025)); }, /adults and juveniles do not add up/],
  ["prison convicted and defendants that do not add up", (facts: CrimeFact[]) => { plusOne(find(facts, "crime.prison.pretrial", 2010)); }, /convicted and defendants do not add up/],
  ["victims by citizenship that do not add up", (facts: CrimeFact[]) => { plusOne(find(facts, "crime.victims.citizenship_foreign", 2025)); }, /victims by citizenship do not add up/i],
  ["an altered anchor value", (facts: CrimeFact[]) => { plusOne(find(facts, "crime.road.killed", 2025)); }, /anchor/],
  ["a calculated status", (facts: CrimeFact[]) => { (facts[0] as { valueStatus: string }).valueStatus = "calculated"; }, /source contract/],
  ["a planned basis", (facts: CrimeFact[]) => { (facts[0] as { basis: string }).basis = "planned"; }, /source contract/],
  ["a wrong unit", (facts: CrimeFact[]) => { facts[0].unit = "persons"; }, /source contract/],
  ["a wrong source", (facts: CrimeFact[]) => { find(facts, "crime.victims.total", 2025).sourceId = "geostat_crime_road"; }, /source contract/],
  ["a fraction", (facts: CrimeFact[]) => { setValue(find(facts, "crime.road.killed", 2020), "10.5"); }, /Invalid crime value/],
  ["a negative value", (facts: CrimeFact[]) => { setValue(find(facts, "crime.road.killed", 2020), "-1"); }, /Invalid crime value/],
  ["a placeholder value", (facts: CrimeFact[]) => { setValue(find(facts, "crime.road.killed", 2020), "..."); }, /Invalid crime value/],
] as const)("validation rejects %s", (_, mutate, error) => {
  const facts = loadFacts().map(f => ({ ...f }));
  mutate(facts);
  expect(() => validateCrimeFacts(facts, root)).toThrow(error);
});

test("a real zero is a value, and a gap is no row", () => {
  const facts = loadFacts();
  expect(facts.filter(f => f.value === "0").length).toBeGreaterThan(0);
  expect(facts.some(f => f.indicatorId === "crime.victims.total" && f.year >= 2012 && f.year <= 2014)).toBe(false);
  expect(facts.some(f => f.indicatorId === "crime.road.accidents_drunk" && f.year === 2002)).toBe(false);
  expect(() => validateCrimeFacts(facts, root)).not.toThrow();
});

describe("loading and parity", () => {
  test("loadCrimeFacts serves the canonical rows and rejects a file that no longer matches its acceptance fingerprint", async () => {
    const count = loadFacts().length;
    await expect(loadCrimeFacts()).resolves.toHaveLength(count);
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "crime-"));
    try {
      for (const relative of ["data/imports/crime-annual.csv", "data/reports/crime-validation.json", path.join(CRIME_RESEARCH_DIRECTORY, "coverage.csv")]) {
        fs.mkdirSync(path.dirname(path.join(copy, relative)), { recursive: true });
        fs.copyFileSync(path.join(root, relative), path.join(copy, relative));
      }
      await expect(loadCrimeFacts(copy)).resolves.toHaveLength(count);
      fs.appendFileSync(path.join(copy, "data/imports/crime-annual.csv"), "\n");
      await expect(loadCrimeFacts(copy)).rejects.toThrow(/fingerprint/);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });

  test("the breaks load from the CSV only, as the package's two registers", async () => {
    const breaks = await loadCrimeBreaks();
    expect(breaks.map(b => b.breakId)).toEqual(["registration_2018", "drunk_driving_coverage_2025"]);
    expect(breaks[0].appliesTo).toHaveLength(12);
    expect(await loadServedCrimeData()).toMatchObject({ facts: expect.any(Array), breaks });
  });

  test("parity accepts equal decimals written differently and rejects a changed or missing value", async () => {
    const facts = await loadCrimeFacts();
    expect(() => assertCrimeParity(facts, facts.map(f => ({ ...f })))).not.toThrow();
    // A stored value written as "22767.0" is the same figure as "22767".
    const padded = facts.map(f => ({ ...f }));
    const convicts = find(padded, "crime.convicted.total", 2025);
    expect(convicts.value).toBe("22767");
    convicts.value = "22767.0";
    expect(() => assertCrimeParity(facts, padded)).not.toThrow();
    expect(new Decimal("22767").eq("22767.0")).toBe(true);
    const changed = facts.map(f => ({ ...f }));
    plusOne(find(changed, "crime.prison.total", 2025));
    expect(() => assertCrimeParity(facts, changed)).toThrow();
    expect(() => assertCrimeParity(facts, facts.slice(1))).toThrow();
  });

  test("client facts carry the published whole count and nothing internal", async () => {
    const facts = await loadCrimeFacts();
    expect(toClientCrimeFact(find(facts, "crime.prison.total", 2025))).toEqual({
      year: 2025, indicatorId: "crime.prison.total", sourceId: "geostat_crime_prison", unit: "persons", value: 11153,
    });
    expect(facts.every(f => toClientCrimeFact(f).value === Number(f.publishedValue))).toBe(true);
    expect(Object.keys(toClientCrimeFact(facts[0])).sort()).toEqual(["indicatorId", "sourceId", "unit", "value", "year"]);
  });

  test("the database mirror round-trips exact decimals and source relations", async () => {
    const facts = await loadCrimeFacts();
    const rows = crimeMirrorCreateRows(facts, "crime-run-1").map(row => ({ ...row, value: new Decimal(row.value as string), publishedValue: new Decimal(row.publishedValue as string) }));
    const db = (list: typeof rows) => ({ crimeFact: { findMany: async () => list } }) as unknown as Pick<Prisma.TransactionClient, "crimeFact">;
    const mirror = await loadCrimeFactsFromMirror(db(rows));
    expect(() => assertCrimeParity(facts, mirror)).not.toThrow();
    expect(rows[0].importRunId).toBe("crime-run-1");
    expect(rows.every(row => row.sourceDocumentId === crimeSourceDocumentId(row.sourceId))).toBe(true);
    expect(rows.every(row => !("areaId" in row))).toBe(true);
    await expect(loadCrimeFactsFromMirror(db([{ ...rows[0], sourceDocumentId: "source.other" }]))).rejects.toThrow(/source relation/);
  });
});

test("every public source has one source-document row with a Georgian title and the local file", () => {
  const documents = new Map(records(path.join(root, "data/sources/source-documents.csv")).map(row => [row.source_id, row]));
  const manifest = records(path.join(research, "source-manifest.csv"));
  expect(new Set(manifest.map(row => row.source_id))).toEqual(new Set(CRIME_PUBLIC_SOURCES));
  expect(manifest).toHaveLength(CRIME_PUBLIC_SOURCES.length);
  for (const row of manifest) {
    const document = documents.get(crimeSourceDocumentId(row.source_id));
    expect(document, row.source_id).toBeDefined();
    expect(document!.source_name, row.source_id).toMatch(/^[^A-Za-z]*[ა-ჿ]/);
    expect(document!.source_url_or_file).toBe(`${CRIME_RESEARCH_DIRECTORY}/${row.local_file}`);
    expect(document!.last_reviewed_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }
  // The Unified Report PDF is linked from the methodology page, not archived or registered here.
  expect([...documents.keys()].filter(id => id.startsWith("source.geostat_crime_"))).toHaveLength(CRIME_PUBLIC_SOURCES.length);
});

describe("a new edition needs no code change", () => {
  /** A copy of the files the promoter reads, in a temporary repository root. */
  function copyRoot(): string {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "crime-edition-"));
    fs.cpSync(research, path.join(copy, CRIME_RESEARCH_DIRECTORY), { recursive: true });
    for (const relative of ["data/imports/crime-annual.csv", "data/imports/crime-series-breaks.csv", "data/reports/crime-validation.json"]) {
      fs.mkdirSync(path.dirname(path.join(copy, relative)), { recursive: true });
      fs.copyFileSync(path.join(root, relative), path.join(copy, relative));
    }
    return copy;
  }

  test("a year more in the package's coverage is accepted, and only then", () => {
    const copy = copyRoot();
    try {
      const facts = loadFacts();
      const last = Math.max(...facts.map(f => f.year));
      const next = facts.filter(f => f.year === last).map(f => ({ ...f, year: last + 1 }));
      expect(() => validateCrimeFacts([...facts, ...next], copy)).toThrow(/outside the approved coverage/);
      const coverage = path.join(copy, CRIME_RESEARCH_DIRECTORY, "coverage.csv");
      fs.writeFileSync(coverage, fs.readFileSync(coverage, "utf8").replace(new RegExp(`,${last},(\\d+),`, "g"), (_, n: string) => `,${last + 1},${Number(n) + 1},`));
      expect(() => validateCrimeFacts([...facts, ...next], copy)).not.toThrow();
      expect(() => validateCrimeFacts(facts, copy)).toThrow(/Incomplete crime coverage/);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });

  test("a rerun keeps every review date, and a changed row alone takes the run date", async () => {
    const copy = copyRoot();
    const before = process.env.DATA_REVIEWED_AT;
    try {
      process.env.DATA_REVIEWED_AT = "2027-01-20";
      await prepareCrimeData(copy, "check"); // unchanged data: the committed dates stand, byte for byte
      const canonical = path.join(copy, "data/imports/crime-annual.csv");
      const rows = records(canonical);
      // As if the previous edition had printed another value for one row
      const changed = rows.findIndex(row => row.indicator_id === "crime.road.killed" && row.year === "2025");
      const lines = fs.readFileSync(canonical, "utf8").split("\n");
      lines[changed + 1] = lines[changed + 1].replace(/^2025,crime\.road\.killed,\d+,\d+,/, "2025,crime.road.killed,1,1,");
      fs.writeFileSync(canonical, lines.join("\n"));
      await prepareCrimeData(copy, "write");
      const after = records(canonical);
      expect(after.filter(row => row.last_reviewed_at === "2027-01-20").map(row => `${row.indicator_id}:${row.year}`)).toEqual(["crime.road.killed:2025"]);
      expect(after.filter((_, i) => i !== changed)).toEqual(rows.filter((_, i) => i !== changed));
      const report = JSON.parse(fs.readFileSync(path.join(copy, "data/reports/crime-validation.json"), "utf8")) as { reviewedAt: string };
      expect(report.reviewedAt).toBe("2027-01-20");
    } finally {
      if (before === undefined) delete process.env.DATA_REVIEWED_AT; else process.env.DATA_REVIEWED_AT = before;
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });
});
