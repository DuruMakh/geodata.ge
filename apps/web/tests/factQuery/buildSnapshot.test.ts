// apps/web/tests/factQuery/buildSnapshot.test.ts
import { beforeAll, describe, expect, it } from "vitest";
import { buildFactQuerySnapshot } from "../../lib/factQuery/buildSnapshot";
import { AGGREGATE_ONLY_MUNICIPAL_CODES, type FactQuerySnapshot } from "../../lib/factQuery/types";
import { loadTaxonomyFiles } from "../../lib/data/taxonomy";
import { loadSourceDocuments } from "../../lib/data/sources";
import { CRIME_PUBLIC_SOURCES, crimeSourceDocumentId } from "../../lib/data/crime/types";
import { energyFoodBalanceYears, energyFoodPublicSources, energyFoodSourceDocumentId } from "../../lib/data/energyFood/types";
import { loadEnergyFoodFacts } from "../../lib/data/energyFood/importEnergyFood";
import { ENVIRONMENT_PUBLIC_SOURCES, environmentSourceDocumentId } from "../../lib/data/environment/types";
import { HEALTH_PUBLIC_SOURCES, healthSourceDocumentId } from "../../lib/data/health/types";
import { MONEY_BANKS_PUBLIC_SOURCES, moneyBanksSourceDocumentId } from "../../lib/data/moneyBanks/types";
import { EXTERNAL_POSITION_PUBLIC_SOURCES, externalPositionSourceDocumentId } from "../../lib/data/externalPosition/types";
import { BUSINESS_PUBLIC_SOURCES, businessSourceDocumentId } from "../../lib/data/business/types";
import { HOUSING_PUBLIC_SOURCES, housingSourceDocumentId } from "../../lib/data/housing/types";
import { INTERNET_PUBLIC_SOURCES, internetSourceDocumentId } from "../../lib/data/internet/types";
import { EDUCATION_PUBLIC_SOURCES, educationSourceDocumentId } from "../../lib/data/education/types";
import { SOCIAL_PUBLIC_SOURCES, socialSourceDocumentId } from "../../lib/data/social/types";
import { SCIENCE_CULTURE_PUBLIC_SOURCES, scienceCultureSourceDocumentId } from "../../lib/data/scienceCulture/types";
import { TRANSPORT_PUBLIC_SOURCES, transportSourceDocumentId } from "../../lib/data/transport/types";
import { TAX_BREAKS_REFUNDS_PUBLIC_SOURCES, taxBreaksRefundsSourceDocumentId } from "../../lib/data/taxBreaksRefunds/types";
import { testSnapshot } from "../helpers/factQuerySnapshot";

const OPTIONS = { releaseCommit: "test-commit", generatedAt: "2026-08-28T00:00:00.000Z" };

// Every test but the determinism one reads the shared snapshot; that one builds twice on purpose.
let snapshot: FactQuerySnapshot;
beforeAll(() => { snapshot = testSnapshot(OPTIONS); });

describe("buildFactQuerySnapshot", () => {
  it("preserves approved query sources, including the sector growth and volume originals", async () => {
    const sources = await loadSourceDocuments("../../data/sources/source-documents.csv");
    // The nineteen demography canonical inputs (eighteen annual tables, six of them for marriages and divorces, and the census snapshot) supply new fact sources; the
    // package's validation inputs and definitions remain evidence.
    // The seven Wages workbooks, the seven Poverty documents, the 21 Household income and spending documents, the 58 Energy and food sources, the twenty-three Money and banks documents, the 26 Business documents, the 21 Housing archived sources, the 36 Health archived sources, the 22 Crime and justice archived sources, the 14 Labour detail archived sources, the 46 Education documents, the 46 Environment and climate archived sources, the 33 Science and culture archived sources, the 25 Social Service Agency sources, the six Pension Fund sources, the 25 Transport archived sources, the 36 Internet and technology archived sources, the three Tax breaks and refunds originals the page does not read (the English workbook and both reports; the Georgian workbook and the Treasury chart are topic sources), the four Services trade workbooks, the four Trade composition originals and the NBG file listing that located the Foreign debt and Reserves workbooks (source.nbg_api_category_24; the workbooks themselves are topic sources) are registered sources of human explorers only.
    // The 2026 State Budget law (source.mof_2026_budget_law_planned) is the one planned-basis source behind the 2026 Spending plan.
    // ESCO's fifteen electricity balance documents (seven Georgian balances, which are topic sources, their English editions and the page capture) join them.
    expect(sources).toHaveLength(667);
    expect(sources.filter(source => source.sourceId.startsWith("source.geostat_services_")).map(source => source.sourceId).sort()).toEqual([
      "source.geostat_services_georgian_exports_of_services_by_countries",
      "source.geostat_services_georgian_exports_of_services_by_types",
      "source.geostat_services_georgian_imports_of_services_by_countries",
      "source.geostat_services_georgian_imports_of_services_by_types",
    ]);
    // Only the services workbooks the Services trade page's facts cite reach the snapshot.
    expect(snapshot.sources.filter(source => source.sourceId.startsWith("source.geostat_services_")).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => id.startsWith("source.geostat_services_")));
    expect(sources.filter(source => source.sourceId.startsWith("source.geostat_trade_"))).toHaveLength(17);
    const compositionSources = ["source.geostat_trade_export_sitc_2000_2026", "source.geostat_trade_import_sitc_2000_2026", "source.geostat_trade_export_bec_2000_2026", "source.geostat_trade_import_bec_2000_2026"];
    expect(sources.filter(source => compositionSources.includes(source.sourceId)).map(source => source.sourceId).sort()).toEqual([...compositionSources].sort());
    expect(snapshot.sources.filter(source => compositionSources.includes(source.sourceId)).map(source => source.sourceId).sort()).toEqual([...compositionSources].sort());
    // The sources the topic pages' facts cite join them (lib/factQuery/topics/registry.ts), once where they are core sources already.
    expect(snapshot.sources.map(source => source.sourceId).sort()).toEqual([...new Set([...snapshot.topics.sourceIds, ...sources.filter(source => !source.sourceId.startsWith("source.geostat_lfs_") && !source.sourceId.startsWith("source.geostat_transport_") && !source.sourceId.startsWith("source.geostat_trade_") && !source.sourceId.startsWith("source.geostat_services_") && !source.sourceId.startsWith("source.geostat_earnings_") && !source.sourceId.startsWith("source.geostat_fdi_") && !source.sourceId.startsWith("source.geostat_poverty_") && !source.sourceId.startsWith("source.geostat_household_") && !source.sourceId.startsWith("source.geostat_energy_") && !source.sourceId.startsWith("source.esco_balance_") && !source.sourceId.startsWith("source.geostat_housing_") && !source.sourceId.startsWith("source.geostat_ict_") && !source.sourceId.startsWith("source.geostat_food_") && !source.sourceId.startsWith("source.geostat_farming_") && !source.sourceId.startsWith("source.geostat_gdp_use_") && !["source.geostat_agriculture_page", "source.nbg_money_transfers_by_countries", "source.nbg_balance_of_payments_bpm6", "source.geostat_gini", "source.geostat_hies_metadata_2026", "source.mof_gfs_general_government_2002_2025", ...MONEY_BANKS_PUBLIC_SOURCES.map(moneyBanksSourceDocumentId), ...EXTERNAL_POSITION_PUBLIC_SOURCES.map(externalPositionSourceDocumentId), ...BUSINESS_PUBLIC_SOURCES.map(businessSourceDocumentId), ...HEALTH_PUBLIC_SOURCES.map(healthSourceDocumentId), ...CRIME_PUBLIC_SOURCES.map(crimeSourceDocumentId), ...ENVIRONMENT_PUBLIC_SOURCES.map(environmentSourceDocumentId), ...EDUCATION_PUBLIC_SOURCES.map(educationSourceDocumentId), ...SCIENCE_CULTURE_PUBLIC_SOURCES.map(scienceCultureSourceDocumentId), ...SOCIAL_PUBLIC_SOURCES.map(socialSourceDocumentId), ...TRANSPORT_PUBLIC_SOURCES.map(transportSourceDocumentId), ...TAX_BREAKS_REFUNDS_PUBLIC_SOURCES.map(taxBreaksRefundsSourceDocumentId)].includes(source.sourceId)).map(source => source.sourceId)])].sort());
    // Only the trade workbooks a Trade page's facts cite reach the snapshot (the HS4 workbooks of 1995–2014 are not shown).
    expect(snapshot.sources.filter(source => source.sourceId.startsWith("source.geostat_trade_")).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => id.startsWith("source.geostat_trade_")));
    // The 25 Social protection sources (24 SSA tables and the statistics page) are registered, and only those a topic page's facts cite reach the snapshot.
    expect(sources.filter(source => source.sourceId.startsWith("source.ssa_"))).toHaveLength(25);
    const socialIds = SOCIAL_PUBLIC_SOURCES.map(socialSourceDocumentId);
    expect(snapshot.sources.filter(source => socialIds.includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => socialIds.includes(id)));
    // The six Pension Fund sources of the funded pension are registered the same way.
    expect(sources.filter(source => source.sourceId.startsWith("source.pension_fund_"))).toHaveLength(6);
    // A document of the Social protection methodology archive (SSA's page captures and the Pension Fund's documents) reaches it only through a cited source.
    expect(snapshot.sources.filter(source => source.documents.some(document => document.datasetId === "social-protection")).every(source => snapshot.topics.sourceIds.includes(source.sourceId) && socialIds.includes(source.sourceId))).toBe(true);
    // Only the Money and banks and the Business sources a topic page's facts cite reach the snapshot.
    for (const ids of [MONEY_BANKS_PUBLIC_SOURCES.map(moneyBanksSourceDocumentId), BUSINESS_PUBLIC_SOURCES.map(businessSourceDocumentId)]) {
      expect(snapshot.sources.filter(source => ids.includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => ids.includes(id)));
    }
    // Only the Health sources a topic page's facts cite reach the snapshot.
    expect(snapshot.sources.filter(source => HEALTH_PUBLIC_SOURCES.map(healthSourceDocumentId).includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => HEALTH_PUBLIC_SOURCES.map(healthSourceDocumentId).includes(id)));
    // Only the Crime and justice workbooks a topic page's facts cite reach the snapshot.
    expect(snapshot.sources.filter(source => CRIME_PUBLIC_SOURCES.map(crimeSourceDocumentId).includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => CRIME_PUBLIC_SOURCES.map(crimeSourceDocumentId).includes(id)));
    // Only the Environment and climate and the Energy and food workbooks a topic page's facts cite reach the snapshot.
    expect(snapshot.sources.filter(source => ENVIRONMENT_PUBLIC_SOURCES.map(environmentSourceDocumentId).includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => ENVIRONMENT_PUBLIC_SOURCES.map(environmentSourceDocumentId).includes(id)));
    const energyFoodIds = energyFoodPublicSources(energyFoodBalanceYears(await loadEnergyFoodFacts())).map(energyFoodSourceDocumentId);
    expect(snapshot.sources.filter(source => energyFoodIds.includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => energyFoodIds.includes(id)));
    // Only the Foreign debt and Reserves workbooks those pages' facts cite reach the snapshot (not the NBG file listing).
    expect(snapshot.sources.filter(source => EXTERNAL_POSITION_PUBLIC_SOURCES.map(externalPositionSourceDocumentId).includes(source.sourceId)).map(source => source.sourceId)).toEqual(["source.nbg_gross_external_debt_bpm6", "source.nbg_official_reserve_assets"]);
    // GDP by expenditure, Spending by type and Tax breaks and refunds cite these, and they reach the snapshot as topic sources
    // (not Geostat's constant-price table, nor the Ministry's English workbook and PDF reports).
    expect(snapshot.sources.filter(source => source.sourceId.startsWith("source.geostat_gdp_use_") || source.sourceId === "source.mof_gfs_general_government_2002_2025" || TAX_BREAKS_REFUNDS_PUBLIC_SOURCES.map(taxBreaksRefundsSourceDocumentId).includes(source.sourceId)).map(source => source.sourceId)).toEqual([
      "source.geostat_gdp_use_current", "source.geostat_gdp_use_growth", "source.mof_gfs_general_government_2002_2025", "source.mof_tax_expenditure_report_2024_xlsx_ka", "source.treasury_tax_refunds_chart",
    ]);
    // All 21 registered housing sources are in the registry, and only those a topic page's facts cite reach the snapshot.
    expect(HOUSING_PUBLIC_SOURCES.map(housingSourceDocumentId).filter(id => !sources.some(source => source.sourceId === id))).toEqual([]);
    expect(snapshot.sources.filter(source => HOUSING_PUBLIC_SOURCES.map(housingSourceDocumentId).includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => HOUSING_PUBLIC_SOURCES.map(housingSourceDocumentId).includes(id)));
    // All 36 registered internet sources are in the registry, and only those a topic page's facts cite reach the snapshot.
    expect(INTERNET_PUBLIC_SOURCES.map(internetSourceDocumentId).filter(id => !sources.some(source => source.sourceId === id))).toEqual([]);
    expect(snapshot.sources.filter(source => INTERNET_PUBLIC_SOURCES.map(internetSourceDocumentId).includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => INTERNET_PUBLIC_SOURCES.map(internetSourceDocumentId).includes(id)));
    // Only the Education sources a topic page's facts cite reach the snapshot.
    expect(snapshot.sources.filter(source => EDUCATION_PUBLIC_SOURCES.map(educationSourceDocumentId).includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => EDUCATION_PUBLIC_SOURCES.map(educationSourceDocumentId).includes(id)));
    // All 33 registered science and culture sources are in the registry, and only those a topic page's facts cite reach the snapshot.
    expect(SCIENCE_CULTURE_PUBLIC_SOURCES.map(scienceCultureSourceDocumentId).filter(id => !sources.some(source => source.sourceId === id))).toEqual([]);
    expect(snapshot.sources.filter(source => SCIENCE_CULTURE_PUBLIC_SOURCES.map(scienceCultureSourceDocumentId).includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => SCIENCE_CULTURE_PUBLIC_SOURCES.map(scienceCultureSourceDocumentId).includes(id)));
    // All 25 registered transport sources are in the registry, and only those a topic page's facts cite reach the snapshot.
    expect(TRANSPORT_PUBLIC_SOURCES.map(transportSourceDocumentId).filter(id => !sources.some(source => source.sourceId === id))).toEqual([]);
    expect(snapshot.sources.filter(source => TRANSPORT_PUBLIC_SOURCES.map(transportSourceDocumentId).includes(source.sourceId)).map(source => source.sourceId)).toEqual(snapshot.topics.sourceIds.filter(id => TRANSPORT_PUBLIC_SOURCES.map(transportSourceDocumentId).includes(id)));
    // Money from abroad, Foreign investment and Current account cite these, and they reach the snapshot as topic sources.
    expect(snapshot.sources.filter(source => source.sourceId.startsWith("source.nbg_money_transfers_") || source.sourceId.startsWith("source.geostat_fdi_") || source.sourceId === "source.nbg_balance_of_payments_bpm6").map(source => source.sourceId).sort()).toEqual([
      "source.geostat_fdi_by_countries", "source.geostat_fdi_by_quarters", "source.geostat_fdi_by_regions", "source.geostat_fdi_by_sectors", "source.nbg_balance_of_payments_bpm6", "source.nbg_money_transfers_by_countries",
    ]);
    expect(snapshot.sources.map(source => source.sourceId)).toEqual(expect.arrayContaining([
      "source.geostat_sector_growth", "source.geostat_sector_volume",
      "source.geostat_regional_gdp", "source.geostat_regional_gdp_by_activity", "source.fiscal_regional_economy_share",
    ]));
  });

  it("carries the national, ministries, municipal and gdp facts", async () => {
    // 527 + 13 and 852 + 62: the planned 2026 rows from the budget law (spending fields, ministries).
    expect(snapshot.national.facts.length).toBe(540);
    expect(snapshot.ministries.facts.length).toBe(914);
    expect(snapshot.municipal.functionFacts.length).toBe(7040);
    expect(snapshot.municipal.totalFacts.length).toBe(704);
    expect(snapshot.gdpFacts.length).toBe(30);
  });

  it("carries the debt and balance facts", async () => {
    expect(new Set(snapshot.debt.facts.map((f) => f.seriesId))).toEqual(
      new Set([
        "debt.stock.total",
        "debt.stock.domestic",
        "debt.stock.external",
        "debt.service.total",
        "debt.service.principal",
        "debt.service.interest",
        "debt.rate.total",
        "debt.rate.domestic",
        "debt.rate.external",
      ]),
    );

    // Projections begin the year after the last recorded one. If that ever
    // stops holding, a projection overlaps an actual and "which is this?"
    // stops being answerable from the year alone.
    const service = snapshot.debt.facts.filter((f) => f.family === "service");
    const lastActual = Math.max(...service.filter((f) => f.status === "actual").map((f) => f.year));
    const firstProjection = Math.min(
      ...service.filter((f) => f.status === "projection_existing_portfolio").map((f) => f.year),
    );
    expect(firstProjection).toBe(lastActual + 1);

    expect(snapshot.deficit.facts).toHaveLength(37);
    expect(snapshot.deficit.facts.filter((f) => f.status === "projection")).toHaveLength(6);
  });

  it("exposes a url slug for every municipality and none for excluded codes", async () => {
    expect(Object.keys(snapshot.municipal.slugByCode)).toHaveLength(64);
    expect(snapshot.municipal.slugByCode["11"]).toBe("khulo");
    for (const code of AGGREGATE_ONLY_MUNICIPAL_CODES) {
      expect(snapshot.municipal.slugByCode[code]).toBeUndefined();
    }
  });

  it("hashes identically when only the volatile fields differ", async () => {
    const first = await buildFactQuerySnapshot(OPTIONS);
    const second = await buildFactQuerySnapshot({ releaseCommit: "other", generatedAt: "2030-01-01T00:00:00.000Z" });

    expect(second.dataVersion).toBe(first.dataVersion);
    expect(first.dataVersion).toMatch(/^[0-9a-f]{64}$/);
  });

  // Per CELL, not per series. PROGRAM_SUCCESSIONS carries startYear/endYear and
  // LEGACY_PROGRAM_JOINS carries year, so the joined years are in the tables already —
  // 50 legacy-join cells across 9 series, 140 further succession cells across 20
  // series (four of the 20 are also reached by a legacy join), 190 cells and 25
  // distinct series once deduplicated; the 2026 budget-law successions add 8 cells
  // (2026 points of 57 01/02/04/11/14, 25 06 school construction, 25 07 tourism and
  // 24 17 Anaklia, the last a new series), so 198 cells and 26 series. Cross-checked against the reviewed CSV's own
  // mapping_notes and ministries-drilldown-programs-methodology.md §6. Asserting the
  // exact totals here is what keeps program_historical_join honest: a derivation that
  // silently widened to whole series would blow past 198.
  it("resolves historical joins to the exact served cells that came in through a join", async () => {
    const servedProgramCells = new Set(
      snapshot.ministries.facts.filter((f) => f.level === "major_program").map((f) => `${f.itemId}:${f.year}`),
    );
    const cells = snapshot.ministries.historicalJoinSeriesYears;
    const seriesIds = new Set(cells.map((cell) => cell.slice(0, cell.lastIndexOf(":"))));

    expect(cells.length).toBe(198);
    expect(seriesIds.size).toBe(26);

    // Every joined cell is a real served major_program row: the caveat can never pin
    // to a cell the query would return as missing.
    for (const cell of cells) expect(servedProgramCells.has(cell)).toBe(true);

    // And every series in the list is joined for at least one of its own years, so no
    // id in it is a resolution artefact of a table entry with no served row behind it.
    for (const seriesId of seriesIds) {
      expect(cells.some((cell) => cell.startsWith(`${seriesId}:`))).toBe(true);
    }
  });

  it("leaves a joined series' native years out of the join list", async () => {
    // Common courts: 2006-2011 arrive through the legacy "09 02" lines, 2012-2025 are
    // served natively under the series' own code 09 01.
    const seriesId = "admin_program.09_01.f5bec61a";
    const joinedYears = snapshot.ministries.historicalJoinSeriesYears
      .filter((cell) => cell.startsWith(`${seriesId}:`))
      .map((cell) => Number(cell.slice(cell.lastIndexOf(":") + 1)))
      .sort((a, b) => a - b);
    const servedYears = snapshot.ministries.facts.filter((f) => f.itemId === seriesId).map((f) => f.year);

    expect(joinedYears).toEqual([2006, 2007, 2008, 2009, 2010, 2011]);
    expect(servedYears).toContain(2020);
    expect(joinedYears).not.toContain(2020);
  });

  // sortOrder must come from the taxonomy files (data/taxonomy/*.json), not from
  // glossary Map iteration order: the CSV loader (lib/data/glossary.ts) and the db
  // loader (lib/db/mirrorRows.ts's loadGlossaryFromMirror, ORDER BY sortOrder, id)
  // insert into that Map in two different, independently-authored orders, so a
  // position-derived sortOrder would make dataVersion mode-dependent. Comparing
  // against a fresh, independent load of the taxonomy files (not the snapshot's own
  // computation) is mode-invariant by construction and needs no database.
  it("takes each item's sortOrder from the taxonomy files, not glossary order", async () => {
    const taxonomy = await loadTaxonomyFiles("../../data/taxonomy");
    const taxonomySortOrderById = new Map(taxonomy.map((item) => [item.id, item.sortOrder]));

    expect(snapshot.national.items.length).toBe(taxonomySortOrderById.size);
    for (const item of snapshot.national.items) {
      expect(item.sortOrder).toBe(taxonomySortOrderById.get(item.id));
    }
  });
});

// Every array in the snapshot's hashed content is array-order-significant:
// canonicalize (lib/factQuery/canonical.ts) preserves array order on purpose.
// CSV mode and db mode can produce the same rows in a different order — CSV
// file row order vs. the mirror's `ORDER BY` (lib/db/mirrorRows.ts), with only
// year-ascending guaranteed in between (lib/data/servedData.ts's
// orderExplorerDataForServing / orderMunicipalDataForServing, which says
// outright: "exact cross-path row order is not claimed here"). So
// buildSnapshot.ts re-sorts every array by that dataset's canonical keys
// before hashing.
//
// These tests re-derive that order independently — not by importing
// buildSnapshot.ts's own sort helper — and assert each array already equals
// itself re-sorted. That way a future CSV regeneration or taxonomy reorder
// that silently drops the pin fails loudly here. No database required: this
// runs against csv-mode data, and each key list is exactly the mirror's
// `ORDER BY`, translated to the served row's own field names (see
// countryFunctionFacts / countryTotalFacts below for the one field that gets
// renamed in translation).
function compareSortKeys(a: readonly (string | number)[], b: readonly (string | number)[]): number {
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (left === right) continue;
    if (typeof left === "number" && typeof right === "number") return left - right;
    return String(left) < String(right) ? -1 : 1;
  }
  return 0;
}

function expectPinnedOrder<T>(rows: T[], keyOf: (row: T) => readonly (string | number)[]): void {
  const resorted = [...rows].sort((a, b) => compareSortKeys(keyOf(a), keyOf(b)));
  expect(rows).toEqual(resorted);
}

describe("hashed array order is pinned to each dataset's canonical sort keys", () => {
  it("national.facts: year, side, itemId, basis", async () => {
    expectPinnedOrder(snapshot.national.facts, (f) => [f.year, f.side, f.itemId, f.basis]);
  });

  it("ministries.facts: year, itemId", async () => {
    expectPinnedOrder(snapshot.ministries.facts, (f) => [f.year, f.itemId]);
  });

  it("ministries.categories: sortOrder, id", async () => {
    expectPinnedOrder(snapshot.ministries.categories, (c) => [c.sortOrder, c.id]);
  });

  it("municipal.functions: sortOrder, id", async () => {
    expectPinnedOrder(snapshot.municipal.functions, (f) => [f.sortOrder, f.id]);
  });

  it("municipal.regions: sortOrder, id", async () => {
    expectPinnedOrder(snapshot.municipal.regions, (r) => [r.sortOrder, r.id]);
  });

  it("municipal.municipalities: sortId, code", async () => {
    expectPinnedOrder(snapshot.municipal.municipalities, (m) => [m.sortId, m.code]);
  });

  it("municipal.functionFacts: year, municipalityCode, categoryId", async () => {
    expectPinnedOrder(snapshot.municipal.functionFacts, (f) => [f.year, f.municipalityCode, f.categoryId]);
  });

  it("municipal.totalFacts: year, municipalityCode", async () => {
    expectPinnedOrder(snapshot.municipal.totalFacts, (f) => [f.year, f.municipalityCode]);
  });

  // Served as MunicipalFunctionFact, whose only location field is
  // municipalityCode — but the row comes from MunicipalCountryFunctionFact,
  // whose mirror ORDER BY is scopeId. loadMunicipalCountryFunctionFactsFromMirror
  // (lib/db/mirrorRows.ts) copies row.scopeId into the served municipalityCode
  // field, so municipalityCode is where the mirror's scopeId ordering lands here.
  it("municipal.countryFunctionFacts: year, municipalityCode (mirror's scopeId), categoryId", async () => {
    expectPinnedOrder(snapshot.municipal.countryFunctionFacts, (f) => [f.year, f.municipalityCode, f.categoryId]);
  });

  // Same scopeId -> municipalityCode translation as countryFunctionFacts above.
  it("municipal.countryTotalFacts: year, municipalityCode (mirror's scopeId)", async () => {
    expectPinnedOrder(snapshot.municipal.countryTotalFacts, (f) => [f.year, f.municipalityCode]);
  });

  it("municipal.populationFacts: year, municipalityCode", async () => {
    expectPinnedOrder(snapshot.municipal.populationFacts, (f) => [f.year, f.municipalityCode]);
  });

  it("municipal.adjaraBudgetAdjustments: year", async () => {
    expectPinnedOrder(snapshot.municipal.adjaraBudgetAdjustments, (a) => [a.year]);
  });

  it("gdpFacts: year", async () => {
    expectPinnedOrder(snapshot.gdpFacts, (f) => [f.year]);
  });
});
