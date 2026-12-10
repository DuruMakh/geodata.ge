import { expect, it } from "vitest";
import { buildEconomyHubCards } from "../../lib/explorer/economyHubCards";
import { getMessages } from "../../lib/i18n/messages.server";
import { prepareGdpOverview } from "../../lib/data/gdpOverview/prepareGdpOverview";
import { loadEconomicSectorFacts } from "../../lib/data/economicSectors/importEconomicSectors";
import { loadRegionalEconomyFacts, REGIONAL_ECONOMY_REGIONS } from "../../lib/data/regionalEconomies/importRegionalEconomies";
import { REGIONAL_GDP_TOTAL } from "../../lib/data/regionalEconomies/types";
import { buildSectorHighlights } from "../../lib/explorer/sectorHighlights";
import { ECONOMIC_SECTORS } from "../../lib/data/economicSectors/importEconomicSectors";
import { formatAmount, formatShare } from "../../lib/explorer/format";
import { getPresentation } from "../../lib/i18n/presentation.server";
import { loadServedEconomicSectorsData } from "../../lib/data/economicSectors/importEconomicSectors";
import { loadServedGdpOverviewData } from "../../lib/data/gdpOverview/importGdpOverview";
import { loadServedGdpExpenditureData } from "../../lib/data/gdpExpenditure/importGdpExpenditure";
it("links all four delivered Economy datasets and derives their coverage", async () => {
  const facts = (await prepareGdpOverview()).facts.map((f) => ({
    ...f,
    value: Number(f.value),
  }));
  const [sectors, regional, { facts: expenditureFacts }] = await Promise.all([loadEconomicSectorFacts(), loadRegionalEconomyFacts(), loadServedGdpExpenditureData()]);
  const sectorFacts = sectors.map((fact) => ({ ...fact, value: Number(fact.value) }));
  const regionalFacts = regional.map((fact) => ({ ...fact, value: Number(fact.value) }));
  const presentation = await getPresentation("en", ["gdp", "sectors", "gdpExpenditure", "regionalEconomies"], REGIONAL_ECONOMY_REGIONS.map((region) => region.id));
  const cards = buildEconomyHubCards(facts, presentation, sectorFacts, regionalFacts, expenditureFacts);
  expect(cards.map((c) => c.href)).toEqual([
    "/explorer/economy/gdp",
    "/explorer/economy/sectors",
    "/explorer/economy/expenditure",
    "/explorer/economy/regions",
  ]);
  // One series: the Economy overview page's line, real GDP in US dollars, is the card's figure, its caption and its sparkline.
  const real = facts.filter((fact) => fact.seriesId === "real_usd_2015").sort((a, b) => a.year - b.year);
  expect(cards[0].latest).toEqual({ value: "27.1 bn USD", period: String(real.at(-1)!.year), caption: "Real GDP" });
  expect(cards[0].footer).toBe(`${real.at(-1)!.year} · Real GDP 27.1 bn USD`);
  expect(cards[0].series).toEqual(real.map((fact) => fact.value));
  expect(cards[0].footer).not.toContain("Constant");
  const sectorYear = Math.max(...sectorFacts.map((fact) => fact.year));
  const sectorHighlights = buildSectorHighlights(sectorFacts, ECONOMIC_SECTORS, sectorYear);
  expect(cards[1].series).toEqual(sectorHighlights.trends.topThree);
  expect(cards[1].footer).toContain(`${sectorYear} · Top 3 sectors’ GDP share ${formatShare(sectorHighlights.topThreeShare! / 100)}`);
  expect(cards[1].footer).toContain(`${Math.min(...sectorFacts.map((fact) => fact.year))}–${sectorYear}`);
  const regionalTotals = regionalFacts.filter((fact) => fact.measure === "nominal" && fact.seriesId === REGIONAL_GDP_TOTAL);
  const regionalYear = Math.max(...regionalTotals.map((fact) => fact.year));
  const largest = regionalTotals.filter((fact) => fact.year === regionalYear).sort((a, b) => b.value - a.value)[0];
  // Households' share of GDP, the page's share headline.
  const households = expenditureFacts.filter((fact) => fact.seriesId === "gdp_use.households" && fact.measure === "share_of_gdp").sort((a, b) => a.year - b.year);
  expect(cards[2]).toMatchObject({ index: "03", title: "GDP by expenditure", series: households.map((fact) => fact.value) });
  expect(cards[2].footer).toBe(`2025 · Households ${formatShare(households.at(-1)!.value / 100)} of GDP · 2010–2025 · Preliminary`);
  expect(cards[2].footer).toContain("69.1%");
  // The household share is published as preliminary for its latest year and the card marks it; the sector shares are final.
  expect([cards[1].latest?.status, cards[2].latest?.status]).toEqual([undefined, "preliminary"]);
  expect(cards[3].series).toEqual(regionalTotals.filter((fact) => fact.regionId === largest.regionId).sort((a, b) => a.year - b.year).map((fact) => fact.value));
  expect(cards[3].footer).toContain(`${regionalYear} · Largest regional economy: ${presentation.englishLabels[largest.regionId]} · Total regional GDP (Current prices): ${formatAmount(largest.value, "en")}`);
  expect(cards[3].footer).toContain(`${Math.min(...regionalTotals.map((fact) => fact.year))}–${regionalYear}`);
  expect(cards.every((card) => !card.comingSoon && card.series !== null && card.seriesColor !== null)).toBe(true);
});

it("keeps Regional economies unavailable when regional facts are absent", async () => {
  const facts = (await prepareGdpOverview()).facts.map((fact) => ({ ...fact, value: Number(fact.value) }));
  const cards = buildEconomyHubCards(facts, {
    locale: "en",
    messages: await getMessages("en", ["gdp"]),
    englishLabels: {},
  });
  expect(cards[2]).toMatchObject({ href: null, comingSoon: true, footer: null });
  expect(cards[3]).toMatchObject({ href: null, comingSoon: true, footer: null });
});

// Moved from economicSectorsRoute.test.ts: the served loaders with sectors present and regional facts absent.
it("activates sectors with loaded coverage and no regional facts", async () => {
  const [{ facts: gdp }, { facts: sectors }, presentation] = await Promise.all([loadServedGdpOverviewData(), loadServedEconomicSectorsData(), getPresentation("en", ["gdp", "sectors"], [])]);
  const cards = buildEconomyHubCards(gdp, presentation, sectors);
  expect(cards[1].href).toBe("/explorer/economy/sectors");
  expect(cards[1].footer).toContain("2010–2025");
  expect(cards[3].href).toBeNull();
});
