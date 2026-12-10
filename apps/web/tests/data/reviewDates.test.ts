import { afterEach, describe, expect, test } from "vitest";
import { serializeBomCsvRows } from "../../lib/data/csvEscape";
import { inferKeyColumns, keepReviewDates, refuseRemovedRows, reviewDateToday } from "../../lib/data/reviewDates";

const csv = (rows: (string | number | null)[][]) => serializeBomCsvRows(rows);
const HEADERS = ["year", "indicator_id", "value", "unit", "source_sheet", "source_cell", "last_reviewed_at"];
const OLD = csv([
  HEADERS,
  [2023, "gdp.total", "100.5", "million_gel", "GDP", "C5", "2026-09-11"],
  [2024, "gdp.total", "110", "million_gel", "GDP", "D5", "2026-09-11"],
  [2024, "gdp.growth", "-2", "percent", "GDP", "D6", "2026-09-11"],
]);

describe("inferKeyColumns", () => {
  test("leaves out provenance, numeric measures and labels; keeps year and ids", () => {
    const rows = [
      { year: "2024", indicator_id: "a", value: "1", label_en: "A", value_status: "numeric", source_cell: "B2", last_reviewed_at: "x" },
      { year: "2024", indicator_id: "b", value: "", label_en: "B", value_status: "blank", source_cell: "B3", last_reviewed_at: "x" },
    ];
    expect(inferKeyColumns(Object.keys(rows[0]!), rows)).toEqual(["year", "indicator_id"]);
  });

  test("a numeric code column stays in the key", () => {
    const rows = [{ municipality_code: "05", year: "2024", value: "1" }, { municipality_code: "06", year: "2024", value: "2" }];
    expect(inferKeyColumns(["municipality_code", "year", "value"], rows)).toEqual(["municipality_code", "year"]);
  });

  test("throws when the inferred key does not tell rows apart", () => {
    const rows = [{ year: "2024", value: "1" }, { year: "2024", value: "2" }];
    expect(() => inferKeyColumns(["year", "value"], rows)).toThrow(/key/);
  });
});

describe("keepReviewDates", () => {
  test("keeps the previous date on rows whose data did not change, even when the source cell moved", () => {
    const rows = [
      [2023, "gdp.total", "100.5", "million_gel", "GDP", "D5", "2026-12-10"],
      [2024, "gdp.total", "111", "million_gel", "GDP", "E5", "2026-12-10"],
      [2025, "gdp.total", "120", "million_gel", "GDP", "F5", "2026-12-10"],
    ];
    expect(keepReviewDates(OLD, HEADERS, rows).map(r => r.at(-1))).toEqual(["2026-09-11", "2026-12-10", "2026-12-10"]);
  });

  test("a re-run on unchanged data gives the previous CSV byte for byte", () => {
    const rows = [
      [2023, "gdp.total", "100.5", "million_gel", "GDP", "C5", "2027-01-20"],
      [2024, "gdp.total", "110", "million_gel", "GDP", "D5", "2027-01-20"],
      [2024, "gdp.growth", "-2", "percent", "GDP", "D6", "2027-01-20"],
    ];
    expect(csv([HEADERS, ...keepReviewDates(OLD, HEADERS, rows)])).toBe(OLD);
  });

  test("a new publication vintage with the same figure keeps the date", () => {
    const headers = ["year", "series_id", "value_usd", "vintage", "last_reviewed_at"];
    const previous = csv([headers, [2024, "ca.balance", "-5", "2026-09-30", "2026-10-10"]]);
    expect(keepReviewDates(previous, headers, [[2024, "ca.balance", "-5", "2026-11-30", "2026-12-10"]])[0]!.at(-1)).toBe("2026-10-10");
  });

  test("numbers written differently but equal count as unchanged", () => {
    const rows = [[2023, "gdp.total", "100.50", "million_gel", "GDP", "C5", "2027-01-20"]];
    expect(keepReviewDates(OLD, HEADERS, rows)[0]!.at(-1)).toBe("2026-09-11");
  });

  test("each row keeps its own new date when it changed (per-row dates)", () => {
    const rows = [
      [2024, "gdp.total", "999", "million_gel", "GDP", "D5", "2026-12-10"],
      [2024, "gdp.growth", "-3", "percent", "GDP", "D6", "2026-12-11"],
    ];
    expect(keepReviewDates(OLD, HEADERS, rows).map(r => r.at(-1))).toEqual(["2026-12-10", "2026-12-11"]);
  });

  test("with no previous CSV, or no review-date column, rows pass through", () => {
    const rows = [[2024, "gdp.total", "1", "million_gel", "GDP", "D5", "2026-12-10"]];
    expect(keepReviewDates(null, HEADERS, rows)).toEqual(rows);
    const noDate = [[2024, "x", "1"]];
    expect(keepReviewDates(csv([["year", "id", "value"], [2024, "x", "2"]]), ["year", "id", "value"], noDate)).toEqual(noDate);
  });
});

describe("reviewDateToday", () => {
  afterEach(() => { delete process.env.DATA_REVIEWED_AT; });
  test("is the Tbilisi date, or DATA_REVIEWED_AT when set", () => {
    expect(reviewDateToday(new Date("2026-12-10T21:30:00Z"))).toBe("2026-12-11");
    process.env.DATA_REVIEWED_AT = "2027-01-20";
    expect(reviewDateToday()).toBe("2027-01-20");
  });
});

describe("refuseRemovedRows", () => {
  const key = ["year", "indicator_id"];
  test("stops when a row of the CSV being replaced is missing, and names it", () => {
    const rows = [[2023, "gdp.total", "100.5", "million_gel", "GDP", "C5", "x"], [2024, "gdp.total", "110", "million_gel", "GDP", "D5", "x"]];
    expect(() => refuseRemovedRows(OLD, HEADERS, rows, key, "GDP")).toThrow(/GDP: 1 row .*2024 gdp\.growth/);
  });
  test("lets the same rows, new rows and a first run through", () => {
    const rows = [[2023, "gdp.total", "1", "u", "s", "c", "x"], [2024, "gdp.total", "1", "u", "s", "c", "x"], [2024, "gdp.growth", "1", "u", "s", "c", "x"], [2025, "gdp.total", "1", "u", "s", "c", "x"]];
    expect(() => refuseRemovedRows(OLD, HEADERS, rows, key, "GDP")).not.toThrow();
    expect(() => refuseRemovedRows(null, HEADERS, [], key, "GDP")).not.toThrow();
  });
});
