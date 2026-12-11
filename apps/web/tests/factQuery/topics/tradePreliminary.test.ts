// apps/web/tests/factQuery/topics/tradePreliminary.test.ts
//
// No served trade year is preliminary today, so this fixture marks the newest year of the goods overview and of the
// partners' rows preliminary, as a Geostat file with a starred year would, and checks the MCP cells keep that basis.
import { beforeAll, expect, it, vi } from "vitest";
import type { TopicDatasetBuild } from "../../../lib/factQuery/topics/types";

const TURKEY = "partner.1995-2025.792";
let newest = 0;

vi.mock("../../../lib/data/tradeOverview/importTradeOverview", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../lib/data/tradeOverview/importTradeOverview")>();
  return {
    ...original,
    async loadServedTradeOverviewData() {
      const data = await original.loadServedTradeOverviewData();
      newest = Math.max(...data.facts.map((fact) => fact.year));
      return { ...data, facts: data.facts.map((fact) => (fact.year === newest ? { ...fact, publicationStatus: "preliminary" as const } : fact)) };
    },
  };
});
vi.mock("../../../lib/data/tradePartners/importTradePartners", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../lib/data/tradePartners/importTradePartners")>();
  return {
    ...original,
    async loadServedTradePartnersData() {
      const data = await original.loadServedTradePartnersData();
      const last = Math.max(...data.facts.map((fact) => fact.year));
      return { ...data, facts: data.facts.map((fact) => (fact.year === last ? { ...fact, publicationStatus: "preliminary" as const } : fact)) };
    },
  };
});

let builds: TopicDatasetBuild[];
const factOf = (datasetId: string, seriesId: string, year: number) =>
  builds.find((build) => build.page.datasetId === datasetId)!.facts.find((fact) => fact.seriesId === seriesId && fact.year === year);

beforeAll(async () => {
  const { tradeTopicAdapter } = await import("../../../lib/factQuery/topics/trade");
  builds = await tradeTopicAdapter.build();
}, 120_000);

it("serves a trade figure of a year Geostat marks preliminary with basis preliminary, and earlier years as before", () => {
  expect(factOf("trade-overview", "trade.exports", newest)).toMatchObject({ basis: "preliminary" });
  expect(factOf("trade-overview", "trade.balance", newest)).toMatchObject({ basis: "preliminary" });
  expect(factOf("trade-overview", "trade.exports", newest - 1)!.basis).not.toBe("preliminary");
  expect(factOf("trade-partners", "trade.exports", newest)).toMatchObject({ basis: "preliminary" });
  expect(factOf("trade-partners", `trade.exports.${TURKEY}`, newest)).toMatchObject({ basis: "preliminary" });
  expect(factOf("trade-partners", `trade.exports.${TURKEY}`, newest - 1)!.basis).not.toBe("preliminary");
});
