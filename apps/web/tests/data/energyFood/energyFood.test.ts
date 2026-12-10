import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Decimal from "decimal.js";
import { parse } from "csv-parse/sync";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, test } from "vitest";
import { copyRoot, csvRows, linkWebModules, reviseCell, run, updateArchiveRow } from "../../helpers/recipeFixtures";
import { assertEnergyFoodParity, loadEnergyFoodFacts, toClientEnergyFoodFact } from "../../../lib/data/energyFood/importEnergyFood";
import { energyFoodMirrorCreateRows, loadEnergyFoodFactsFromMirror } from "../../../lib/db/mirrorRows";
import type { Prisma } from "../../../lib/generated/prisma/client";
import { prepareEnergyFoodData, readWorkbookCells } from "../../../lib/data/energyFood/prepareEnergyFood";
import { ENERGY_FOOD_INDICATORS, energyFoodBalanceYears, energyFoodPublicSources, type EnergyFoodFact } from "../../../lib/data/energyFood/types";
import { energyFoodDisplayDecimals, energyFoodLastYears, expectedEnergyFoodKeys, validateEnergyFoodFacts } from "../../../lib/data/energyFood/validation";

const root = path.resolve(process.cwd(), "../..");
const loadFacts = (): EnergyFoodFact[] =>
  (parse(fs.readFileSync(path.join(root, "data/imports/energy-food-annual.csv")), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[]).map(row => ({
    year: Number(row.year), indicatorId: row.indicator_id as EnergyFoodFact["indicatorId"], value: row.value, publishedValue: row.published_value,
    unit: row.unit as EnergyFoodFact["unit"], basis: row.basis as "actual", valueStatus: row.value_status as EnergyFoodFact["valueStatus"],
    sourceId: row.source_id, sourceSheet: row.source_sheet, sourceCell: row.source_cell, sourceNumberFormat: row.source_number_format, lastReviewedAt: row.last_reviewed_at,
  }));
const find = (facts: readonly EnergyFoodFact[], indicatorId: string, year: number) => facts.find(f => f.indicatorId === indicatorId && f.year === year)!;

/** A General-format row of the given unit; its published value is the stored value cut to 15 significant digits. */
const general = (facts: readonly EnergyFoodFact[], unit: string) => facts.find(f => f.unit === unit && f.sourceNumberFormat === "General")!;
const food = (facts: readonly EnergyFoodFact[]) => general(facts, "percent");

test("serves every reviewed value the coverage lists", async () => {
  const facts = loadFacts();
  // The count is what the coverage of each table adds up to (every year from its pinned first year to the last it prints), not a number to keep in step.
  expect(facts).toHaveLength(expectedEnergyFoodKeys(energyFoodLastYears(facts)).size);
  expect(facts.filter(f => f.indicatorId.startsWith("farming.")).length).toBeGreaterThan(0);
  expect(new Set(facts.map(f => f.indicatorId)).size).toBe(ENERGY_FOOD_INDICATORS.length);
  // A dash in the balance is a no-flow zero; the three Geostat prints (crude oil 2013 and 2021) stay.
  expect(facts.filter(f => f.valueStatus === "no_flow").map(f => `${f.indicatorId}:${f.year}`).sort()).toEqual(["energy.imports.crude_oil:2013", "energy.imports.crude_oil:2021", "energy.supply.crude_oil:2013"]);
  expect(find(facts, "energy.supply.electricity", 2023).value).toBe("-58.3");
  // The real negative electricity supply (net exports) passes validation.
  expect(Number(find(facts, "energy.supply.electricity", 2016).value)).toBeLessThan(0);
  expect(() => validateEnergyFoodFacts(facts)).not.toThrow();
  // The loader serves the same canonical rows.
  const loaded = await loadEnergyFoodFacts();
  expect(loaded).toHaveLength(facts.length);
  expect(find(loaded, "energy.supply.electricity", 2023).value).toBe("-58.3");
});

test("every row carries a review date, and the oldest edition keeps the date it was reviewed on", () => {
  const facts = loadFacts();
  expect(facts.every(f => /^\d{4}-\d{2}-\d{2}$/.test(f.lastReviewedAt))).toBe(true);
  // A new year adds rows with its own date; the rows already reviewed are not stamped again.
  expect(find(facts, "energy.supply.total", 2013).lastReviewedAt).toBe("2026-10-11");
  expect(find(facts, "farming.price.milk", 2020).lastReviewedAt).toBe("2026-10-20");
});

test("a year is preliminary only where its file marks it, and a workbook's rows agree", () => {
  const facts = loadFacts();
  const preliminary = facts.filter(f => f.valueStatus === "preliminary");
  expect(preliminary.length).toBeGreaterThan(0);
  // Flipping one row of a year the file does not mark preliminary, or one row of a marked year, makes the rows of that workbook and year disagree.
  const flipped = facts.map(f => ({ ...f }));
  find(flipped, "farming.output.total", preliminary.find(f => f.indicatorId === "farming.output.total")!.year - 1).valueStatus = "preliminary";
  expect(() => validateEnergyFoodFacts(flipped)).toThrow(/differ in preliminary status/);
  const unmarked = facts.map(f => ({ ...f }));
  const first = preliminary[0];
  find(unmarked, first.indicatorId, first.year).valueStatus = "published";
  expect(() => validateEnergyFoodFacts(unmarked)).toThrow(/differ in preliminary status/);
});

test("source inventories", () => {
  const facts = loadFacts();
  const sources = energyFoodPublicSources(energyFoodBalanceYears(facts));
  expect(new Set(sources).size).toBe(sources.length);
  expect(expectedEnergyFoodKeys(energyFoodLastYears(facts)).size).toBe(facts.length);
  for (const year of energyFoodBalanceYears(facts)) expect(sources).toEqual(expect.arrayContaining([`geostat_energy_balance_${year}_aggregated`, `geostat_energy_balance_${year}_electricity`]));
});

describe("readWorkbookCells", () => {
  const entry = (name: string, text: string) => [name, strToU8(text)] as const;
  const workbook = (sheets: string) => zipSync(Object.fromEntries([
    entry("xl/workbook.xml", `<workbook><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="GWh&amp;TJ" sheetId="2" r:id="rId2"/></sheets></workbook>`),
    // The first listed sheet is stored as sheet2.xml and the second as sheet1.xml.
    entry("xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId2" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId1" Type="x/worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>`),
    entry("xl/sharedStrings.xml", `<sst><si><t>Label</t></si><si><r><t>-</t></r><r><t xml:space="preserve">&#160;</t></r></si><si/><si><t/></si><si><t>After</t></si></sst>`),
    entry("xl/worksheets/sheet2.xml", `<worksheet><sheetData><row r="5"><c r="B5" s="3" t="s"><v>1</v></c><c r="C5" s="3"/><c r="D5"><v>12</v></c></row></sheetData></worksheet>`),
    entry("xl/worksheets/sheet1.xml", sheets),
  ]));

  test("resolves out-of-order sheets and is not misled by a self-closing cell", () => {
    const cells = readWorkbookCells(workbook(`<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>7.25</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c><c r="C2" t="s"><v>4</v></c></row></sheetData></worksheet>`));
    expect(cells.get("Data:C5")).toBeUndefined();
    expect(cells.get("Data:D5")).toEqual({ token: "12" });
    expect(cells.get("Data:B5")).toEqual({ text: "- " });
    expect(cells.get("GWh&TJ:A1")).toEqual({ text: "Label" });
    expect(cells.get("GWh&TJ:B1")).toEqual({ token: "7.25" });
    expect(cells.get("GWh&TJ:D5")).toBeUndefined();
    // Self-closing <si/> and <t/> hold no text and must not swallow the string after them.
    expect(cells.get("GWh&TJ:A2")).toEqual({ text: "" });
    expect(cells.get("GWh&TJ:B2")).toEqual({ text: "" });
    expect(cells.get("GWh&TJ:C2")).toEqual({ text: "After" });
  });
});

describe("energyFoodDisplayDecimals", () => {
  test.each([["#,##0.0", 1], ["0.0", 1], ["0", 0], ["#,##0.0;[Red]#,##0.0", 1], ["#\\ ##0.0", 1], ["0.00", 2]] as const)("%s shows %i decimals", (format, decimals) => {
    expect(energyFoodDisplayDecimals(format)).toBe(decimals);
  });
  test("rejects General, which has no fixed precision, and unknown formats", () => {
    expect(() => energyFoodDisplayDecimals("General")).toThrow(/number format/);
    expect(() => energyFoodDisplayDecimals("0.00%")).toThrow(/number format/);
  });
});

test.each([
  ["an altered published value", (facts: EnergyFoodFact[]) => { facts[0].publishedValue = "0.99"; }, /published value/],
  ["a duplicate observation", (facts: EnergyFoodFact[]) => { facts.push({ ...facts[0] }); }, /Duplicate/],
  ["a missing observation", (facts: EnergyFoodFact[]) => { facts.pop(); }, /Incomplete/],
  ["a 2015 wind row", (facts: EnergyFoodFact[]) => { facts.push({ ...find(facts, "electricity.production.wind", 2016), year: 2015 }); }, /outside the approved coverage/],
  ["an energy row for a year its electricity workbook lacks", (facts: EnergyFoodFact[]) => { facts.push({ ...find(facts, "energy.supply.total", 2024), year: Math.max(...facts.map(f => f.year)) + 1 }); }, /end in different years/],
  ["a 2013 food row", (facts: EnergyFoodFact[]) => { facts.push({ ...find(facts, "food.self_sufficiency.wheat", 2014), year: 2013 }); }, /outside the approved coverage/],
  ["a negative household consumption", (facts: EnergyFoodFact[]) => { Object.assign(find(facts, "energy.final.households", 2020), { value: "-5", publishedValue: "-5.0" }); }, /range/],
  ["a no-flow row with value 5", (facts: EnergyFoodFact[]) => { Object.assign(find(facts, "energy.imports.crude_oil", 2013), { value: "5", publishedValue: "5.0" }); }, /no-flow/],
  ["a zero food ratio", (facts: EnergyFoodFact[]) => { Object.assign(find(facts, "food.self_sufficiency.wheat", 2020), { value: "0", publishedValue: "0" }); }, /range/],
  ["a General food ratio with a decimal", (facts: EnergyFoodFact[]) => { Object.assign(food(facts), { value: "73.4", publishedValue: "73.4" }); }, /more decimals|whole number/],
  ["a food ratio published with a decimal", (facts: EnergyFoodFact[]) => { Object.assign(find(facts, "food.self_sufficiency.meat", 2024), { publishedValue: "47.1" }); }, /published value|whole number/],
  ["a General ktoe value that is not the 15-digit cut of its stored value", (facts: EnergyFoodFact[]) => { Object.assign(general(facts, "ktoe"), { publishedValue: "1.5" }); }, /published value/],
  ["a ktoe value published with two decimals", (facts: EnergyFoodFact[]) => { Object.assign(find(facts, "energy.supply.total", 2024), { value: "5914.55", publishedValue: "5914.55" }); }, /Invalid energy and food published value, more decimals/],
  ["a gwh value published with two decimals", (facts: EnergyFoodFact[]) => { Object.assign(find(facts, "electricity.production.total", 2024), { value: "14234.15", publishedValue: "14234.15" }); }, /more decimals/],
  ["a non-numeric published value", (facts: EnergyFoodFact[]) => { facts[0].publishedValue = "n/a"; }, /Invalid energy and food published value/],
  ["a price published with three decimals", (facts: EnergyFoodFact[]) => { Object.assign(find(facts, "farming.price.wheat", 2025), { value: "0.571", publishedValue: "0.571" }); }, /more decimals|published value/],
  ["a farming no-flow row", (facts: EnergyFoodFact[]) => { Object.assign(find(facts, "farming.harvest.wheat", 2010), { value: "0", publishedValue: "0.0", valueStatus: "no_flow" }); }, /source contract/],
  ["a farming row with the wrong unit", (facts: EnergyFoodFact[]) => { find(facts, "farming.price.milk", 2020).unit = "gel_per_kg"; }, /source contract/],
  ["a 2009 farm output row", (facts: EnergyFoodFact[]) => { facts.push({ ...find(facts, "farming.output.total", 2010), year: 2009 }); }, /outside the approved coverage/],
  ["a wrong source for the year", (facts: EnergyFoodFact[]) => { find(facts, "energy.supply.total", 2020).sourceId = "geostat_energy_balance_2021_aggregated"; }, /source contract/],
] as const)("validation rejects %s", (_, mutate, error) => {
  const facts = loadFacts().map(f => ({ ...f }));
  mutate(facts);
  expect(() => validateEnergyFoodFacts(facts)).toThrow(error);
});

test("General rows publish the stored value cut to 15 significant digits", () => {
  const facts = loadFacts().map(f => ({ ...f }));
  Object.assign(general(facts, "ktoe"), { value: "520.20000000000005", publishedValue: "520.2" });
  expect(() => validateEnergyFoodFacts(facts)).not.toThrow();
});

describe("loading and parity", () => {
  test("loadEnergyFoodFacts rejects a canonical file that no longer matches its acceptance fingerprint", async () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "energy-food-"));
    try {
      for (const relative of ["data/imports/energy-food-annual.csv", "data/reports/energy-food-validation.json"]) {
        fs.mkdirSync(path.dirname(path.join(copy, relative)), { recursive: true });
        fs.copyFileSync(path.join(root, relative), path.join(copy, relative));
      }
      await expect(loadEnergyFoodFacts(copy)).resolves.toHaveLength(loadFacts().length);
      fs.appendFileSync(path.join(copy, "data/imports/energy-food-annual.csv"), "\n");
      await expect(loadEnergyFoodFacts(copy)).rejects.toThrow(/fingerprint/);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });

  test("parity accepts equal decimals written differently and rejects a changed or missing value", async () => {
    const facts = await loadEnergyFoodFacts();
    const padded = facts.map(f => ({ ...f }));
    Object.assign(find(padded, "energy.supply.total", 2013), { value: `${find(facts, "energy.supply.total", 2013).value}0`, publishedValue: `${find(facts, "energy.supply.total", 2013).publishedValue}0` });
    expect(() => assertEnergyFoodParity(facts, facts.map(f => ({ ...f })))).not.toThrow();
    expect(() => assertEnergyFoodParity(facts, padded)).not.toThrow();
    expect(new Decimal("5914.50").eq("5914.5")).toBe(true);
    const changed = facts.map(f => ({ ...f }));
    changed[5].value = new Decimal(changed[5].value).plus("0.00000001").toFixed();
    expect(() => assertEnergyFoodParity(facts, changed)).toThrow();
    expect(() => assertEnergyFoodParity(facts, facts.slice(1))).toThrow();
  });

  test("client facts carry the published figure and a precision set by the unit", async () => {
    const facts = await loadEnergyFoodFacts();
    expect(toClientEnergyFoodFact(find(facts, "energy.supply.total", 2023))).toMatchObject({ value: Number(find(facts, "energy.supply.total", 2023).publishedValue), decimals: 1, sourceId: "geostat_energy_balance_2023_aggregated" });
    expect(toClientEnergyFoodFact(find(facts, "electricity.production.total", 2024)).decimals).toBe(1);
    expect(toClientEnergyFoodFact(find(facts, "food.self_sufficiency.wheat", 2023))).toMatchObject({ decimals: 0, sourceId: "geostat_food_balance_sheets" });
    expect(toClientEnergyFoodFact(find(facts, "food.self_sufficiency.meat", 2025)).decimals).toBe(0);
    // A General-format row (no fixed precision in its cell) still gets the unit's decimals.
    expect(toClientEnergyFoodFact(general(facts, "ktoe")).decimals).toBe(1);
    expect(toClientEnergyFoodFact(food(facts)).decimals).toBe(0);
    expect(facts.every(f => { const c = toClientEnergyFoodFact(f); return c.decimals === (f.unit === "percent" ? 0 : f.unit.startsWith("gel_per_") ? 2 : 1) && c.value === Number(f.publishedValue) && c.unit === f.unit; })).toBe(true);
    expect(toClientEnergyFoodFact(find(facts, "farming.price.milk", 2025))).toMatchObject({ value: 1.63, decimals: 2, unit: "gel_per_litre" });
    expect(toClientEnergyFoodFact(find(facts, "farming.output.total", 2025))).toMatchObject({ value: 8384.9, decimals: 1, unit: "million_gel", valueStatus: "preliminary" });
  });

  test("the database mirror round-trips exact decimals and source relations", async () => {
    const facts = await loadEnergyFoodFacts();
    const rows = energyFoodMirrorCreateRows(facts, "energy-food-run-1").map(row => ({ ...row, value: new Decimal(row.value as string), publishedValue: new Decimal(row.publishedValue as string) }));
    const db = (list: typeof rows) => ({ energyFoodFact: { findMany: async () => list } }) as unknown as Pick<Prisma.TransactionClient, "energyFoodFact">;
    const mirror = await loadEnergyFoodFactsFromMirror(db(rows));
    expect(() => assertEnergyFoodParity(facts, mirror)).not.toThrow();
    expect(mirror.find(f => f.value === "-58.3")).toBeDefined();
    expect(rows[0].importRunId).toBe("energy-food-run-1");
    expect(rows.every(row => row.sourceDocumentId === `source.${row.sourceId}`)).toBe(true);
    await expect(loadEnergyFoodFactsFromMirror(db([{ ...rows[0], sourceDocumentId: "source.other" }]))).rejects.toThrow(/source relation/);
  });
});

// ---- The recipe on files that change: a package prepared on a temporary copy of the repository's inputs ----------------

const PACKAGE = "docs/Raw Data/EnergyFood/geostat-energy-food-annual";
const CSV = "data/imports/energy-food-annual.csv";
const OUTPUTS = [CSV, "data/reports/energy-food-validation.json"];
const temporary: string[] = [];
afterEach(async () => {
  delete process.env.DATA_REVIEWED_AT;
  await Promise.all(temporary.splice(0).map(dir => fsp.rm(dir, { recursive: true, force: true })));
});

/** A temporary copy of everything the Python recipe, the independent check and the promoter read, with the canonical CSV they replace. */
async function copyEnergyFoodRoot() {
  const dir = await copyRoot(temporary, root, "energy-food-run-", [
    PACKAGE, "docs/Raw Data/Unemployment/geostat-labour-force-annual/prepare.py", "docs/Raw Data/_tools/extra_year.py",
    "data/methodology/source-archives/energy-food.csv", ...OUTPUTS,
  ]);
  await linkWebModules(dir);
  return dir;
}

/** The research package regenerated from its archived workbooks, as `python3 prepare.py` and `node verify_independent.mjs --write` do. */
function rebuildEnergyFood(dir: string) {
  run("python3", ["-I", path.join(dir, PACKAGE, "prepare.py")], dir);
  run("node", [path.join(dir, PACKAGE, "verify_independent.mjs"), "--write"], dir);
}

/** The next year of every file, as Geostat would publish it (the helper's options say what else changes). */
const nextYear = (dir: string, ...options: string[]) => run("python3", ["-I", path.join(dir, PACKAGE, "one_more_year.py"), dir, ...options], dir);

test("energy and food runs on a file with one more year, with no code edit", async () => {
  const committed = await csvRows(root, CSV);
  const dir = await copyEnergyFoodRoot();
  nextYear(dir);
  rebuildEnergyFood(dir);
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  await prepareEnergyFoodData(dir, "write");
  const next = await csvRows(dir, CSV);
  // Every series gains its next year: the energy balance of a new year (one row in balance-years.csv), the food and the farming tables (a column each).
  const last = new Map<string, number>();
  for (const row of committed) last.set(row.indicator_id, Math.max(last.get(row.indicator_id) ?? 0, Number(row.year)));
  expect(next).toHaveLength(committed.length + last.size);
  const before = new Map(committed.map(row => [row.key, row]));
  const added = next.filter(row => !before.has(row.key));
  expect(added.map(row => row.indicator_id).sort()).toEqual([...last.keys()].sort());
  expect(added.every(row => Number(row.year) === last.get(row.indicator_id)! + 1 && row.last_reviewed_at === "2027-01-20")).toBe(true);
  const balanceYear = Math.max(...committed.filter(row => row.indicator_id.startsWith("energy.")).map(row => Number(row.year))) + 1;
  expect(added.filter(row => /^(energy|electricity)\./.test(row.indicator_id)).every(row => row.source_id === `geostat_energy_balance_${balanceYear}_${row.indicator_id.startsWith("energy.") ? "aggregated" : "electricity"}`)).toBe(true);
  for (const row of next.filter(row => before.has(row.key))) {
    const old = before.get(row.key)!;
    expect([row.value, row.published_value, row.value_status, row.last_reviewed_at]).toEqual([old.value, old.published_value, old.value_status, old.last_reviewed_at]);
  }
  const acceptance = JSON.parse(await fsp.readFile(path.join(dir, "data/reports/energy-food-validation.json"), "utf8"));
  expect(acceptance).toMatchObject({ status: "passed", observations: next.length, reviewedAt: "2027-01-20", years: { min: 2006, max: Math.max(...committed.map(row => Number(row.year))) + 1 } });
  // The efficiency workbook still ends where it did, so the new balance year joins the years not yet cross-checked against it.
  const pendingBefore: number[] = JSON.parse(await fsp.readFile(path.join(root, PACKAGE, "independent-validation.json"), "utf8")).efficiency_years_pending;
  const independent = JSON.parse(await fsp.readFile(path.join(dir, PACKAGE, "independent-validation.json"), "utf8"));
  expect(independent).toMatchObject({ status: "passed", observations: next.length, efficiency_years_pending: [...pendingBefore, balanceYear] });
  const manifest: { source_id: string }[] = JSON.parse(await fsp.readFile(path.join(dir, PACKAGE, "source-manifest.json"), "utf8"));
  expect(manifest.filter(source => source.source_id.startsWith("geostat_energy_balance_") && source.source_id.includes(String(balanceYear)))).toHaveLength(3);
}, 300_000);

test("energy and food re-run on unchanged files is byte-identical", async () => {
  const dir = await copyEnergyFoodRoot();
  const read = () => Promise.all(OUTPUTS.map(file => fsp.readFile(path.join(dir, file))));
  process.env.DATA_REVIEWED_AT = "2027-02-01";
  await prepareEnergyFoodData(dir, "write");
  const first = await read();
  process.env.DATA_REVIEWED_AT = "2027-03-15";
  await prepareEnergyFoodData(dir, "write");
  expect(await read()).toEqual(first);
  for (const [index, file] of OUTPUTS.entries()) expect(first[index]).toEqual(await fsp.readFile(path.join(root, file)));
  await expect(prepareEnergyFoodData(dir, "check")).resolves.toBeUndefined();
}, 60_000);

test("energy and food marks the preliminary year from the files and clears it when the file drops the mark", async () => {
  const committed = await csvRows(root, CSV);
  const dir = await copyEnergyFoodRoot();
  // The new farm output keeps its star while last year's loses it; the new balance workbooks carry a note "* Preliminary data.".
  nextYear(dir, "--drop-star", "--note");
  rebuildEnergyFood(dir);
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  await prepareEnergyFoodData(dir, "write");
  const next = await csvRows(dir, CSV);
  const lastOf = (rows: typeof next, prefix: string) => Math.max(...rows.filter(row => row.indicator_id.startsWith(prefix)).map(row => Number(row.year)));
  const preliminary = (rows: typeof next) => rows.filter(row => row.value_status === "preliminary").map(row => `${row.indicator_id}:${row.year}`);
  const output = lastOf(committed, "farming.output.");
  const balance = lastOf(committed, "energy.") + 1;
  // Before: the committed edition's own starred year (and nothing else).
  expect(preliminary(committed).every(key => key.startsWith("farming.output.") && key.endsWith(`:${output}`))).toBe(true);
  expect(preliminary(next).filter(key => key.startsWith("farming.output.")).sort()).toEqual(["crops", "livestock", "services", "total"].map(part => `farming.output.${part}:${output + 1}`));
  expect(next.filter(row => row.indicator_id.startsWith("farming.output.") && row.year === String(output)).every(row => row.value_status === "published")).toBe(true);
  // Energy: the year of the note is preliminary, except its dashes (no flow); the year before is published.
  const energyNext = next.filter(row => /^(energy|electricity)\./.test(row.indicator_id) && Number(row.year) === balance);
  expect(energyNext.filter(row => row.value_status !== "no_flow").every(row => row.value_status === "preliminary")).toBe(true);
  expect(next.filter(row => /^(energy|electricity)\./.test(row.indicator_id) && Number(row.year) === balance - 1).every(row => row.value_status !== "preliminary")).toBe(true);
}, 300_000);

test("energy and food moves a row's review date when Geostat revises a past value, and no other row's", async () => {
  const dir = await copyEnergyFoodRoot();
  const committed = await csvRows(root, CSV);
  const target = committed.find(row => row.indicator_id === "farming.price.beef" && row.year === "2023")!;
  const relative = `${PACKAGE}/official/farming-prices.xlsx`;
  const revised = new Decimal(target.value).plus("0.1").toFixed();
  const bytes = reviseCell(await fsp.readFile(path.join(dir, relative)), target.source_sheet, target.source_cell, revised);
  await fsp.writeFile(path.join(dir, relative), bytes);
  await updateArchiveRow(path.join(dir, "data/methodology/source-archives/energy-food.csv"), relative, bytes);
  rebuildEnergyFood(dir);
  process.env.DATA_REVIEWED_AT = "2027-01-20";
  await prepareEnergyFoodData(dir, "write");
  const next = await csvRows(dir, CSV);
  const before = new Map(committed.map(row => [row.key, row]));
  const moved = next.filter(row => row.last_reviewed_at !== before.get(row.key)!.last_reviewed_at);
  expect(moved.map(row => row.key)).toEqual([target.key]);
  expect(moved[0]).toMatchObject({ value: revised, last_reviewed_at: "2027-01-20" });
  expect(next.filter(row => row.value !== before.get(row.key)!.value).map(row => row.key)).toEqual([target.key]);
}, 300_000);

test("energy and food stops when the new files no longer carry a published row", async () => {
  const dir = await copyEnergyFoodRoot();
  const file = path.join(dir, CSV);
  const csv = await fsp.readFile(file, "utf8");
  const [header, first] = csv.split("\n");
  await fsp.writeFile(file, `${csv.trimEnd()}\n${first.replace(/^\ufeff?\d{4}/, "1990")}\n`);
  expect(header).toContain("indicator_id");
  await expect(prepareEnergyFoodData(dir, "write")).rejects.toThrow(/no longer carry 1 published observation[\s\S]*no official row is removed/);
}, 60_000);

test("energy and food stops when the package's count, the independent check's count and the rows disagree", async () => {
  const dir = await copyEnergyFoodRoot();
  const report = path.join(dir, PACKAGE, "validation-report.json");
  const text = JSON.parse(await fsp.readFile(report, "utf8"));
  await fsp.writeFile(report, JSON.stringify({ ...text, primary_observation_count: text.primary_observation_count + 1 }));
  await expect(prepareEnergyFoodData(dir, "write")).rejects.toThrow(/counts disagree: \d+ rows, report \d+, independent check \d+/);
}, 60_000);

test("every year of the energy balance names pages the update check lists, and the files its row says", async () => {
  const years = parse(await fsp.readFile(path.join(root, PACKAGE, "balance-years.csv")), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
  const schedule = parse(await fsp.readFile(path.join(root, "data/methodology/update-schedule.csv")), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
  const listed = new Set(schedule.find(row => row.dataset_id === "energy-food")!.category_pages.split(";"));
  for (const row of years) {
    expect(listed.has(row.category_page_en), `update-schedule.csv lists ${row.category_page_en}`).toBe(true);
    expect(listed.has(row.category_page_ka), `update-schedule.csv lists ${row.category_page_ka}`).toBe(true);
    for (const file of [row.aggregated_file, row.electricity_file]) await expect(fsp.access(path.join(root, PACKAGE, file))).resolves.toBeUndefined();
  }
  expect(years.map(row => Number(row.year))).toEqual(years.map((_, index) => 2013 + index));
});
