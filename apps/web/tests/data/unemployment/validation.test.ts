import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { loadUnemploymentFacts } from "../../../lib/data/unemployment/importUnemployment";
import { prepareUnemploymentData } from "../../../lib/data/unemployment/prepareUnemployment";
import { assertCompleteUnemploymentCoverage, validateUnemploymentFacts } from "../../../lib/data/unemployment/validation";
import type { UnemploymentObservation } from "../../../lib/data/unemployment/types";

let facts: UnemploymentObservation[];
beforeAll(async () => { facts = await loadUnemploymentFacts(); });

test("serves every primary observation with official final-year headline precision", () => {
  // 216 + 54 + 3,100 = 3,370 in the 2025 edition; a new year only adds rows
  const supplementalYears = new Set(facts.filter(f => f.dimension === "education").map(f => f.year)).size;
  expect(supplementalYears).toBeGreaterThanOrEqual(6);
  expect(facts.filter(f => f.dimension === "education")).toHaveLength(36 * supplementalYears);
  expect(facts.filter(f => f.dimension === "long_term")).toHaveLength(9 * supplementalYears);
  expect(facts.length).toBeGreaterThanOrEqual(3370);
  expect(facts.filter(f => !["education", "long_term"].includes(f.dimension)).length).toBeGreaterThanOrEqual(3100);
  const national = facts.filter(f => f.dimension === "national" && f.year === 2025);
  expect(national.find(f => f.indicatorId === "unemployment_rate")?.publishedValue).toBe("13.9");
  expect(national.find(f => f.indicatorId === "unemployed")?.publishedValue).toBe("224.0");
  expect(facts.filter(f => f.dimension === "education" && (f.unit !== "percent" || f.groupId === "education.no_education"))).toEqual([]);
});

test("regional employment status covers all eleven modern regions only from 2020", () => {
  const status = facts.filter(f => f.dimension === "region" && ["hired", "self_employed"].includes(f.indicatorId));
  const last = Math.max(...facts.map(f => f.year));
  const years = Array.from({ length: last - 2019 }, (_, i) => 2020 + i);
  expect(status).toHaveLength(22 * years.length); // 132 for 2020–2025
  expect(new Set(status.map(f => f.groupId))).toHaveLength(11);
  expect(status.every(f => f.role === "primary" && f.groupId.startsWith("region.") && f.sourceId === "geostat_lfs_annual_region")).toBe(true);
  for (const groupId of new Set(status.map(f => f.groupId))) for (const indicatorId of ["hired", "self_employed"]) {
    expect(status.filter(f => f.groupId === groupId && f.indicatorId === indicatorId).map(f => f.year).sort()).toEqual(years);
  }
  expect(status.find(f => f.groupId === "region.tbilisi" && f.year === 2025 && f.indicatorId === "hired")).toMatchObject({ value: "361.23065568749558", publishedValue: "361.2", sourceSheet: "1", sourceCell: "C286" });
  expect(status.find(f => f.groupId === "region.tbilisi" && f.year === 2025 && f.indicatorId === "self_employed")).toMatchObject({ value: "78.29143011189538", publishedValue: "78.3", sourceSheet: "1", sourceCell: "C287" });
});

test("regional employment-status coverage rejects a missing child or invented earlier year", () => {
  const child = facts.find(f => f.dimension === "region" && f.groupId === "region.tbilisi" && f.year === 2020 && f.indicatorId === "hired")!;
  expect(child).toBeDefined();
  expect(() => assertCompleteUnemploymentCoverage(facts.filter(f => f !== child))).toThrow(/coverage/i);
  expect(() => assertCompleteUnemploymentCoverage([...facts, { ...child, year: 2019 }])).toThrow(/coverage/i);
});

test("regional employment-status sums must reconcile with the corresponding national categories", () => {
  const child = facts.find(f => f.dimension === "region" && f.groupId === "region.tbilisi" && f.year === 2025 && f.indicatorId === "hired")!;
  expect(child).toBeDefined();
  const changed = facts.map(f => f === child ? { ...f, value: "361.33065568749558", publishedValue: "361.3" } : f);
  expect(() => validateUnemploymentFacts(changed)).toThrow(/region employment status sum/i);
});

test("rejects a missing entire historical group-year instead of inferring shorter coverage", () => {
  const missing = facts.filter(f => !(f.groupId === "age.15_24" && f.year === 2014));
  expect(() => assertCompleteUnemploymentCoverage(missing)).toThrow(/coverage/i);
});

test("rejects duplicate observation identities", () => {
  expect(() => validateUnemploymentFacts([...facts, facts[0]])).toThrow(/duplicate/i);
});

test("rejects exchanged long-term percentages with different denominators", () => {
  const rate = facts.find(f => f.dimension === "long_term" && f.groupId === "georgia" && f.year === 2025 && f.indicatorId === "long_term_unemployment_rate")!;
  const share = facts.find(f => f.dimension === "long_term" && f.groupId === "georgia" && f.year === 2025 && f.indicatorId === "long_term_unemployed_share")!;
  const changed = facts.map(f => f === rate ? { ...f, value: share.value, publishedValue: share.publishedValue } : f === share ? { ...f, value: rate.value, publishedValue: rate.publishedValue } : f);
  expect(() => validateUnemploymentFacts(changed)).toThrow(/long.term.*denominator/i);
});

test("rejects a count that no longer reconciles with its matching labour force", () => {
  const changed = facts.map(f => f.dimension === "national" && f.year === 2025 && f.indicatorId === "unemployed" ? { ...f, value: "225", publishedValue: "225.0" } : f);
  expect(() => validateUnemploymentFacts(changed)).toThrow(/identity|rate/i);
});

describe("a new edition needs no code change", () => {
  const root = path.resolve(process.cwd(), "../..");
  const research = "docs/Raw Data/Unemployment/geostat-labour-force-annual";

  test("a year more in the package's coverage is accepted, and only then", () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "unemployment-edition-"));
    try {
      fs.mkdirSync(path.join(copy, research), { recursive: true });
      for (const name of ["coverage.csv", "supplemental-coverage.csv"]) fs.copyFileSync(path.join(root, research, name), path.join(copy, research, name));
      const last = Math.max(...facts.map(f => f.year));
      const next = facts.filter(f => f.year === last).map(f => ({ ...f, year: last + 1 }));
      expect(() => validateUnemploymentFacts([...facts, ...next])).not.toThrow(); // no year bound in the arithmetic checks
      expect(() => assertCompleteUnemploymentCoverage([...facts, ...next], copy)).toThrow(/coverage/i);
      // The package's coverage files as the recipe writes them for a workbook one year longer
      const edit = (name: string, change: (text: string) => string) => fs.writeFileSync(path.join(copy, research, name), change(fs.readFileSync(path.join(copy, research, name), "utf8")));
      edit("coverage.csv", text => text.replace(new RegExp(`,${last},(\\d+),(.*\\|${last})$`, "gm"), (_, n: string, years: string) => `,${last + 1},${Number(n) + 1},${years}|${last + 1}`));
      edit("supplemental-coverage.csv", text => text.replace(new RegExp(`,${last},(\\d+)$`, "gm"), (_, n: string) => `,${last + 1},${Number(n) + 1}`));
      expect(() => assertCompleteUnemploymentCoverage([...facts, ...next], copy)).not.toThrow();
      expect(() => assertCompleteUnemploymentCoverage(facts, copy)).toThrow(/coverage/i);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });

  test("the promoter checks a package against that package's own coverage", async () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "unemployment-root-"));
    try {
      fs.cpSync(path.join(root, research), path.join(copy, research), { recursive: true });
      fs.mkdirSync(path.join(copy, "data/imports"), { recursive: true });
      for (const name of ["unemployment-annual.csv", "unemployment-education-annual.csv", "unemployment-long-term-annual.csv", "unemployment-employment-status-annual.csv"]) {
        fs.copyFileSync(path.join(root, "data/imports", name), path.join(copy, "data/imports", name));
      }
      await expect(prepareUnemploymentData(copy, "check")).resolves.toBeUndefined();
      fs.writeFileSync(path.join(copy, research, "supplemental-coverage.csv"), fs.readFileSync(path.join(copy, research, "supplemental-coverage.csv"), "utf8").replace(/,2025,6$/m, ",2026,7"));
      await expect(prepareUnemploymentData(copy, "check")).rejects.toThrow(/coverage/i);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });
});
