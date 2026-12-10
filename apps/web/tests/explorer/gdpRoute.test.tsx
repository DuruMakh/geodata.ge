import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { GdpOverview } from "../../components/gdp/gdp-overview";
import { I18nProvider } from "../../lib/i18n/provider";
import { getMessages } from "../../lib/i18n/messages.server";
import { prepareGdpOverview } from "../../lib/data/gdpOverview/prepareGdpOverview";
import { sourceIdRangesBySeries } from "../../lib/explorer/clientData";
import { markNewestGdpYearPreliminary } from "../helpers/factQuerySnapshot";
it("renders centered four indicator controls and the existing chart", async () => {
  // The newest Geostat year is marked preliminary here; the committed data has none once Geostat finalises it.
  const facts = markNewestGdpYearPreliminary((await prepareGdpOverview()).facts).map((f) => ({
    ...f,
    value: Number(f.value),
  }));
  const messages = await getMessages("en", [
    "gdp",
    "common",
    "controls",
    "format",
    "main",
  ]);
  const html = renderToStaticMarkup(
    <I18nProvider locale="en" messages={messages}>
      <GdpOverview
        facts={facts}
        sourceIdRanges={sourceIdRangesBySeries(facts)}
        lastReviewedAt={facts.map((f) => f.lastReviewedAt).sort().at(-1)!}
        sources={[]}
        siteOrigin="https://fiscal.ge"
      />
    </I18nProvider>,
  );
  expect(html).toContain('data-testid="gdp-indicators"');
  expect(html).toContain('<span role="group" aria-label="GDP indicator"');
  expect(html).toContain("Real GDP");
  expect(html).toContain("Nominal GDP");
  expect(html).toContain("GDP growth");
  expect(html).toContain("GDP per capita");
  expect(html).not.toContain('data-testid="gdp-currency"');
  expect(html).not.toContain(">Display<");
  expect(html).not.toContain('data-testid="gdp-headline"');
  // The price basis moved from a second line under the heading into the source note (DESIGN §17).
  expect(html).toContain('<span data-testid="gdp-unit">Constant 2015 USD</span>');
  expect(html).toContain("rest on Geostat national accounts that are still preliminary");
});
