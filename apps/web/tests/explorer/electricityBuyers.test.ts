import { beforeAll, describe, expect, test } from "vitest";
import { getMessages } from "../../lib/i18n/messages.server";
import { getPresentation } from "../../lib/i18n/presentation.server";
import type { Presentation } from "../../lib/i18n/types";
import { loadServedElectricityBuyersData, toClientElectricityBuyersData } from "../../lib/data/electricityBuyers/importElectricityBuyers";
import { ELECTRICITY_BUYERS_TOTAL_ID, type ClientElectricityBuyersData } from "../../lib/data/electricityBuyers/types";
import { buildElectricityBuyersModel, ELECTRICITY_BUYERS_SECTIONS, ELECTRICITY_BUYERS_TOP, OTHER_COMPANIES_ID } from "../../lib/explorer/electricityBuyers";
import { DEFAULT_ELECTRICITY_BUYERS_STATE, electricityBuyersCrawlStates, parseElectricityBuyersHash, serializeElectricityBuyersHash, type ElectricityBuyersState } from "../../lib/explorer/electricityBuyersState";
import { buildElectricityBuyersWorkbookModel } from "../../lib/explorer/electricityBuyersWorkbook";
import type { WorkbookPublicSource } from "../../lib/explorer/workbookModel";

let data: ClientElectricityBuyersData, ka: Presentation, en: Presentation;
beforeAll(async () => {
  data = toClientElectricityBuyersData(await loadServedElectricityBuyersData());
  ka = { locale: "ka", englishLabels: {}, messages: await getMessages("ka", ["energyFood", "workbook"]) };
  en = await getPresentation("en", ["energyFood", "workbook"], data.entities.map(entity => entity.id));
});
const state = (change: Partial<ElectricityBuyersState> = {}): ElectricityBuyersState => ({ ...DEFAULT_ELECTRICITY_BUYERS_STATE, ...change });
const ZESTAFONI = "electricity_buyer.zestafoni_ferroalloy_plant", AI_TECH = "electricity_buyer.ai_tech_solutions", BFDC = "electricity_buyer.bfdc";

test("the page sits under Energy and food and names 20 companies", () => {
  expect(ELECTRICITY_BUYERS_SECTIONS.map(section => section.href)).toEqual(["/explorer/energy-food/electricity-users"]);
  expect(ELECTRICITY_BUYERS_TOP).toBe(20);
});

describe("default model", () => {
  test("lists the total, the end year's 20 largest companies and Other companies", () => {
    const model = buildElectricityBuyersModel(data, state(), ka);
    expect(model.range).toMatchObject({ start: 2019, end: 2025 });
    expect(model.series).toHaveLength(22);
    expect(model.series[0].id).toBe(ELECTRICITY_BUYERS_TOTAL_ID);
    expect(model.series.at(-1)!.id).toBe(OTHER_COMPANIES_ID);
    expect(model.series.at(-1)!.label).toBe("სხვა კომპანიები");
    expect(model.selectedIds).toEqual([ELECTRICITY_BUYERS_TOTAL_ID]);
    expect(model.unit).toMatchObject({ divisor: 1, decimals: 1, label: "გვტ.სთ" });
    expect(model.ranking).toHaveLength(20);
    expect(model.ranking[0]).toMatchObject({ entityId: ZESTAFONI, valueUsd: 850.5, rank: 1 });
    expect(model.ranking[1]).toMatchObject({ entityId: AI_TECH, valueUsd: 450.2 });
    expect(model.ranking[19]).toMatchObject({ entityId: "electricity_buyer.rmg_gold", valueUsd: 21, rank: 20 });
    const named = model.ranking.reduce((sum, row) => sum + row.valueUsd!, 0);
    expect(named).toBeCloseTo(3179.3, 1);
    expect(model.other!.valueUsd).toBeCloseTo(3429.8 - named, 6);
    expect(model.other!.valueUsd).toBeCloseTo(250.5, 1);
    expect(model.ranking[0].share).toBeCloseTo(850.5 / 3429.8, 9);
    expect(model.other!.share).toBeCloseTo(model.other!.valueUsd! / 3429.8, 9);
    expect(model.valuesByEntity[OTHER_COMPANIES_ID][2025]).toBeCloseTo(model.other!.valueUsd!, 6);
  });

  test("a company missing from a year's list is blank, not zero", () => {
    const model = buildElectricityBuyersModel(data, state({ selectedIds: [AI_TECH] }), ka);
    for (const year of [2019, 2020, 2021, 2022, 2023, 2024]) expect(model.valuesByEntity[AI_TECH][year]).toBeNull();
    expect(model.valuesByEntity[AI_TECH][2025]).toBe(450.2);
  });

  test("an earlier end year ranks that year's companies and recomputes Other companies", () => {
    const model = buildElectricityBuyersModel(data, state({ range: { kind: "manual", start: 2019, end: 2021 } }), ka);
    expect(model.years).toEqual([2019, 2020, 2021]);
    expect(model.ranking[0]).toMatchObject({ entityId: ZESTAFONI, valueUsd: 947.9 });
    expect(model.ranking.find(row => row.entityId === BFDC)).toMatchObject({ label: "ბი ეფ დი სი", valueUsd: 433.6 });
    expect(model.ranking.some(row => row.entityId === AI_TECH)).toBe(false);
    const named = model.ranking.reduce((sum, row) => sum + row.valueUsd!, 0);
    expect(model.other!.valueUsd).toBeCloseTo(3554.5 - named, 6);
  });
});

test("a tie at 20th is named by label and a zero-use company never is", () => {
  const companies = Array.from({ length: 22 }, (_, index) => ({ id: `electricity_buyer.c${index}`, kind: "company" as const, labelKa: index === 19 ? "ბ" : index === 20 ? "ა" : `კ${index}` }));
  const value = (index: number) => index < 19 ? 100 - index : index < 21 ? 10 : 0;
  const synthetic: ClientElectricityBuyersData = {
    entities: [{ id: ELECTRICITY_BUYERS_TOTAL_ID, kind: "total", labelKa: "სულ" }, ...companies],
    facts: [{ entityId: ELECTRICITY_BUYERS_TOTAL_ID, year: 2025, value: 2000 }, ...companies.map((company, index) => ({ entityId: company.id, year: 2025, value: value(index) }))],
  };
  const model = buildElectricityBuyersModel(synthetic, state(), ka);
  expect(model.ranking.at(-1)!.label).toBe("ა");
  expect(model.ranking.map(row => row.entityId)).not.toContain("electricity_buyer.c21");
  // The AI tables still carry the zero ESCO printed.
  const all = buildElectricityBuyersModel(synthetic, state(), ka, Infinity);
  expect(all.series.map(row => row.id)).toContain("electricity_buyer.c21");
});

test("Other companies carries no floating-point noise", () => {
  const model = buildElectricityBuyersModel(data, state(), ka);
  for (const value of Object.values(model.valuesByEntity[OTHER_COMPANIES_ID])) if (value !== null) expect(Number(value.toFixed(3))).toBe(value);
});

test("both languages name the same companies when two tie at 20th", () => {
  // In 2023 GTM Group and IDS Borjomi both used 19.4 GWh, 20th and 21st.
  const end2023 = state({ range: { kind: "manual", start: 2019, end: 2023 } });
  const ids = (presentation: Presentation) => buildElectricityBuyersModel(data, end2023, presentation).ranking.map(row => row.entityId);
  expect(ids(en)).toEqual(ids(ka));
});

test("a saved view keeps only ids the page offers", () => {
  const parsed = parseElectricityBuyersHash("#sel=electricity_buyer.total,electricity_buyer.not_a_company&view=line", data);
  expect(parsed.selectedIds).toEqual([ELECTRICITY_BUYERS_TOTAL_ID]);
  const round = parseElectricityBuyersHash(`#${serializeElectricityBuyersHash(state({ mode: "table", selectedIds: [ELECTRICITY_BUYERS_TOTAL_ID, ZESTAFONI, OTHER_COMPANIES_ID], range: { kind: "manual", start: 2020, end: 2022 } }))}`, data);
  expect(round).toEqual({ mode: "table", selectedIds: [ELECTRICITY_BUYERS_TOTAL_ID, ZESTAFONI, OTHER_COMPANIES_ID], range: { kind: "manual", start: 2020, end: 2022 } });
  expect(parseElectricityBuyersHash("", data)).toEqual(DEFAULT_ELECTRICITY_BUYERS_STATE);
});

test("the AI tables list every company of every year and no Other companies", () => {
  const [crawl, ...rest] = electricityBuyersCrawlStates(data);
  expect(rest).toEqual([]);
  const model = buildElectricityBuyersModel(data, crawl, ka, Infinity);
  const companies = data.entities.filter(entity => entity.kind === "company").map(entity => entity.id);
  expect(data.entities.some(entity => entity.kind === "station")).toBe(false);
  expect(model.years).toEqual([2019, 2020, 2021, 2022, 2023, 2024, 2025]);
  expect(model.other).toBeNull();
  expect(model.series.map(item => item.id)).not.toContain(OTHER_COMPANIES_ID);
  expect(new Set(model.selectedIds)).toEqual(new Set([ELECTRICITY_BUYERS_TOTAL_ID, ...companies]));
  expect(model.valuesByEntity[BFDC][2019]).toBe(534.2);
  expect(model.valuesByEntity[BFDC][2025]).toBeNull();
});

describe("workbook", () => {
  const sources: WorkbookPublicSource[] = [2019, 2020, 2021, 2022, 2023, 2024, 2025].map(year => ({ years: [year], title: `energobalans_${year}_geo.pdf`, organization: "ESCO", downloadHref: `/downloads/methodology/energy-food/files/energobalans_${year}_geo.pdf`, retrievedAt: "2026-12-09" }));

  test("carries the selected rows in GWh with the ESCO files of the years shown", () => {
    const model = buildElectricityBuyersWorkbookModel({ data, sources, siteOrigin: "https://fiscal.ge", state: state({ selectedIds: [ELECTRICITY_BUYERS_TOTAL_ID, ZESTAFONI], range: { kind: "manual", start: 2024, end: 2025 } }) }, en);
    expect(model.filename).toContain("electricity-users");
    expect(model.readable.rows.map(row => row.label)).toEqual(["All direct buyers", en.englishLabels[ZESTAFONI]]);
    expect(model.readable.subtitle).toContain("GWh");
    expect(model.analysis.rows.map(row => row[3])).toEqual([3142.1, expect.any(Number), 3429.8, 850.5]);
    expect(model.analysis.headers[3]).toBe("GWh");
    const kaModel = buildElectricityBuyersWorkbookModel({ data, sources, siteOrigin: "https://fiscal.ge", state: state() }, ka);
    expect(kaModel.analysis.headers[3]).toBe("გვტ.სთ");
    expect(model.sources.map(source => source.title)).toEqual(["energobalans_2024_geo.pdf", "energobalans_2025_geo.pdf"]);
  });

  test("an empty selection exports nothing", () => {
    const model = buildElectricityBuyersWorkbookModel({ data, sources, siteOrigin: "https://fiscal.ge", state: state({ selectedIds: [] }) }, en);
    expect(model.readable.rows).toEqual([]);
    expect(model.sources).toEqual([]);
  });
});
