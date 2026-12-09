import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { LIVE_METHODOLOGY_IDS } from "../../../lib/methodology/types";
import { readUpdateRegister, validateUpdateRegister, type UpdateRegisterRow } from "../../../lib/data/sourceUpdates/register";

const root = path.resolve(process.cwd(), "../..");
const scripts = async () => JSON.parse(await fs.readFile(path.join(process.cwd(), "package.json"), "utf8")).scripts as Record<string, string>;

const row = (overrides: Partial<UpdateRegisterRow>): UpdateRegisterRow => ({
  dataset_id: "business", topic_en: "Business", topic_ka: "ბიზნესი", publisher: "geostat", frequency: "annual",
  site_granularity: "annual", usual_release: "early March", calendar_match: ["Activities of Enterprises"],
  discovery: "geostat_category", category_pages: ["https://www.geostat.ge/en/modules/categories/326"],
  recipe: ["data:prepare-business"], handling: "auto_prepare", notes: "", ...overrides,
});

describe("update register", () => {
  test("has exactly one row per live methodology dataset", async () => {
    const ids = (await readUpdateRegister(root)).map(r => r.dataset_id).sort();
    expect(ids).toEqual([...LIVE_METHODOLOGY_IDS].sort());
  });

  test("every recipe is an npm script", async () => {
    const [rows, npmScripts] = [await readUpdateRegister(root), await scripts()];
    expect(() => validateUpdateRegister(rows, npmScripts)).not.toThrow();
  });

  test("rejects an unknown recipe", () => {
    const rows = LIVE_METHODOLOGY_IDS.map(id => row({ dataset_id: id, recipe: id === "business" ? ["data:prepare-nope"] : ["data:prepare-business"] }));
    expect(() => validateUpdateRegister(rows, { "data:prepare-business": "x" })).toThrow(/data:prepare-nope/);
  });

  test("geostat_category rows need at least one category page", () => {
    const rows = LIVE_METHODOLOGY_IDS.map(id => row({ dataset_id: id, category_pages: id === "business" ? [] : row({}).category_pages }));
    expect(() => validateUpdateRegister(rows, { "data:prepare-business": "x" })).toThrow(/category page/);
  });

  test("category pages must be geostat category URLs", () => {
    const bad = LIVE_METHODOLOGY_IDS.map(id => row({ dataset_id: id, category_pages: id === "business" ? ["https://example.com/x"] : row({}).category_pages }));
    expect(() => validateUpdateRegister(bad, { "data:prepare-business": "x" })).toThrow(/example\.com/);
    const good = LIVE_METHODOLOGY_IDS.map(id => row({ dataset_id: id }));
    expect(() => validateUpdateRegister(good, { "data:prepare-business": "x" })).not.toThrow();
  });

  test("notify_only for budget datasets", async () => {
    const rows = await readUpdateRegister(root);
    for (const id of ["expenditure", "revenue", "municipalities", "debt"]) expect(rows.find(r => r.dataset_id === id)?.handling).toBe("notify_only");
  });
});
