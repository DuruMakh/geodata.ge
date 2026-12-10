import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import Decimal from "decimal.js";
import * as XLSX from "xlsx";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { copyRoot, csvRows, reviseCell, run, updateArchiveRow } from "../../helpers/recipeFixtures";
import { prepareTradeCompositionData } from "../../../lib/data/tradeComposition/prepareTradeComposition";
import { prepareTradeDomesticData } from "../../../lib/data/tradeDomestic/prepareTradeDomestic";
import { prepareTradeOverviewData } from "../../../lib/data/tradeOverview/prepareTradeOverview";
import { prepareTradePartnersData } from "../../../lib/data/tradePartners/prepareTradePartners";
import { prepareTradeProductsData } from "../../../lib/data/tradeProducts/prepareTradeProducts";

// ---- The goods trade recipe on files that change: the research package and its five promoters run on a temporary copy ----

const root = path.resolve(process.cwd(), "../..");
const PACKAGE = "docs/Raw Data/Trade/geostat-external-trade/2026-10-07";
const ARCHIVE = "data/methodology/source-archives/trade.csv";

/** The promoters in the order the repository runs them (each later one reads the accepted output of an earlier one). */
const PROMOTERS = [
  { name: "overview", csv: "data/imports/trade-overview-annual.csv", prepare: (dir: string, mode: "write" | "check") => prepareTradeOverviewData(dir, mode) },
  { name: "partners", csv: "data/imports/trade-partners-annual.csv", prepare: (dir: string, mode: "write" | "check") => prepareTradePartnersData(dir, mode) },
  { name: "products", csv: "data/imports/trade-products-annual.csv", prepare: (dir: string, mode: "write" | "check") => prepareTradeProductsData(dir, mode) },
  { name: "domestic", csv: "data/imports/trade-domestic-annual.csv", prepare: (dir: string, mode: "write" | "check") => prepareTradeDomesticData(dir, mode) },
  { name: "composition", csv: "data/imports/trade-composition-annual.csv", prepare: (dir: string, mode: "write" | "check") => prepareTradeCompositionData(dir, mode) },
] as const;
type Promoter = (typeof PROMOTERS)[number];
const OUTPUTS = [
  ...PROMOTERS.flatMap(promoter => [promoter.csv, `data/reports/trade-${promoter.name}-validation.json`]),
  "data/imports/trade-products-catalogue.csv", "data/taxonomy/trade-partners.json", "data/taxonomy/trade-domestic.json", "data/taxonomy/trade-composition.json",
];

const temporary: string[] = [];
afterEach(() => { delete process.env.DATA_REVIEWED_AT; });
afterAll(async () => { await Promise.all(temporary.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))); });

/** A temporary copy of the research package, its source-archives register, the extra-year helper and everything the promoters read and replace. */
const copyTradeRoot = () => copyRoot(temporary, root, "trade-run-", [PACKAGE, ARCHIVE, "docs/Raw Data/_tools/extra_year.py", "data/localization/en/labels.json", ...OUTPUTS]);

/** The research package regenerated from its archived workbooks: `prepare.py --write`, then the independent reader. */
function rebuildTradePackage(dir: string) {
  run("python3", ["prepare.py", "--write"], path.join(dir, PACKAGE));
  run("python3", ["verify_independent.py"], path.join(dir, PACKAGE));
}

async function promoteAll(dir: string, reviewedAt: string) {
  process.env.DATA_REVIEWED_AT = reviewedAt;
  for (const promoter of PROMOTERS) await promoter.prepare(dir, "write");
}

type Row = Awaited<ReturnType<typeof csvRows>>[number];
const keyOf = (row: Row) => `${row.entity_id ?? "national"}|${row.indicator_id}|${row.year}`;
const seriesOf = (row: Row) => `${row.entity_id ?? "national"}|${row.indicator_id}`;
const lastYear = (rows: Row[]) => Math.max(...rows.map(row => Number(row.year)));
const report = async (dir: string, promoter: Promoter) => JSON.parse(await fs.readFile(path.join(dir, `data/reports/trade-${promoter.name}-validation.json`), "utf8"));

describe("trade runs on a file with one more year, with no code edit", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await copyTradeRoot();
    // Geostat's January edition: the overview's starred year complete (still starred), one more year on every other goods sheet.
    run("python3", ["-I", path.join(dir, PACKAGE, "one_more_year.py"), dir], dir);
    rebuildTradePackage(dir);
    await promoteAll(dir, "2027-01-20");
  }, 900_000);

  test.each(PROMOTERS.map(promoter => [promoter.name, promoter] as const))("trade %s runs on a file with one more year, with no code edit", async (_, promoter) => {
    const committed = await csvRows(root, promoter.csv), next = await csvRows(dir, promoter.csv);
    const last = lastYear(committed), before = new Map(committed.map(row => [keyOf(row), row]));
    for (const row of next.filter(row => before.has(keyOf(row)))) {
      const old = before.get(keyOf(row))!;
      expect([row.value_usd, row.publication_status, row.last_reviewed_at], keyOf(row)).toEqual([old.value_usd, old.publication_status, old.last_reviewed_at]);
    }
    expect(next.filter(row => !before.has(keyOf(row))).length).toBe(next.length - committed.length);
    const added = next.filter(row => !before.has(keyOf(row)));
    const lastYearRows = new Map(committed.filter(row => Number(row.year) === last).map(row => [seriesOf(row), row]));
    expect(added.map(seriesOf).sort()).toEqual([...lastYearRows.keys()].sort());
    for (const row of added) {
      expect(row).toMatchObject({ year: String(last + 1), last_reviewed_at: "2027-01-20" });
      // The fixture copies the last whole year's cells into the new year, so every derived figure repeats too.
      expect(new Decimal(row.value_usd).eq(lastYearRows.get(seriesOf(row))!.value_usd), keyOf(row)).toBe(true);
    }
    expect(await report(dir, promoter)).toMatchObject({ status: "passed", reviewedAt: "2027-01-20" });
    expect((await report(dir, promoter)).years.at(-1)).toBe(last + 1);
  }, 120_000);

  test("a preliminary whole year is served as preliminary, and that clears when Geostat drops the star", async () => {
    const overview = PROMOTERS[0], committed = await csvRows(root, overview.csv), last = lastYear(committed);
    const newest = (rows: Row[]) => rows.filter(row => Number(row.year) === last + 1);
    // Every new national row is preliminary because the file stars the year; the earlier years keep their status.
    const january = await csvRows(dir, overview.csv);
    expect(newest(january).length).toBeGreaterThan(0);
    expect(new Set(newest(january).map(row => row.publication_status))).toEqual(new Set(["preliminary"]));
    expect(new Set(january.filter(row => Number(row.year) <= last).map(row => row.publication_status))).toEqual(new Set(["unspecified"]));
    // A later edition prints the same figures without the star.
    run("python3", ["-I", "-c", [
      "import importlib.util,sys", "from pathlib import Path",
      "spec=importlib.util.spec_from_file_location('one_more_year',sys.argv[1]); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
      "root=Path(sys.argv[2]); file=root/m.PACKAGE/m.OVERVIEW; data=m.complete_starred_year(file.read_bytes(),final=True)",
      "file.write_bytes(data); m._record_new_bytes(root,{m.OVERVIEW:data})",
    ].join("\n"), path.join(dir, PACKAGE, "one_more_year.py"), dir], dir);
    rebuildTradePackage(dir);
    process.env.DATA_REVIEWED_AT = "2027-03-01";
    await overview.prepare(dir, "write");
    const confirmed = await csvRows(dir, overview.csv), earlier = new Map(january.map(row => [keyOf(row), row]));
    expect(confirmed.map(keyOf)).toEqual(january.map(keyOf));
    expect(new Set(confirmed.map(row => row.publication_status))).toEqual(new Set(["unspecified"]));
    // The status change is a change of the row: its review date moves; no other row's does, and no value moves.
    expect(confirmed.filter(row => row.last_reviewed_at !== earlier.get(keyOf(row))!.last_reviewed_at).map(keyOf).sort()).toEqual(newest(january).map(keyOf).sort());
    expect(newest(confirmed).every(row => row.last_reviewed_at === "2027-03-01")).toBe(true);
    expect(confirmed.every(row => row.value_usd === earlier.get(keyOf(row))!.value_usd)).toBe(true);
  }, 900_000);
});

describe("trade on the archived files", () => {
  let dir: string;
  beforeAll(async () => { dir = await copyTradeRoot(); }, 300_000);

  test("trade re-run on unchanged files is byte-identical", async () => {
    // Fingerprints, not the bytes: a deep comparison of tens of megabytes takes longer than the runs.
    const fingerprint = (base: string, file: string) => fs.readFile(path.join(base, file)).then(bytes => createHash("sha256").update(bytes).digest("hex"));
    const read = () => Promise.all(OUTPUTS.map(file => fingerprint(dir, file)));
    await promoteAll(dir, "2027-02-01");
    const first = await read();
    await promoteAll(dir, "2027-03-15");
    expect(await read()).toEqual(first);
    for (const [index, file] of OUTPUTS.entries()) expect(first[index], file).toBe(await fingerprint(root, file));
  }, 1_200_000);

  test("a part year adds nothing: the starred months after the last whole year are not served", async () => {
    const overview = await report(dir, PROMOTERS[0]), last = overview.years.at(-1) as number;
    // The archived overview prints the current year as a starred column of a few months.
    const book = XLSX.read(await fs.readFile(path.join(dir, PACKAGE, "official/FTrade_1995-2026.xlsx")), { type: "buffer" });
    const headings = Object.entries(book.Sheets[overview.sourceLayout.sheet]!).filter(([cell]) => /^[A-Z]+4$/.test(cell)).map(([, cell]) => String((cell as XLSX.CellObject).v).trim());
    expect(headings).toContain(`${last + 1}*`);
    expect(Object.keys(overview.sourceLayout.columns).map(Number).at(-1)).toBe(last);
    for (const promoter of PROMOTERS) expect(lastYear(await csvRows(dir, promoter.csv)), promoter.name).toBeLessThanOrEqual(last);
  }, 60_000);

  test("trade stops when the new files no longer carry a published row", async () => {
    for (const promoter of PROMOTERS) {
      const file = path.join(dir, promoter.csv), csv = await fs.readFile(file, "utf8");
      const [, first] = csv.split("\n");
      // A row the files do not carry: the first row moved to a year before any Geostat publishes.
      await fs.writeFile(file, `${csv.trimEnd()}\n${first!.replace(/(^|,)\d{4}(?=,)/, "$11990")}\n`);
      await expect(promoter.prepare(dir, "write"), promoter.name).rejects.toThrow(/no longer carry 1 published observation[\s\S]*1990[\s\S]*no official row is removed/);
      await fs.writeFile(file, csv);
    }
  }, 900_000);
});

test("trade moves a row's review date when Geostat revises a past value, and no other row's", async () => {
  const dir = await copyTradeRoot();
  const partners = PROMOTERS[1], committed = await csvRows(root, partners.csv);
  const target = committed.find(row => row.role === "detail" && row.year === "2015" && row.indicator_id === "trade.exports")!;
  const [[sourceId, sheet, cell]] = JSON.parse(target.source_refs) as [string, string, string][];
  const manifest = JSON.parse(await fs.readFile(path.join(dir, PACKAGE, "full-source-manifest.json"), "utf8")) as { source_id: string; local_file: string }[];
  const local = manifest.find(source => source.source_id === sourceId)!.local_file;
  // Half a dollar more (the cell is in thousands): inside every published-sum tolerance, so no new discrepancy appears.
  const revised = new Decimal(target.source_value).plus("0.0005").toFixed();
  const bytes = reviseCell(await fs.readFile(path.join(dir, PACKAGE, local)), sheet, cell, revised);
  await fs.writeFile(path.join(dir, PACKAGE, local), bytes);
  // The archive row of the file follows it, as the update tool leaves it.
  await updateArchiveRow(path.join(dir, ARCHIVE), `${PACKAGE}/${local}`, bytes);
  rebuildTradePackage(dir);
  await promoteAll(dir, "2027-01-20");
  for (const promoter of PROMOTERS) {
    const before = new Map((await csvRows(root, promoter.csv)).map(row => [keyOf(row), row])), next = await csvRows(dir, promoter.csv);
    expect(next.map(keyOf).sort(), promoter.name).toEqual([...before.keys()].sort());
    const moved = next.filter(row => row.last_reviewed_at !== before.get(keyOf(row))!.last_reviewed_at).map(keyOf);
    const changed = next.filter(row => row.value_usd !== before.get(keyOf(row))!.value_usd).map(keyOf);
    expect(moved, promoter.name).toEqual(changed);
    // Only figures of that partner in that year: its re-exports on the Domestic exports page are computed from the revised exports too.
    expect(moved.filter(key => !key.endsWith("|2015") || key.split("|")[0]!.split(".").at(-1) !== target.entity_id.split(".").at(-1)), promoter.name).toEqual([]);
  }
  const next = await csvRows(dir, partners.csv), moved = next.filter(row => row.last_reviewed_at === "2027-01-20");
  // The revised cell's row and the partner's turnover and balance computed from it, in that year only.
  expect(moved.map(row => row.indicator_id).sort()).toEqual(["trade.balance", "trade.exports", "trade.turnover"]);
  expect(moved.every(row => row.entity_id === target.entity_id && row.year === "2015")).toBe(true);
  expect(moved.find(row => row.indicator_id === "trade.exports")).toMatchObject({ source_value: revised, value_usd: new Decimal(revised).mul(1000).toFixed() });
}, 900_000);
