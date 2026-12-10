import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import Decimal from "decimal.js";
import * as XLSX from "xlsx";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { copyRoot, csvRows, reviseCell, runInBackground, updateArchiveRow } from "../../helpers/recipeFixtures";
import { prepareTradeCompositionData } from "../../../lib/data/tradeComposition/prepareTradeComposition";
import { prepareTradeDomesticData } from "../../../lib/data/tradeDomestic/prepareTradeDomestic";
import { prepareTradeOverviewData } from "../../../lib/data/tradeOverview/prepareTradeOverview";
import { prepareTradePartnersData } from "../../../lib/data/tradePartners/prepareTradePartners";
import { prepareTradeProductsData } from "../../../lib/data/tradeProducts/prepareTradeProducts";
import { prepareTradeServicesData } from "../../../lib/data/tradeServices/prepareTradeServices";

// ---- The trade recipe on files that change: the research package and its six promoters run on temporary copies ----
// A package rebuild takes about two minutes, so one rebuilt copy serves the new-year, revision and preliminary tests, and
// the rebuilds run beside the tests on the archived files (Python in its own processes, the promoters in this one).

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
  { name: "services", csv: "data/imports/trade-services-annual.csv", prepare: (dir: string, mode: "write" | "check") => prepareTradeServicesData(dir, mode) },
] as const;
type Promoter = (typeof PROMOTERS)[number];
const OUTPUTS = [
  ...PROMOTERS.flatMap(promoter => [promoter.csv, `data/reports/trade-${promoter.name}-validation.json`]),
  "data/imports/trade-products-catalogue.csv", "data/taxonomy/trade-partners.json", "data/taxonomy/trade-domestic.json", "data/taxonomy/trade-composition.json", "data/taxonomy/trade-services.json",
];

const temporary: string[] = [], running: Promise<unknown>[] = [];
afterAll(async () => {
  // A failed test can leave a rebuild running in a copy: it finishes before the copies go.
  await Promise.allSettled(running);
  await Promise.all(temporary.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
}, 600_000);

/** A temporary copy of the research package, its source-archives register, the extra-year helper and everything the promoters read and replace, from the repository or from another copy. */
const copyTradeRoot = (from = root) => copyRoot(temporary, from, "trade-run-", [PACKAGE, ARCHIVE, "docs/Raw Data/_tools/extra_year.py", "data/localization/en/labels.json", ...OUTPUTS]);
const python = (dir: string, args: string[]) => runInBackground("python3", args, path.join(dir, PACKAGE));

/** The research package regenerated from its archived workbooks: `prepare.py --write`, then the independent reader. */
async function rebuildTradePackage(dir: string) {
  await python(dir, ["prepare.py", "--write"]);
  await python(dir, ["verify_independent.py"]);
}

// Each promoter reads its review date from DATA_REVIEWED_AT, so the runs on the different copies take turns.
let promoting: Promise<unknown> = Promise.resolve();
function promote(dir: string, reviewedAt: string | null, promoters: readonly Promoter[] = PROMOTERS): Promise<void> {
  const turn = promoting.then(async () => {
    if (reviewedAt) process.env.DATA_REVIEWED_AT = reviewedAt;
    try {
      for (const promoter of promoters) await promoter.prepare(dir, "write");
    } finally {
      delete process.env.DATA_REVIEWED_AT;
    }
  });
  promoting = turn.catch(() => undefined);
  return turn;
}

type Row = Awaited<ReturnType<typeof csvRows>>[number];
const keyOf = (row: Row) => `${row.entity_id ?? "national"}|${row.indicator_id}|${row.year}`;
const seriesOf = (row: Row) => `${row.entity_id ?? "national"}|${row.indicator_id}`;
const lastYear = (rows: Row[]) => Math.max(...rows.map(row => Number(row.year)));
const report = async (dir: string, promoter: Promoter) => JSON.parse(await fs.readFile(path.join(dir, `data/reports/trade-${promoter.name}-validation.json`), "utf8"));

// ---- Geostat's January edition, run once: the overview's starred year complete (still starred), one more year on every
// other goods sheet and on the services tables (whose copied year repeats the recorded services discrepancies, which the helper
// records as a person would), and a revised past value (one partner's exports in 2015, half a dollar more) ----

/** The partner cell the January edition revises, and the rows the revision may move: that partner's figures in that year. */
type Revision = { target: Row; value: string; moves: (key: string) => boolean };
let january: Promise<{ dir: string; revision: Revision }>, confirmed: Promise<string>;

async function januaryEdition() {
  const dir = await copyTradeRoot();
  const target = (await csvRows(root, PROMOTERS[1].csv)).find(row => row.role === "detail" && row.year === "2015" && row.indicator_id === "trade.exports")!;
  const [[sourceId, sheet, cell]] = JSON.parse(target.source_refs) as [string, string, string][];
  const manifest = JSON.parse(await fs.readFile(path.join(dir, PACKAGE, "full-source-manifest.json"), "utf8")) as { source_id: string; local_file: string }[];
  const local = manifest.find(source => source.source_id === sourceId)!.local_file;
  // Inside every published-sum tolerance (the cell is in thousands), so no new discrepancy appears. Revised before the
  // new year is added, while the sheet still has the name the row cites.
  const value = new Decimal(target.source_value).plus("0.0005").toFixed();
  const bytes = reviseCell(await fs.readFile(path.join(dir, PACKAGE, local)), sheet, cell, value);
  await fs.writeFile(path.join(dir, PACKAGE, local), bytes);
  // The archive row of the file follows it, as the update tool leaves it.
  await updateArchiveRow(path.join(dir, ARCHIVE), `${PACKAGE}/${local}`, bytes);
  await python(dir, ["-I", path.join(dir, PACKAGE, "one_more_year.py"), dir]);
  await python(dir, ["prepare.py", "--write"]);
  await promote(dir, "2027-01-20", [PROMOTERS[0]]);
  const code = target.entity_id.split(".").at(-1);
  // A later edition starts from this one: copied before the independent reader writes its evidence here.
  return { dir, later: await copyTradeRoot(dir), revision: { target, value, moves: (key: string) => key.endsWith("|2015") && key.split("|")[0]!.split(".").at(-1) === code } };
}

beforeAll(() => {
  const prepared = januaryEdition();
  january = prepared.then(async ({ dir, revision }) => {
    await python(dir, ["verify_independent.py"]);
    await promote(dir, "2027-01-20", PROMOTERS.slice(1));
    return { dir, revision };
  });
  // A later edition prints the same figures without the star.
  confirmed = prepared.then(async ({ later }) => {
    await python(later, ["-I", "-c", [
      "import importlib.util,sys", "from pathlib import Path",
      "spec=importlib.util.spec_from_file_location('one_more_year',sys.argv[1]); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
      "root=Path(sys.argv[2]); file=root/m.PACKAGE/m.OVERVIEW; data=m.complete_starred_year(file.read_bytes(),final=True)",
      "file.write_bytes(data); m._record_new_bytes(root,{m.OVERVIEW:data})",
    ].join("\n"), path.join(later, PACKAGE, "one_more_year.py"), later]);
    await rebuildTradePackage(later);
    await promote(later, "2027-03-01", [PROMOTERS[0]]);
    return later;
  });
  // Awaited by the tests that need them; a failure is theirs, not an unhandled rejection.
  for (const edition of [january, confirmed]) { edition.catch(() => undefined); running.push(edition); }
});

describe("trade on the archived files", () => {
  let dir: string;
  beforeAll(async () => { dir = await copyTradeRoot(); }, 300_000);

  test("trade re-run on unchanged files is byte-identical", async () => {
    // Fingerprints, not the bytes: a deep comparison of tens of megabytes takes longer than the runs.
    const fingerprint = (base: string, file: string) => fs.readFile(path.join(base, file)).then(bytes => createHash("sha256").update(bytes).digest("hex"));
    const read = () => Promise.all(OUTPUTS.map(file => fingerprint(dir, file)));
    await promote(dir, "2027-02-01");
    const first = await read();
    await promote(dir, "2027-03-15");
    expect(await read()).toEqual(first);
    for (const [index, file] of OUTPUTS.entries()) expect(first[index], file).toBe(await fingerprint(root, file));
  }, 600_000);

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
      await expect(promote(dir, null, [promoter]), promoter.name).rejects.toThrow(/no longer carry 1 published observation[\s\S]*1990[\s\S]*no official row is removed/);
      await fs.writeFile(file, csv);
    }
  }, 600_000);
});

describe("trade on Geostat's next editions", () => {
  test.each(PROMOTERS.map(promoter => [promoter.name, promoter] as const))("trade %s runs on a file with one more year, with no code edit", async (_, promoter) => {
    const { dir, revision } = await january;
    const committed = await csvRows(root, promoter.csv), next = await csvRows(dir, promoter.csv);
    const last = lastYear(committed), before = new Map(committed.map(row => [keyOf(row), row]));
    for (const row of next.filter(row => before.has(keyOf(row)))) {
      const old = before.get(keyOf(row))!;
      // The revised partner's 2015 figures move with the revision (the next test pins which); their status does not.
      if (revision.moves(keyOf(row))) expect(row.publication_status, keyOf(row)).toBe(old.publication_status);
      else expect([row.value_usd, row.publication_status, row.last_reviewed_at], keyOf(row)).toEqual([old.value_usd, old.publication_status, old.last_reviewed_at]);
    }
    expect(next.filter(row => !before.has(keyOf(row))).length).toBe(next.length - committed.length);
    const added = next.filter(row => !before.has(keyOf(row)));
    const lastYearRows = new Map(committed.filter(row => Number(row.year) === last).map(row => [seriesOf(row), row]));
    expect(added.map(seriesOf).sort()).toEqual([...lastYearRows.keys()].sort());
    for (const row of added) {
      expect(row).toMatchObject({ year: String(last + 1), last_reviewed_at: "2027-01-20" });
      // The fixture copies the last whole year's cells into the new year, so every derived figure repeats too, and a
      // published dash stays unavailable.
      const copied = lastYearRows.get(seriesOf(row))!.value_usd;
      expect(row.value_usd === "" || copied === "" ? row.value_usd === copied : new Decimal(row.value_usd).eq(copied), keyOf(row)).toBe(true);
    }
    expect(await report(dir, promoter)).toMatchObject({ status: "passed", reviewedAt: "2027-01-20" });
    expect((await report(dir, promoter)).years.at(-1)).toBe(last + 1);
  }, 600_000);

  test("trade moves a row's review date when Geostat revises a past value, and no other row's", async () => {
    const { dir, revision } = await january;
    for (const promoter of PROMOTERS) {
      const before = new Map((await csvRows(root, promoter.csv)).map(row => [keyOf(row), row]));
      // Every published row is still there (the new year's rows are the previous test's).
      const next = (await csvRows(dir, promoter.csv)).filter(row => before.has(keyOf(row)));
      expect(next.length, promoter.name).toBe(before.size);
      const moved = next.filter(row => row.last_reviewed_at !== before.get(keyOf(row))!.last_reviewed_at).map(keyOf);
      const changed = next.filter(row => row.value_usd !== before.get(keyOf(row))!.value_usd).map(keyOf);
      expect(moved, promoter.name).toEqual(changed);
      // Only figures of that partner in that year: its re-exports on the Domestic exports page are computed from the revised exports too.
      expect(moved.filter(key => !revision.moves(key)), promoter.name).toEqual([]);
    }
    const committed = new Set((await csvRows(root, PROMOTERS[1].csv)).map(keyOf));
    const moved = (await csvRows(dir, PROMOTERS[1].csv)).filter(row => committed.has(keyOf(row)) && row.last_reviewed_at === "2027-01-20");
    // The revised cell's row and the partner's turnover and balance computed from it, in that year only.
    expect(moved.map(row => row.indicator_id).sort()).toEqual(["trade.balance", "trade.exports", "trade.turnover"]);
    expect(moved.every(row => row.entity_id === revision.target.entity_id && row.year === "2015")).toBe(true);
    expect(moved.find(row => row.indicator_id === "trade.exports")).toMatchObject({ source_value: revision.value, value_usd: new Decimal(revision.value).mul(1000).toFixed() });
  }, 600_000);

  test("trade services carries a discrepancy the new year repeats as a recorded hold, listed in its report", async () => {
    const { dir } = await january;
    const committed = await report(root, PROMOTERS[5]), next = await report(dir, PROMOTERS[5]), last = committed.years.at(-1) as number;
    const holds = (value: { outsideScopeHolds: Record<string, string>[] }) => value.outsideScopeHolds.map(hold => `${hold.check} ${hold.flow} ${hold.year} ${hold.item_id}`);
    // Today's holds stay; the copied year's type-country imports differ as last year's did (transport, travel and the total).
    const repeated = committed.outsideScopeHolds.filter((hold: Record<string, string>) => hold.year === String(last)).map((hold: Record<string, string>) => `${hold.check} ${hold.flow} ${last + 1} ${hold.item_id}`);
    expect(repeated).toHaveLength(3);
    expect(holds(next)).toEqual([...holds(committed), ...repeated]);
    expect(next).toMatchObject({ outsideScopeHoldCount: committed.outsideScopeHoldCount + repeated.length, researchPackageStatus: "requires_source_resolution", years: [...committed.years, last + 1] });
  }, 600_000);

  test("a preliminary whole year is served as preliminary, and that clears when Geostat drops the star", async () => {
    const overview = PROMOTERS[0], committed = await csvRows(root, overview.csv), last = lastYear(committed);
    const newest = (rows: Row[]) => rows.filter(row => Number(row.year) === last + 1);
    // Every new national row is preliminary because the file stars the year; the earlier years keep their status.
    const januaryRows = await csvRows((await january).dir, overview.csv);
    expect(newest(januaryRows).length).toBeGreaterThan(0);
    expect(new Set(newest(januaryRows).map(row => row.publication_status))).toEqual(new Set(["preliminary"]));
    expect(new Set(januaryRows.filter(row => Number(row.year) <= last).map(row => row.publication_status))).toEqual(new Set(["unspecified"]));
    const later = await confirmed;
    const confirmedRows = await csvRows(later, overview.csv), earlier = new Map(januaryRows.map(row => [keyOf(row), row]));
    expect(confirmedRows.map(keyOf)).toEqual(januaryRows.map(keyOf));
    expect(new Set(confirmedRows.map(row => row.publication_status))).toEqual(new Set(["unspecified"]));
    // The status change is a change of the row: its review date moves; no other row's does, and no value moves.
    expect(confirmedRows.filter(row => row.last_reviewed_at !== earlier.get(keyOf(row))!.last_reviewed_at).map(keyOf).sort()).toEqual(newest(januaryRows).map(keyOf).sort());
    expect(newest(confirmedRows).every(row => row.last_reviewed_at === "2027-03-01")).toBe(true);
    expect(confirmedRows.every(row => row.value_usd === earlier.get(keyOf(row))!.value_usd)).toBe(true);
  }, 600_000);
});
