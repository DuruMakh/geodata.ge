import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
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
    expect(change.changedValues.map((v) => v.column)).toEqual(["value"]);
    expect(change.detailChanges).toMatchObject([{ column: "status", rows: 1 }]);
  });

  test("a removed official row is counted", () => {
    const change = compareCsv("cpi.csv", csv("cpi,yoy,2026-08,5.0,published,A1,x", "cpi,yoy,2026-09,4.0,published,A1,x"), csv("cpi,yoy,2026-09,4.0,published,A1,x"));
    expect(change).toMatchObject({ status: "changed", removedRows: 1 });
  });

  test("two rows with the same identity cannot be compared, which is a stop", () => {
    const before = "﻿series_id,period,value\na,2026,1\na,2026,2\n";
    const after = "﻿series_id,period,value\na,2026,1\na,2026,3\n";
    expect(compareCsv("x.csv", before, after)).toMatchObject({ status: "uncomparable", changedValues: [] });
  });

  test("a changed source or vintage is a detail of the same row, not a removal", () => {
    const head = "year,indicator_id,value,basis,source_id,vintage,last_reviewed_at";
    const change = compareCsv("ca.csv", `${head}\n2024,ca,-1.5,actual,nbg-2025,2025-03,x\n2025,ca,-2.0,planned,nbg-2025,2025-03,x\n`,
      `${head}\n2024,ca,-1.5,actual,nbg-2026,2026-03,x\n2025,ca,-2.2,actual,nbg-2026,2026-03,x\n`);
    expect(change).toMatchObject({ status: "changed", removedRows: 0, addedRows: 0 });
    expect(change.changedValues.map((v) => [v.key, v.column, v.before, v.after])).toEqual([["2025 · ca", "value", "-2.0", "-2.2"]]);
    expect(change.detailChanges.map((d) => [d.column, d.rows])).toEqual([["basis", 1], ["source_id", 2], ["vintage", 2]]);
  });

  test("any figure column is compared, not only the usual names", () => {
    const head = "category_id,year,weight_pct,source_id";
    const change = compareCsv("w.csv", `${head}\nfood,2025,30.0,s\n`, `${head}\nfood,2025,36.0,s\n`);
    expect(change.changedValues).toMatchObject([{ key: "food · 2025", column: "weight_pct", pct: 20, flagged: true }]);
  });

  test("a label edit in a catalogue is listed, not a removal", () => {
    const head = "product_id,coicop_code,label_en,label_ka";
    const change = compareCsv("p.csv", `${head}\np1,01.1,Bread,პური\n`, `${head}\np1,01.1,Wheat bread,პური\n`);
    expect(change).toMatchObject({ status: "changed", removedRows: 0 });
    expect(change.detailChanges).toMatchObject([{ column: "label_en", rows: 1, examples: [{ key: "p1", before: "Bread", after: "Wheat bread" }] }]);
  });

  test("a new column does not hide a removed row", () => {
    const change = compareCsv("c.csv", "series_id,period,value\na,2025,1\na,2026,2\n", "series_id,period,value,note\na,2026,2,n\n");
    expect(change).toMatchObject({ status: "changed", removedRows: 1, addedColumns: ["note"], removedColumns: [] });
  });

  test("a file that comes back empty removes every row", () => {
    const change = compareCsv("c.csv", "series_id,period,value\na,2025,1\na,2026,2\n", "");
    expect(change).toMatchObject({ removedRows: 2, rowsAfter: 0 });
  });

  test("a change in the columns that identify a row cannot be compared", () => {
    const change = compareCsv("c.csv", "series_id,period,value\na,2025,1\n", "series_id,period,sex,value\na,2025,total,1\n");
    expect(change.status).toBe("uncomparable");
  });

  test("every current import file has a unique row identity", () => {
    const dir = path.resolve(__dirname, "../../../../../data/imports");
    const files = readdirSync(dir).filter((name) => name.endsWith(".csv"));
    expect(files.length).toBeGreaterThan(90);
    const uncomparable = files.filter((name) => {
      const text = readFileSync(path.join(dir, name), "utf8");
      return compareCsv(name, text, text).status !== "unchanged";
    });
    expect(uncomparable).toEqual([]);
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

  test("names the removed rows and the files that cannot be compared under STOP, and summarises detail changes", () => {
    const md = renderChangeReport([
      compareCsv("c.csv", csv("cpi,yoy,2026-08,5.0,published,A1,x", "cpi,yoy,2026-09,4.0,published,A1,x"), csv("cpi,yoy,2026-09,4.0,published,A1,x")),
      compareCsv("d.csv", "series_id,period,value\na,2026,1\na,2026,2\n", "series_id,period,value\na,2026,1\na,2026,2\n"),
      compareCsv("p.csv", "product_id,label_en\np1,Bread\np2,Milk\n", "product_id,label_en\np1,Wheat bread\np2,Whole milk\n"),
    ], "t");
    const stop = md.slice(md.indexOf("STOP"), md.indexOf("## Changes"));
    expect(stop).toMatch(/c\.csv: 1 row removed: cpi · yoy · 2026-08/);
    expect(stop).toMatch(/d\.csv: cannot be compared/);
    expect(md).toMatch(/p\.csv: details changed\n  - label_en changed on 2 rows \(p1: Bread → Wheat bread; p2: Milk → Whole milk\)/);
  });
});
