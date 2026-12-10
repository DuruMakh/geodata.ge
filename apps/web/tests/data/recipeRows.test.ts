import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { assertNoOfficialRowRemoved, capturedOnFromArchive, readPreviousCsv, stampReviewDates } from "../../lib/data/recipeRows";

const headers = ["series_id", "year", "value", "last_reviewed_at"];
const previous = "﻿series_id,year,value,last_reviewed_at\na,2020,1,2026-01-01\na,2021,2,2026-01-01\n";
const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))); });

async function root(files: Record<string, string>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recipe-rows-"));
  temporary.push(dir);
  for (const [relative, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
    await fs.writeFile(path.join(dir, relative), content);
  }
  return dir;
}

test("readPreviousCsv returns the text as written, or null when the file does not exist", async () => {
  const dir = await root({ "data/imports/x.csv": previous });
  expect(await readPreviousCsv(dir, "data/imports/x.csv")).toBe(previous);
  expect(await readPreviousCsv(dir, "data/imports/missing.csv")).toBeNull();
});

test("assertNoOfficialRowRemoved passes when every previous key is still there, new keys are fine, and no previous CSV is fine", () => {
  const rows = [["a", 2020, "1", "x"], ["a", 2021, "2", "x"], ["a", 2022, "3", "x"]];
  expect(() => assertNoOfficialRowRemoved(previous, headers, rows, ["series_id", "year"], "The new files")).not.toThrow();
  expect(() => assertNoOfficialRowRemoved(null, headers, [], ["series_id", "year"], "The new files")).not.toThrow();
});

test("assertNoOfficialRowRemoved names the count and the first missing key", () => {
  expect(() => assertNoOfficialRowRemoved(previous, headers, [["a", 2020, "1", "x"]], ["series_id", "year"], "The new files"))
    .toThrow("The new files no longer carry 1 published observation(s), first a 2021; no official row is removed");
  expect(() => assertNoOfficialRowRemoved(previous, headers, [], ["series_id", "year"], "The new files")).toThrow(/carry 2 .*first a 2020;/);
});

test("assertNoOfficialRowRemoved lets go only of the series a person approved removing", () => {
  const two = "\uFEFFseries_id,year,value,last_reviewed_at\na,2020,1,2026-01-01\nb,2020,2,2026-01-01\nc,2020,3,2026-01-01\n";
  const approved = { keyColumns: ["series_id"], keys: new Set(["b"]) };
  expect(() => assertNoOfficialRowRemoved(two, headers, [["a", 2020, "1", "x"], ["c", 2020, "3", "x"]], ["series_id", "year"], "The new files", approved)).not.toThrow();
  expect(() => assertNoOfficialRowRemoved(two, headers, [["a", 2020, "1", "x"]], ["series_id", "year"], "The new files", approved))
    .toThrow("The new files no longer carry 1 published observation(s), first c 2020; no official row is removed");
  expect(() => assertNoOfficialRowRemoved(two, headers, [["a", 2020, "1", "x"], ["c", 2020, "3", "x"]], ["series_id", "year"], "The new files")).toThrow(/first b 2020;/);
});

test("assertNoOfficialRowRemoved rejects a key column the headers do not have", () => {
  expect(() => assertNoOfficialRowRemoved(previous, headers, [], ["nope"], "The new files")).toThrow(/unknown key column nope/);
});

test("stampReviewDates keeps the old date on unchanged rows and the stamped date on changed and new rows", () => {
  const rows = [["a", 2020, "1", "2027-01-20"], ["a", 2021, "5", "2027-01-20"], ["a", 2022, "3", "2027-01-20"]];
  const stamped = stampReviewDates(previous, headers, rows, ["series_id", "year"]);
  expect(stamped.dates).toEqual(["2026-01-01", "2027-01-20", "2027-01-20"]);
  expect(stamped.rows.map(row => row.at(-1))).toEqual(stamped.dates);
  expect(stamped.reviewedAt).toBe("2027-01-20");
});

test("stampReviewDates reports the previous date as reviewedAt when nothing changed, and passes rows through with no previous CSV", () => {
  expect(stampReviewDates(previous, headers, [["a", 2020, "1", "2027-01-20"], ["a", 2021, "2", "2027-01-20"]], ["series_id", "year"]).reviewedAt).toBe("2026-01-01");
  const fresh = stampReviewDates(null, headers, [["a", 2020, "1", "2027-01-20"]], ["series_id", "year"]);
  expect(fresh).toEqual({ rows: [["a", 2020, "1", "2027-01-20"]], dates: ["2027-01-20"], reviewedAt: "2027-01-20" });
});

test("stampReviewDates needs a last_reviewed_at column", () => {
  expect(() => stampReviewDates(null, ["a"], [["x"]], ["a"])).toThrow(/last_reviewed_at/);
});

test("capturedOnFromArchive returns the latest retrieval date of the listed files, whichever archive CSV holds them", async () => {
  const dir = await root({
    "data/methodology/source-archives/one.csv": "﻿repository_source_path,retrieved_at\nfiles/a.xlsx,2026-06-01\nfiles/b.xlsx,2026-11-13\n",
    "data/methodology/source-archives/two.csv": "repository_source_path,retrieved_at\nfiles/c.xlsx,2026-12-01\n",
  });
  expect(await capturedOnFromArchive(dir, ["files/a.xlsx", "files/b.xlsx"])).toBe("2026-11-13");
  expect(await capturedOnFromArchive(dir, ["files/a.xlsx", "files/c.xlsx"])).toBe("2026-12-01");
});

test("capturedOnFromArchive stops on a file with no row or no date", async () => {
  const dir = await root({ "data/methodology/source-archives/one.csv": "repository_source_path,retrieved_at\nfiles/a.xlsx,2026-06-01\nfiles/nodate.xlsx,\n" });
  await expect(capturedOnFromArchive(dir, ["files/a.xlsx", "files/missing.xlsx"])).rejects.toThrow(/files\/missing\.xlsx/);
  await expect(capturedOnFromArchive(dir, ["files/nodate.xlsx"])).rejects.toThrow(/retrieval date/);
});
