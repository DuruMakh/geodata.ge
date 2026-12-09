import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { loadServedElectricityBuyersData, toClientElectricityBuyersData } from "../../lib/data/electricityBuyers/importElectricityBuyers";
import { prepareElectricityBuyersData } from "../../lib/data/electricityBuyers/prepareElectricityBuyers";
import { ELECTRICITY_BUYERS_TOTAL_ID, type ElectricityBuyersData } from "../../lib/data/electricityBuyers/types";
import { validateElectricityBuyersData } from "../../lib/data/electricityBuyers/validation";

const repositoryRoot = path.resolve(process.cwd(), "../..");
const TOTALS: Record<number, string> = { 2019: "2863.5", 2020: "2438.1", 2021: "3554.5", 2022: "3725.9", 2023: "2778.7", 2024: "3142.1", 2025: "3429.8" };
const temps: string[] = [];
afterEach(async () => { await Promise.all(temps.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

const copy = (data: ElectricityBuyersData): ElectricityBuyersData => ({ entities: data.entities.map(e => ({ ...e })), facts: data.facts.map(f => ({ ...f })) });

test("loads 2019-2025 with ESCO's totals", async () => {
  const { facts } = await loadServedElectricityBuyersData();
  expect([...new Set(facts.map(f => f.year))].sort()).toEqual([2019, 2020, 2021, 2022, 2023, 2024, 2025]);
  expect(Object.fromEntries(facts.filter(f => f.entityId === ELECTRICITY_BUYERS_TOTAL_ID).map(f => [f.year, f.value]))).toEqual(TOTALS);
  expect(facts.find(f => f.entityId === "electricity_buyer.zestafoni_ferroalloy_plant" && f.year === 2025)?.value).toBe("850.5");
});

test("names the companies in Georgian with the latest ESCO spelling and the total first", async () => {
  const { entities } = await loadServedElectricityBuyersData();
  expect(entities[0]).toEqual({ id: ELECTRICITY_BUYERS_TOTAL_ID, kind: "total", labelKa: "ყველა პირდაპირი მომხმარებელი" });
  expect(entities.find(e => e.id === "electricity_buyer.georgian_cement")?.labelKa).toBe("ქართული ცემენტი");
});

test("client data drops power stations' own use", async () => {
  const data = await loadServedElectricityBuyersData();
  const stations = data.entities.filter(e => e.kind === "station").map(e => e.id);
  expect(stations).toContain("electricity_buyer.gardabani_tpp_2");
  const client = toClientElectricityBuyersData(data);
  expect(client.entities.some(e => e.kind === "station")).toBe(false);
  expect(client.facts.some(f => stations.includes(f.entityId))).toBe(false);
  expect(client.facts.find(f => f.entityId === "electricity_buyer.bfdc" && f.year === 2019)?.value).toBe(534.2);
});

test.each(["duplicate", "negative", "year outside 2019-2025", "unknown entity", "rows miss the total"])("validation rejects %s", async change => {
  const data = copy(await loadServedElectricityBuyersData());
  const row = data.facts.find(f => f.entityId === "electricity_buyer.rustavi_azot" && f.year === 2025)!;
  if (change === "duplicate") data.facts.push({ ...row });
  if (change === "negative") row.value = "-1.0";
  if (change === "year outside 2019-2025") row.year = 2026;
  if (change === "unknown entity") row.entityId = "electricity_buyer.atlantis";
  if (change === "rows miss the total") row.value = "330.6";
  expect(() => validateElectricityBuyersData(data)).toThrow();
});

test("check mode passes on the repository and catches a hand edit of the served CSV", async () => {
  await expect(prepareElectricityBuyersData(repositoryRoot, "check")).resolves.toBeUndefined();
  const root = await mkdtemp(path.join(tmpdir(), "electricity-buyers-"));
  temps.push(root);
  for (const part of ["data/imports/electricity-buyers-annual.csv", "data/reports/electricity-buyers-validation.json", "data/taxonomy/electricity-buyers.json", "data/localization/en/labels.json", "docs/Raw Data/EnergyFood/esco-direct-buyers"]) {
    await cp(path.join(repositoryRoot, part), path.join(root, part), { recursive: true });
  }
  const csv = path.join(root, "data/imports/electricity-buyers-annual.csv");
  await writeFile(csv, (await readFile(csv, "utf8")).replace(",2025,230.6,", ",2025,231.6,"));
  await expect(prepareElectricityBuyersData(root, "check")).rejects.toThrow(/stale/);
});
