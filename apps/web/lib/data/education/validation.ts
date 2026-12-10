import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import {
  EDUCATION_GEORGIA, EDUCATION_HE_GROUPS, EDUCATION_INDICATORS, EDUCATION_MUNICIPALITIES, EDUCATION_OWNERSHIP_GROUPS,
  EDUCATION_REGIONS, EDUCATION_RESEARCH_DIRECTORY, EDUCATION_SOURCES, EDUCATION_UNITS, EDUCATION_VET_FIELDS, educationFactKey, type EducationFact, type EducationMeasure,
} from "./types";

const D = Decimal.clone({ precision: 50, rounding: Decimal.ROUND_HALF_UP });
const range = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i);
/**
 * School years are stored as their start year. Each table serves its own span: from its first year to the last year the
 * research package read in that table's heading (its `coverage.csv`), so a year Geostat adds needs no code edit.
 */
const FIRST_YEAR = {
  national: 2000, teachersNational: 2006, municipalSchools: 2005, municipalPupils: 2005, municipalTeachers: 2016, kindergartens: 2017,
  he_students: 2011, he_admitted: 2011, he_graduates: 2010, vocational: 2013,
} as const;
type Table = keyof typeof FIRST_YEAR;
const VET_CURRENT_ONLY_FROM = 2023;
/** A vocational field's active span: Geostat prints 0 outside it and those cells produce no row. A current field (null) runs to the table's last year. */
const VET_SPANS: Record<string, readonly [number, number | null]> = {
  field_agriculture_vet: [2019, null], field_arts_humanities: [2019, null], field_business_law: [2019, null], field_education: [2016, null],
  field_engineering: [2019, null], field_health_welfare: [2019, null], field_ict: [2019, null], field_services: [2019, null],
  field_social_journalism: [2020, null],
  old_agricultural_sciences: [2013, 2022], old_business_administration: [2013, 2022], old_engineering: [2013, 2022], old_natural_sciences: [2013, 2019],
  old_inter_directional: [2013, 2022], old_law: [2013, 2020], old_social_sciences: [2013, 2022], old_art: [2013, 2022], old_health: [2013, 2022],
};
const UNITS: Record<EducationMeasure, EducationFact["unit"]> = {
  schools: "institutions", kindergartens: "institutions", pupils_national: "persons_thousand", pupils: "persons", teachers: "persons",
  kg_children: "persons", kg_staff: "persons", he_students: "persons", he_admitted: "persons", he_graduates: "persons", vet_admitted: "persons", vet_graduates: "persons",
};
/** Geostat's own printed sums that differ from their parts, as reviewed in data/mappings/education/known-differences.csv (prepare checks the two agree). */
export const EDUCATION_KNOWN_DIFFERENCES: readonly { check: string; year: number; difference: string }[] = [
  { check: "education.kg_children.total region.samegrelo_zemo_svaneti", year: 2024, difference: "-400" },
  { check: "education.kg_children.total georgia", year: 2024, difference: "400" },
  { check: "education.pupils.total region.guria", year: 2022, difference: "205" },
];
/** What Geostat prints, as published. */
const ANCHORS: readonly (readonly [string, string, number, string])[] = [
  ["education.schools.total", EDUCATION_GEORGIA, 2025, "2292"], ["education.schools.private", EDUCATION_GEORGIA, 2025, "206"],
  ["education.pupils_national.total", EDUCATION_GEORGIA, 2025, "644.2"], ["education.pupils.total", "region.tbilisi", 2025, "232134"],
  ["education.teachers.total", EDUCATION_GEORGIA, 2025, "66328"], ["education.kindergartens.total", EDUCATION_GEORGIA, 2025, "1717"],
  ["education.kg_children.total", EDUCATION_GEORGIA, 2025, "130337"], ["education.kg_staff.total", EDUCATION_GEORGIA, 2025, "19176"],
  ["education.he_students.total", EDUCATION_GEORGIA, 2025, "195426"], ["education.he_admitted.total", EDUCATION_GEORGIA, 2025, "58554"],
  ["education.he_graduates.total", EDUCATION_GEORGIA, 2024, "32494"], ["education.vet_admitted.total", EDUCATION_GEORGIA, 2025, "19690"],
  ["education.vet_graduates.total", EDUCATION_GEORGIA, 2025, "10537"],
];
/** Table 11's own GEORGIA row for the three measures Georgia's figures are taken from elsewhere: `{ measure: { year: stored token } }`. */
export type EducationMunicipalGeorgia = Readonly<Record<"schools" | "pupils" | "teachers", ReadonlyMap<number, string>>>;
const MUNICIPAL_GEORGIA_PUPILS_2025 = "644243";

const parts = (indicatorId: string) => indicatorId.split(".") as [string, EducationMeasure, string];
const MUNICIPALITIES = Object.values(EDUCATION_MUNICIPALITIES).flat();
const UNIT_IDS = Object.keys(EDUCATION_UNITS);
const EARLY_UNITS = ["unit.eredvi", "unit.tighva", "unit.kurta"];
const PLACE_TABLE_MEASURES = ["schools", "pupils", "teachers", "kindergartens", "kg_children", "kg_staff"] as const;

export function educationFactPeriodLabel(measure: EducationMeasure, year: number): string {
  return measure.startsWith("vet_") ? String(year) : `${year}/${String((year + 1) % 100).padStart(2, "0")}`;
}

/** Cells that print nothing in a served range: no row is written for them. */
function isUnavailable(indicatorId: string, geographyId: string, year: number): boolean {
  const [, measure, group] = parts(indicatorId);
  if (measure === "teachers" && group === "private" && geographyId === EDUCATION_GEORGIA) return year === 2010;
  if (measure === "teachers" && geographyId === "unit.akhalgori") return true;
  if (["kindergartens", "kg_children", "kg_staff"].includes(measure) && geographyId === "unit.abkhazia_ar") return true;
  if (measure === "schools" || measure === "pupils") {
    if (geographyId === "unit.akhalgori") return year >= 2009;
    if (geographyId === "unit.eredvi") return year === 2008 || year >= 2011;
    if (geographyId === "unit.tighva" || geographyId === "unit.kurta") return year >= 2008;
  }
  return false;
}

/** The table (or sheet) a series is read from. */
function tableOf(measure: EducationMeasure, group: string, geographyId: string): Table {
  if (measure === "schools") return geographyId === EDUCATION_GEORGIA ? "national" : "municipalSchools";
  if (measure === "pupils_national") return "national";
  if (measure === "pupils") return "municipalPupils";
  if (measure === "teachers") return geographyId === EDUCATION_GEORGIA && EDUCATION_OWNERSHIP_GROUPS.includes(group as "total") ? "teachersNational" : "municipalTeachers";
  if (measure === "kindergartens" || measure.startsWith("kg_")) return "kindergartens";
  return measure.startsWith("vet_") ? "vocational" : measure as "he_students" | "he_admitted" | "he_graduates";
}

/** Each table's served years: its first year to the last year any of its series reaches in the research package's coverage. */
function tableYears(repositoryRoot: string): Record<Table, number[]> {
  const file = path.join(/* turbopackIgnore: true */ repositoryRoot, EDUCATION_RESEARCH_DIRECTORY, "coverage.csv");
  const last = new Map<Table, number>();
  for (const line of parse(fs.readFileSync(file), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[]) {
    if (!(EDUCATION_INDICATORS as readonly string[]).includes(line.indicator_id)) throw new Error(`Invalid education coverage line: ${line.indicator_id}`);
    const [, measure, group] = parts(line.indicator_id);
    const table = tableOf(measure, group, line.geography_id);
    last.set(table, Math.max(last.get(table) ?? 0, Number(line.last_year)));
  }
  return Object.fromEntries((Object.keys(FIRST_YEAR) as Table[]).map(table => {
    if (!last.has(table)) throw new Error(`Education coverage holds no ${table} series`);
    return [table, range(FIRST_YEAR[table], last.get(table)!)];
  })) as Record<Table, number[]>;
}

/** Every key the serving package must contain, exactly once. */
export function expectedEducationKeys(repositoryRoot = path.resolve(/* turbopackIgnore: true */ process.cwd(), "../..")): Set<string> {
  const years = tableYears(repositoryRoot);
  const keys = new Set<string>();
  const add = (measure: EducationMeasure, group: string, geographyId: string, served: readonly number[] = years[tableOf(measure, group, geographyId)]) => {
    const indicatorId = `education.${measure}.${group}`;
    for (const year of served) if (!isUnavailable(indicatorId, geographyId, year)) keys.add(`${indicatorId}:${geographyId}:${year}`);
  };
  const places = [...EDUCATION_REGIONS, ...MUNICIPALITIES, ...UNIT_IDS];
  for (const measure of ["schools", "pupils_national"] as const) for (const group of EDUCATION_OWNERSHIP_GROUPS) add(measure, group, EDUCATION_GEORGIA);
  for (const group of EDUCATION_OWNERSHIP_GROUPS) add("teachers", group, EDUCATION_GEORGIA);
  for (const geographyId of places) { add("schools", "total", geographyId); add("pupils", "total", geographyId); }
  for (const geographyId of [EDUCATION_GEORGIA, ...places.filter(id => !EARLY_UNITS.includes(id))]) {
    for (const group of geographyId === EDUCATION_GEORGIA ? ["women", "men"] : ["total", "women", "men"]) add("teachers", group, geographyId);
    for (const measure of ["kindergartens", "kg_children", "kg_staff"] as const) add(measure, "total", geographyId);
  }
  for (const measure of ["he_students", "he_admitted", "he_graduates"] as const) for (const group of EDUCATION_HE_GROUPS) add(measure, group, EDUCATION_GEORGIA);
  for (const measure of ["vet_admitted", "vet_graduates"] as const) {
    for (const group of ["total", "women", "men"]) add(measure, group, EDUCATION_GEORGIA);
    for (const [field, [first, last]] of Object.entries(VET_SPANS)) add(measure, field, EDUCATION_GEORGIA, range(first, last ?? years.vocational.at(-1)!));
  }
  return keys;
}

/** Georgia's pupils are shown in thousands to one decimal; every other figure is a whole number. */
export function educationDisplayDecimals(indicatorId: string): 0 | 1 {
  return parts(indicatorId)[1] === "pupils_national" ? 1 : 0;
}

/** The workbook a fact comes from: Georgia's schools, pupils and teachers by ownership are the national tables, everything by place is table 11. */
function expectedSource(measure: EducationMeasure, group: string, geographyId: string): string {
  if (measure === "schools") return geographyId === EDUCATION_GEORGIA ? "geostat_education_schools_national" : "geostat_education_municipal";
  if (measure === "pupils_national") return "geostat_education_schools_national";
  if (measure === "teachers") return geographyId === EDUCATION_GEORGIA && EDUCATION_OWNERSHIP_GROUPS.includes(group as "total") ? "geostat_education_teachers_national" : "geostat_education_municipal";
  if (measure === "pupils") return "geostat_education_municipal";
  if (measure.startsWith("kg_") || measure === "kindergartens") return "geostat_education_kindergartens";
  return measure.startsWith("he_") ? "geostat_education_higher" : "geostat_education_vocational";
}

type Mismatch = { check: string; year: number; difference: string };
const memberOf = (region: string) => [...(EDUCATION_MUNICIPALITIES[region] ?? []), ...UNIT_IDS.filter(id => EDUCATION_UNITS[id] === region)];

/**
 * `municipalGeorgia` is table 11's own GEORGIA row, which is no fact: prepare reads it from the archived workbook. With it
 * the cross-checks against the national tables and the sums of regions to Georgia run for schools, pupils and teachers; without
 * it (a caller that only holds facts) they are skipped and everything else is checked. `repositoryRoot` holds the research
 * package whose coverage the facts must match.
 */
export function validateEducationFacts(facts: readonly EducationFact[], municipalGeorgia?: EducationMunicipalGeorgia, repositoryRoot?: string): void {
  const expected = expectedEducationKeys(repositoryRoot);
  const values = new Map<string, Decimal>();
  for (const fact of facts) {
    const key = educationFactKey(fact);
    if (!EDUCATION_INDICATORS.includes(fact.indicatorId)) throw new Error(`Invalid education identity: ${key}`);
    const [, measure, group] = parts(fact.indicatorId);
    if (!expected.has(key)) throw new Error(`Education observation outside the approved coverage: ${key}`);
    if (values.has(key)) throw new Error(`Duplicate education observation: ${key}`);
    if (fact.unit !== UNITS[measure] || fact.basis !== "actual" || fact.valueStatus !== "official" || fact.sourceId !== expectedSource(measure, group, fact.geographyId)
      || !fact.sourceSheet || !/^[A-Z]+\d+$/.test(fact.sourceCell) || !/^\d{4}-\d{2}-\d{2}$/.test(fact.lastReviewedAt)) throw new Error(`Invalid education source contract: ${key}`);
    if (fact.periodLabel !== educationFactPeriodLabel(measure, fact.year)) throw new Error(`Invalid education period label: ${key}`);
    if (fact.shown !== !group.startsWith("old_")) throw new Error(`Invalid education shown flag (only the old vocational fields are hidden): ${key}`);
    let value: Decimal;
    try { value = new D(fact.value); } catch { throw new Error(`Invalid education value: ${key}`); }
    if (!value.isFinite() || value.lt(0) || value.decimalPlaces() > 30) throw new Error(`Education value outside its range or database precision: ${key}`);
    // Round half-up from the value as Excel displays it (15 significant digits).
    if (fact.publishedValue !== value.toSignificantDigits(15).toFixed(educationDisplayDecimals(fact.indicatorId))) throw new Error(`Education published value does not match its stored value: ${key}`);
    values.set(key, value);
  }
  const missing = [...expected].filter(key => !values.has(key));
  if (missing.length) throw new Error(`Incomplete education coverage: ${missing.length} missing, first ${missing[0]}`);
  for (const [indicatorId, geographyId, year, published] of ANCHORS) {
    if (facts.find(f => f.indicatorId === indicatorId && f.geographyId === geographyId && f.year === year)!.publishedValue !== published) throw new Error(`Education anchor value changed: ${indicatorId}:${geographyId}:${year}`);
  }
  if (!EDUCATION_SOURCES.every(id => facts.some(f => f.sourceId === id))) throw new Error("Education source missing from the serving package");

  const indexed = new Map<string, Map<number, Decimal>>();
  for (const fact of facts) {
    const key = `${fact.indicatorId}|${fact.geographyId}`;
    if (!indexed.has(key)) indexed.set(key, new Map());
    indexed.get(key)!.set(fact.year, values.get(educationFactKey(fact))!);
  }
  const series = (indicatorId: string, geographyId: string = EDUCATION_GEORGIA): ReadonlyMap<number, Decimal> => indexed.get(`${indicatorId}|${geographyId}`) ?? new Map();

  const found: Mismatch[] = [];
  const compare = (check: string, addends: readonly ReadonlyMap<number, Decimal>[], total: ReadonlyMap<number, Decimal>, tolerance = "0", missingIsZero = false) => {
    for (const [year, value] of [...total].sort((a, b) => a[0] - b[0])) {
      // Without missingIsZero a year in which a part is unavailable (table 06 private teachers 2010/11) is not compared.
      if (!missingIsZero && !addends.every(part => part.has(year))) continue;
      const difference = addends.reduce((sum, part) => sum.plus(part.get(year) ?? 0), new D(0)).minus(value);
      if (difference.abs().gt(tolerance)) found.push({ check, year, difference: difference.toFixed() });
    }
  };
  for (const measure of ["schools", "pupils_national", "teachers"] as const) {
    compare(`${measure} public+private`, [series(`education.${measure}.public`), series(`education.${measure}.private`)], series(`education.${measure}.total`), measure === "pupils_national" ? "0.15" : "0");
  }
  const teacherPlaces = new Set(facts.filter(f => f.indicatorId === "education.teachers.women").map(f => f.geographyId));
  for (const geographyId of [...teacherPlaces].sort()) {
    const total = new Map([...series("education.teachers.total", geographyId)].filter(([year]) => year >= FIRST_YEAR.municipalTeachers));
    compare(`teachers sex ${geographyId}`, [series("education.teachers.women", geographyId), series("education.teachers.men", geographyId)], total);
  }
  for (const measure of ["he_students", "he_admitted", "he_graduates"] as const) {
    const total = series(`education.${measure}.total`);
    for (const [name, groups] of [["ownership", ["public", "private"]], ["sex", ["women", "men"]], ["levels", ["level_bachelor", "level_master", "level_professional"]],
      ["fields", EDUCATION_HE_GROUPS.filter(g => g.startsWith("field_"))]] as const) {
      compare(`${measure} ${name}`, groups.map(g => series(`education.${measure}.${g}`)), total);
    }
  }
  for (const measure of ["vet_admitted", "vet_graduates"] as const) {
    const total = series(`education.${measure}.total`);
    compare(`${measure} sex`, ["women", "men"].map(g => series(`education.${measure}.${g}`)), total);
    // Outside its span a field prints 0, so a missing year counts as zero here.
    compare(`${measure} fields`, Object.keys(VET_SPANS).map(f => series(`education.${measure}.${f}`)), total, "0", true);
    compare(`${measure} current fields`, EDUCATION_VET_FIELDS.map(f => series(`education.${measure}.${f}`)), new Map([...total].filter(([year]) => year >= VET_CURRENT_ONLY_FROM)), "0", true);
  }
  const georgiaRow = (measure: "schools" | "pupils" | "teachers"): ReadonlyMap<number, Decimal> | undefined =>
    municipalGeorgia && new Map([...municipalGeorgia[measure]].map(([year, token]) => [year, new D(token)]));
  for (const measure of PLACE_TABLE_MEASURES) {
    for (const group of measure === "teachers" ? ["total", "women", "men"] : ["total"]) {
      const indicatorId = `education.${measure}.${group}`;
      for (const region of EDUCATION_REGIONS) {
        const members = memberOf(region);
        if (members.length) compare(`${indicatorId} ${region}`, members.map(id => series(indicatorId, id)), series(indicatorId, region), "0", true);
      }
      // Georgia's schools, pupils and teachers totals are national-table facts (or none): the table 11 row stands in for them.
      const georgia = ["schools", "pupils", "teachers"].includes(measure) && group === "total" ? georgiaRow(measure as "schools") : series(indicatorId);
      if (georgia) compare(`${indicatorId} georgia`, [...EDUCATION_REGIONS, "unit.abkhazia_ar"].map(id => series(indicatorId, id)), georgia, "0", true);
    }
  }
  const unrecorded = found.find(f => !EDUCATION_KNOWN_DIFFERENCES.some(k => k.check === f.check && k.year === f.year && k.difference === f.difference));
  if (unrecorded) throw new Error(`The ${unrecorded.check} parts do not add up to the total as recorded in ${unrecorded.year}: unrecorded difference found ${unrecorded.difference}`);
  const gone = EDUCATION_KNOWN_DIFFERENCES.find(k => !found.some(f => f.check === k.check && f.year === k.year && f.difference === k.difference));
  if (gone) throw new Error(`The ${gone.check} parts add up differently from the recorded Geostat difference in ${gone.year}: recorded difference no longer occurs, expected ${gone.difference}, found ${found.find(f => f.check === gone.check && f.year === gone.year)?.difference ?? "none"}`);

  if (municipalGeorgia) {
    // Compared in the years both tables print: Geostat may update table 11 before tables 01 and 06, or after.
    const national = series("education.pupils_national.total");
    for (const [year, token] of municipalGeorgia.pupils) {
      if (national.has(year) && new D(token).div(1000).toSignificantDigits(15).toFixed(1) !== national.get(year)!.toSignificantDigits(15).toFixed(1)) throw new Error(`Table 11 Georgia pupils / 1000 do not round to table 01 in ${year}`);
    }
    for (const [measure, nationalId] of [["schools", "education.schools.total"], ["teachers", "education.teachers.total"]] as const) {
      for (const [year, token] of municipalGeorgia[measure]) if (series(nationalId).has(year) && !new D(token).eq(series(nationalId).get(year)!)) throw new Error(`Table 11 Georgia ${measure} differ from the national table in ${year}`);
    }
    if (municipalGeorgia.pupils.get(2025) !== MUNICIPAL_GEORGIA_PUPILS_2025) throw new Error("Education anchor value changed: table 11 Georgia pupils 2025");
  }
}
