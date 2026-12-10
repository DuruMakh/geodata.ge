import { describe, expect, test } from "vitest";
import { compareCsv, renderChangeReport } from "../../../lib/data/sourceUpdates/changeReport";

const HEADER = "series_id,measure,period,value,status,source_locator,last_reviewed_at";
const csv = (...rows: string[]) => `﻿${HEADER}\n${rows.join("\n")}\n`;

describe("compareCsv", () => {
  test("a moved review date or cell locator alone is no change", () => {
    const change = compareCsv("cpi.csv", csv("cpi,yoy,2026-09,5.5,published,A1,2026-10-17"), csv("cpi,yoy,2026-09,5.5,published,B7,2026-12-09"));
    expect(change.status).toBe("unchanged");
  });

  test("BOM and Windows line endings alone are no change", () => {
    const before = csv("cpi,yoy,2026-09,5.5,published,A1,2026-10-17");
    const after = before.replace("﻿", "").replaceAll("\n", "\r\n");
    expect(compareCsv("cpi.csv", before, after).status).toBe("unchanged");
  });

  test("lists added rows and their periods", () => {
    const change = compareCsv("cpi.csv", csv("cpi,yoy,2026-09,5.5,published,A1,x"),
      csv("cpi,yoy,2026-09,5.5,published,A1,x", "cpi,yoy,2026-10,5.8,published,A2,x", "cpi,yoy,2026-11,5.9,published,A3,x"));
    expect(change).toMatchObject({ status: "changed", addedRows: 2, removedRows: 0, changedValues: [], addedPeriods: ["2026-10", "2026-11"] });
  });

  test("a revised value carries its percentage and is flagged over 10%", () => {
    const change = compareCsv("cpi.csv", csv("cpi,yoy,2026-08,5.0,published,A1,x", "cpi,yoy,2026-09,4.0,published,A1,x"),
      csv("cpi,yoy,2026-08,5.1,published,A1,x", "cpi,yoy,2026-09,4.8,published,A1,x"));
    expect(change.changedValues.map((v) => [v.key, v.before, v.after, v.pct, v.flagged])).toEqual([
      ["cpi · yoy · 2026-09", "4.0", "4.8", 20, true],
      ["cpi · yoy · 2026-08", "5.0", "5.1", 2, false],
    ]);
  });

  test("a sign flip is flagged and a non-numeric change has no percentage", () => {
    const change = compareCsv("cpi.csv", csv("cpi,mom,2026-08,0.1,published,A1,x", "cpi,mom,2026-09,,published,A1,x"),
      csv("cpi,mom,2026-08,-0.1,published,A1,x", "cpi,mom,2026-09,0.3,published,A1,x"));
    const byPeriod = Object.fromEntries(change.changedValues.map((v) => [v.key.split(" · ")[2], v]));
    expect(byPeriod["2026-08"]).toMatchObject({ flagged: true });
    expect(byPeriod["2026-09"]).toMatchObject({ before: "", after: "0.3", pct: null, flagged: true });
  });

  test("a status change is a revision of that row, not a removal", () => {
    const change = compareCsv("cpi.csv", csv("cpi,yoy,2026-09,,not_published,A1,x"), csv("cpi,yoy,2026-09,4.0,published,A1,x"));
    expect(change).toMatchObject({ status: "changed", removedRows: 0, addedRows: 0 });
    expect(change.changedValues.map((v) => v.column)).toEqual(["value", "status"]);
  });

  test("a removed official row is counted", () => {
    const change = compareCsv("cpi.csv", csv("cpi,yoy,2026-08,5.0,published,A1,x", "cpi,yoy,2026-09,4.0,published,A1,x"), csv("cpi,yoy,2026-09,4.0,published,A1,x"));
    expect(change).toMatchObject({ status: "changed", removedRows: 1 });
  });

  test("a file without a clean key reports row counts, never a false revision", () => {
    const before = "﻿name,value\na,1\na,2\n";
    const after = "﻿name,value\na,1\na,3\n";
    expect(compareCsv("x.csv", before, after)).toMatchObject({ status: "unkeyed", rowsBefore: 2, rowsAfter: 2, changedValues: [] });
  });

  test("new and deleted files", () => {
    expect(compareCsv("new.csv", null, csv("cpi,yoy,2026-09,5.5,published,A1,x")).status).toBe("added_file");
    expect(compareCsv("old.csv", csv("cpi,yoy,2026-09,5.5,published,A1,x"), null).status).toBe("removed_file");
  });

  test("a year column is summarised like a period", () => {
    const head = "indicator_id,year,value,last_reviewed_at";
    expect(compareCsv("y.csv", `${head}\ngdp,2024,1,x\n`, `${head}\ngdp,2024,1,x\ngdp,2025,2,x\n`).addedPeriods).toEqual(["2025"]);
  });
});

describe("renderChangeReport", () => {
  test("puts removals first as a stop, then revisions, then additions, and skips unchanged files", () => {
    const md = renderChangeReport([
      compareCsv("a.csv", csv("cpi,yoy,2026-08,5.0,published,A1,x"), csv("cpi,yoy,2026-08,5.0,published,A1,x")),
      compareCsv("b.csv", csv("cpi,yoy,2026-08,5.0,published,A1,x"), csv("cpi,yoy,2026-08,6.0,published,A1,x", "cpi,yoy,2026-09,6.1,published,A1,x")),
      compareCsv("c.csv", csv("cpi,yoy,2026-08,5.0,published,A1,x"), csv()),
    ], "Change report — test");
    expect(md.split("\n")[0]).toBe("# Change report — test");
    expect(md).not.toMatch(/a\.csv/);
    expect(md.indexOf("STOP")).toBeLessThan(md.indexOf("b.csv"));
    expect(md).toMatch(/c\.csv: 1 row removed/);
    expect(md).toMatch(/b\.csv: 1 row added \(2026-09\), 1 value revised/);
    expect(md).toMatch(/cpi · yoy · 2026-08: value 5\.0 → 6\.0 \(\+20\.0%\) ⚠/);
  });
});
