import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, test } from "vitest";
import { getPresentation } from "../../lib/i18n/presentation.server";
import { I18nProvider } from "../../lib/i18n/provider";
import type { Presentation } from "../../lib/i18n/types";
import { loadServedElectricityBuyersData, toClientElectricityBuyersData } from "../../lib/data/electricityBuyers/importElectricityBuyers";
import type { ClientElectricityBuyersData } from "../../lib/data/electricityBuyers/types";

let data: ClientElectricityBuyersData;
const presentations: Partial<Record<"ka" | "en", Presentation>> = {};
beforeAll(async () => {
  data = toClientElectricityBuyersData(await loadServedElectricityBuyersData());
  for (const locale of ["ka", "en"] as const) presentations[locale] = await getPresentation(locale, ["energyFood", "main", "format", "workbook"], data.entities.map(entity => entity.id));
});

test.each(["ka", "en"] as const)("renders the %s page: one line under the title, the total only, the top 20 and every company for AI readers", async locale => {
  const { ElectricityUsers } = await import("../../components/energy-food/electricity-users");
  const presentation = presentations[locale]!;
  const html = renderToStaticMarkup(<I18nProvider {...presentation}><ElectricityUsers data={data} sources={[]} lastReviewedAt="2026-12-09" siteOrigin="https://fiscal.ge" /></I18nProvider>);
  const title = presentation.messages["energyFood.page.electricity-users.title"];
  expect(html).toMatch(new RegExp(`<h1[^>]*>${title}</h1>`));
  const afterHeading = html.slice(html.indexOf("</h1>"));
  const line = afterHeading.match(/data-testid="electricity-users-latest"[^>]*>(.*?)<\/p>/)!;
  expect(line[1]).toContain("3,429.8");
  expect(afterHeading.slice(0, afterHeading.indexOf('data-testid="chart-panel"')).match(/<p[ >]/g)).toHaveLength(1);
  const selection = html.slice(html.indexOf('data-testid="series-list"'), html.indexOf('data-testid="electricity-users-excel-download"'));
  expect(selection.match(/data-series-id="/g)).toHaveLength(22);
  expect(selection.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(selection).toContain('data-series-id="electricity_buyer.total"');
  expect(html.match(/data-testid="electricity-users-ranking-row"/g)).toHaveLength(20);
  expect(html).toContain('data-testid="electricity-users-other-row"');
  expect(html).not.toContain('role="tablist"');
  const crawl = html.slice(html.indexOf('data-testid="crawl-tables"'));
  expect(crawl).toContain(locale === "ka" ? "ბი ეფ დი სი" : presentation.englishLabels["electricity_buyer.bfdc"]);
  expect(crawl).not.toContain("electricity_buyer.others");
});
