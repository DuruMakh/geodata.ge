import { expect, test, type Locator, type Page } from "@playwright/test";
import { MUNICIPALITY_ROUTES } from "../../lib/explorer/municipalityRoutes";
import { DATASET_HUBS } from "../../lib/navigation/datasetHubs";
import { NAV_GROUPS, groupPages } from "../../lib/navigation/navTree";
import { computedCssColorAlpha } from "./focus-outline";
import { TEST_BASE_URL } from "./test-base-url";

const BASE_URL = process.env.SEO_BASE_URL ?? TEST_BASE_URL;

test("uses the shared browser artifact when no SEO-specific URL is configured", async ({ page }) => {
  test.skip(Boolean(process.env.SEO_BASE_URL), "SEO_BASE_URL intentionally overrides the shared artifact URL");

  await page.goto(BASE_URL);

  const expectedOrigin = new URL(TEST_BASE_URL).origin;
  expect(new URL(page.url()).origin).toBe(expectedOrigin);
});

async function expectMinimumTarget(locator: Locator, size = 24) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(size);
  expect(box!.height).toBeGreaterThanOrEqual(size);
}

async function expectNonOverlappingTargets(locator: Locator) {
  const boxes = await Promise.all((await locator.all()).map((target) => target.boundingBox()));
  expect(boxes.every((box) => box !== null)).toBe(true);

  for (let first = 0; first < boxes.length; first += 1) {
    for (let second = first + 1; second < boxes.length; second += 1) {
      const a = boxes[first]!;
      const b = boxes[second]!;
      const overlaps = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
      expect(overlaps, `targets ${first} and ${second} overlap`).toBe(false);
    }
  }
}

async function expectKeyboardFocusOrder(page: Page, locator: Locator) {
  const links = await locator.all();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

  for (let index = 0; index < links.length; index += 1) {
    const link = links[index]!;
    let reachedTarget = false;

    for (let tab = 0; tab < 100; tab += 1) {
      await page.keyboard.press("Tab");
      const focusedIndex = await locator.evaluateAll((elements) => elements.findIndex((element) => element === document.activeElement));
      expect(focusedIndex, `target ${index} was skipped in keyboard order`).not.toBeGreaterThan(index);
      if (focusedIndex !== index) continue;

      await expect(link).toBeFocused();
      const outline = await link.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          color: style.outlineColor,
          style: style.outlineStyle,
          width: Number.parseFloat(style.outlineWidth),
        };
      });
      expect(await link.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
      expect(outline.style).not.toBe("none");
      expect(outline.width).toBeGreaterThan(0);
      expect(computedCssColorAlpha(outline.color)).toBeGreaterThan(0);
      reachedTarget = true;
      break;
    }

    expect(reachedTarget, `target ${index} was not reached by Tab`).toBe(true);
  }
}

test("outline alpha parser rejects fully transparent colored outlines", () => {
  expect(computedCssColorAlpha("rgba(255, 0, 0, 0)")).toBe(0);
  expect(computedCssColorAlpha("rgb(255 0 0 / 0%)")).toBe(0);
  expect(computedCssColorAlpha("oklab(none none none / 0)")).toBe(0);
  expect(computedCssColorAlpha("color(display-p3 1 0 0)")).toBe(1);
});

async function expectNoPageOverflow(page: Page) {
  const { clientWidth, scrollWidth } = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
}

test("Link navigation keeps exactly one route-correct canonical and Open Graph URL", async ({ page }) => {
  async function expectUrlMetadata(expected: string) {
    const canonical = page.locator('link[rel="canonical"]');
    const openGraphUrl = page.locator('meta[property="og:url"]');
    await expect(canonical).toHaveCount(1);
    await expect(openGraphUrl).toHaveCount(1);
    await expect(canonical).toHaveAttribute("href", expected);
    await expect(openGraphUrl).toHaveAttribute("content", expected);
  }

  await page.goto(`${BASE_URL}/explorer/expenditure`);
  await expectUrlMetadata("https://fiscal.ge/explorer/expenditure");

  await page.locator('[data-testid="data-sidebar"] a[href="/"]').first().click();
  await expect(page).toHaveURL(`${BASE_URL}/`);
  await expectUrlMetadata("https://fiscal.ge/");

  await page.getByRole("link", { name: "მონაცემები", exact: true }).click();
  await expect(page).toHaveURL(`${BASE_URL}/explorer`);
  await expectUrlMetadata("https://fiscal.ge/explorer");
});

test("explorer datasets publish stable ids and downloadable CSV distributions", async ({ page, request }) => {
  for (const { route, downloadPath } of [
    { route: "/explorer/expenditure", downloadPath: "/downloads/data/national-expenditure.csv" },
    { route: "/explorer/revenue", downloadPath: "/downloads/data/national-revenue.csv" },
    { route: "/explorer/municipalities", downloadPath: "/downloads/data/municipal-expenditure.csv" },
    { route: "/explorer/deficit", downloadPath: "/downloads/data/general-government-balance.csv" },
    { route: "/explorer/demography/population", downloadPath: "/downloads/data/population.csv" },
    { route: "/explorer/wages/overview", downloadPath: "/downloads/data/wages.csv" },
    { route: "/explorer/unemployment/overview", downloadPath: "/downloads/data/unemployment.csv" },
    { route: "/explorer/health/social-payments", downloadPath: "/downloads/data/social-protection.csv" },
  ] as const) {
    await page.goto(`${BASE_URL}${route}`);
    const node = JSON.parse(await page.getByTestId("explorer-dataset-json-ld").textContent() ?? "{}");
    expect(node["@id"]).toBe(`https://fiscal.ge${route}#dataset`);
    expect(node.distribution).toEqual([
      expect.objectContaining({
        "@type": "DataDownload",
        contentUrl: `https://fiscal.ge${downloadPath}`,
      }),
    ]);
    const download = await request.get(`${BASE_URL}${downloadPath}`);
    expect(download.status()).toBe(200);
    expect(download.headers()["content-type"]).toContain("text/csv");
  }
});

test("GDP explorer Dataset metadata names its six measures in both languages", async ({ page }) => {
  for (const prefix of ["", "/en"]) {
    await page.goto(`${BASE_URL}${prefix}/explorer/economy/gdp`);
    const dataset = JSON.parse(await page.getByTestId("explorer-dataset-json-ld").textContent() ?? "{}");
    expect(dataset["@id"]).toBe(`https://fiscal.ge${prefix}/explorer/economy/gdp#dataset`);
    expect(dataset.variableMeasured).toHaveLength(6);
    expect(dataset.variableMeasured.map((v: { unitText: string }) => v.unitText)).toContain("USD_2015");
  }
});

test("Government Debt Dataset metadata includes the service projection horizon", async ({ page }) => {
  await page.goto(`${BASE_URL}/explorer/debt`);
  const node = JSON.parse(await page.getByTestId("explorer-dataset-json-ld").textContent() ?? "{}");

  expect(node.temporalCoverage).toBe("2013/2030");
  expect(node.description).toContain("2026–2030");
  expect(node.description).toContain("პროგნოზი");
});

test("general-government deficit metadata includes the IMF projection horizon", async ({ page }) => {
  await page.goto(`${BASE_URL}/explorer/deficit`);
  const node = JSON.parse(await page.getByTestId("explorer-dataset-json-ld").textContent() ?? "{}");

  expect(node.temporalCoverage).toBe("1995/2031");
  expect(node.description).toContain("2026–2031");
  expect(node.description).toContain("პროგნოზია");
});

test("the GDP methodology page emits the shared Dataset vocabulary", async ({ page }) => {
  for (const path of ["/methodology/gdp", "/en/methodology/gdp"]) {
    await page.goto(`${BASE_URL}${path}`);
    const node = JSON.parse(await page.getByTestId("dataset-json-ld").textContent() ?? "{}");

    expect(node["@type"], path).toBe("Dataset");
    expect(Array.isArray(node.keywords), `${path} keywords`).toBe(true);
    expect(node.keywords.length, `${path} keywords`).toBeGreaterThan(0);
    expect(Array.isArray(node.variableMeasured), `${path} variableMeasured`).toBe(true);
    expect(Array.isArray(node.distribution), `${path} distribution`).toBe(true);
    expect(node.distribution.map((entry: { contentUrl: string }) => entry.contentUrl), path).toContain(
      "https://fiscal.ge/downloads/data/gdp-overview.csv",
    );
  }
});

test("only third-party methodology source originals send a noindex header", async ({ request }) => {
  const original = await request.get(
    `${BASE_URL}/downloads/methodology/expenditure/files/2004/mof-annual-execution-annex.pdf`,
  );
  const processed = await request.get(`${BASE_URL}/downloads/data/national-expenditure.csv`);
  const methodologyPage = await request.get(`${BASE_URL}/methodology/expenditure`);

  expect(original.headers()["x-robots-tag"]).toBe("noindex, follow");
  expect(processed.headers()["x-robots-tag"]).toBeUndefined();
  expect(methodologyPage.headers()["x-robots-tag"]).toBeUndefined();
});

// deep-review known #10: the place index All data's search fetches is data, not a page to list.
test("the place index files send a noindex header, and All data does not", async ({ request }) => {
  for (const locale of ["ka", "en"]) {
    const response = await request.get(`${BASE_URL}/explorer-places.${locale}.json`);
    expect(response.ok(), locale).toBe(true);
    expect(response.headers()["x-robots-tag"], locale).toBe("noindex");
  }
  expect((await request.get(`${BASE_URL}/explorer`)).headers()["x-robots-tag"]).toBeUndefined();
});

// deep-review routing M3: a chart page's "მონაცემები" / "Data" crumb links to All data, and its structured trail has the
// same Data level as a group page's (Home > Data > group or topic > page).
test("a chart page of every group links its Data crumb to All data and lists it in its structured trail", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const prefix of ["", "/en"]) {
    for (const group of NAV_GROUPS) {
      const path = `${prefix}${groupPages(group)[0].href}`;
      await page.goto(`${BASE_URL}${path}`);
      const data = prefix ? "Data" : "მონაცემები";
      await expect(page.locator('[data-testid="explorer-header"] nav:visible a', { hasText: data }), path).toHaveAttribute("href", `${prefix}/explorer`);
      const structured = JSON.parse((await page.locator('[data-testid="breadcrumb-json-ld"]').textContent()) ?? "{}");
      const items = structured.itemListElement.map((item: { name: string; item?: string }) => [item.name, item.item]);
      expect(items[1], path).toEqual([data, `https://fiscal.ge${prefix}/explorer`]);
    }
  }
});

test("agent instructions publish a plain-text guide with working public links", async ({ request }) => {
  const response = await request.get(`${BASE_URL}/llms.txt`);

  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]?.toLowerCase()).toBe("text/plain; charset=utf-8");

  const targets = [...(await response.text()).matchAll(/\]\((https:\/\/fiscal\.ge\/[^)]*)\)/g)].map((match) => match[1]!);
  expect(targets).not.toHaveLength(0);

  for (const target of targets) {
    const listedResponse = await request.get(`${BASE_URL}${new URL(target).pathname}`);
    expect(listedResponse.status(), target).toBe(200);
  }
});

test("404 recovery keeps a real not-found response with useful, accessible destinations", async ({ page, request }) => {
  const path = "/this-route-does-not-exist";
  const response = await request.get(`${BASE_URL}${path}`);
  const html = await response.text();
  const rscPrefetchRequests: string[] = [];

  page.on("request", (pageRequest) => {
    const url = new URL(pageRequest.url());
    if (url.searchParams.has("_rsc")) rscPrefetchRequests.push(url.pathname);
  });

  expect(response.status()).toBe(404);
  expect(response.headers()["content-type"]?.toLowerCase()).toContain("text/html");
  // Home, the group pages and methodology.
  for (const href of ["/", ...DATASET_HUBS.map(({ href }) => href), "/methodology"]) {
    expect(html).toContain(`href=\"${href}\"`);
  }

  const consoleIssues: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    const isExpectedNotFoundStatus = message.text() === "Failed to load resource: the server responded with a status of 404 (Not Found)";
    if ((message.type() === "warning" || message.type() === "error") && !isExpectedNotFoundStatus) {
      consoleIssues.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const navigation = await page.goto(`${BASE_URL}${path}`);

    expect(navigation?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1, name: "გვერდი ვერ მოიძებნა" })).toHaveCount(1);
    const recovery = page.getByTestId("not-found-recovery");
    await expect(recovery).toContainText("მისამართი არ არსებობს ან გვერდი გადატანილია.");
    const links = recovery.getByRole("link");
    // Home, the group pages and methodology.
    await expect(links).toHaveCount(DATASET_HUBS.length + 2);
    for (const href of ["/", ...DATASET_HUBS.map(({ href }) => href), "/methodology"]) {
      await expect(recovery.locator(`[href=\"${href}\"]`)).toHaveCount(1);
    }
    await expectNoPageOverflow(page);
    await expectKeyboardFocusOrder(page, links);
    await page.waitForTimeout(500);
  }

  expect(rscPrefetchRequests).toEqual([]);
  expect(consoleIssues).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("breadcrumb links keep non-overlapping 24px mobile targets and keyboard focus", async ({ page }) => {
  test.setTimeout(90_000);

  for (const viewport of [
    { width: 375, height: 812 },
    { width: 390, height: 844 },
    { width: 767, height: 844 },
  ]) {
    await page.setViewportSize(viewport);

    for (const route of ["/methodology/expenditure", "/explorer/expenditure", "/explorer/municipalities/tbilisi"] as const) {
      await page.goto(`${BASE_URL}${route}`);
      const breadcrumb = route.startsWith("/explorer")
        ? page.getByTestId("explorer-header").getByRole("navigation", { name: "ნავიგაციის ბილიკი" })
        : page.getByRole("navigation", { name: "ნავიგაციის ბილიკი" });
      const links = breadcrumb.getByRole("link");

      expect(await links.count()).toBeGreaterThan(0);
      for (const link of await links.all()) {
        await expectMinimumTarget(link);
      }
      await expectKeyboardFocusOrder(page, links);
      await expectNonOverlappingTargets(links);
      await expectNoPageOverflow(page);
    }
  }
});

test("entity datasets use final URLs and omit unavailable workbook distributions", async ({ page }) => {
  for (const route of [
    "/explorer/municipalities/tbilisi",
    "/explorer/municipalities/region/imereti",
    "/explorer/municipalities/georgia",
  ] as const) {
    await page.goto(`${BASE_URL}${route}`);
    const node = JSON.parse(await page.getByTestId("explorer-dataset-json-ld").textContent() ?? "{}");
    expect(node["@id"]).toBe(`https://fiscal.ge${route}#dataset`);
    expect(node).not.toHaveProperty("distribution");
  }

  await page.goto(`${BASE_URL}/explorer/analysis`);
  await expect(page.getByTestId("explorer-dataset-json-ld")).toHaveCount(0);
});

test("site Organization schema publishes the reviewed SVG logo without unverified graph claims", async ({ page, request }) => {
  await page.goto(`${BASE_URL}/`);
  const raw = await page.getByTestId("site-json-ld").textContent() ?? "{}";
  const graph = JSON.parse(raw);
  const organization = graph["@graph"].find(
    (node: { "@type"?: string }) => node["@type"] === "Organization",
  );
  expect(organization.logo).toEqual({
    "@type": "ImageObject",
    url: "https://fiscal.ge/fiscal-ge-logo.svg",
    width: 520,
    height: 650,
  });
  expect(raw).not.toContain("sameAs");
  expect(raw).not.toContain("SearchAction");

  const logo = await request.get(`${BASE_URL}/fiscal-ge-logo.svg`);
  expect(logo.status()).toBe(200);
  expect(logo.headers()["content-type"]).toMatch(/^image\/svg\+xml/);
});

test("raw homepage response retains meaningful content, heading order, and core links", async ({ request }) => {
  const response = await request.get(`${BASE_URL}/`);
  expect(response.ok()).toBe(true);
  const html = await response.text();
  const serverHtml = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
  const meaningfulText = serverHtml
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const headingSequence = [...serverHtml.matchAll(/<h([1-6])(?:\s[^>]*)?>/gi)].map((match) => `H${match[1]}`);
  const serverLinkHrefs = [...serverHtml.matchAll(/<a\b[^>]*\bhref=(["'])(.*?)\1[^>]*>/gi)].map(
    (match) => match[2],
  );

  expect(meaningfulText.length).toBeGreaterThan(500);
  // H1, the ten chapters, sources and ask AI; the AI card's walk-through is an H3 under its H2.
  expect(headingSequence).toEqual(["H1", ...Array(12).fill("H2"), "H3"]);
  expect(serverLinkHrefs).toContain("/explorer");
  expect(serverLinkHrefs).toContain("/explorer/analysis");
  expect(serverLinkHrefs).toContain("/explorer/deficit");
  expect(serverLinkHrefs).toContain("/methodology");
});

test("root metadata publishes the reviewed browser and Apple icons", async ({ page }) => {
  await page.goto(`${BASE_URL}/`);
  const iconHrefs = await page.locator('link[rel="icon"]').evaluateAll((links) =>
    links.map((link) => (link as HTMLLinkElement).href),
  );
  const appleHref = await page.locator('link[rel="apple-touch-icon"]').getAttribute("href");
  expect(iconHrefs.some((href) => href.includes("/icon.svg"))).toBe(true);
  expect(appleHref).toContain("/apple-icon.png");

  const emittedHrefs = [...iconHrefs, new URL(appleHref!, BASE_URL).href];
  for (const [pathname, expectedContentType] of [
    ["/favicon.ico", "image/x-icon"],
    ["/icon.svg", "image/svg+xml"],
    ["/apple-icon.png", "image/png"],
  ] as const) {
    const href = emittedHrefs.find((candidate) => new URL(candidate).pathname === pathname);
    expect(href, `${pathname} metadata link`).toBeDefined();
    const response = await page.evaluate(async (url) => {
      const result = await fetch(url, { cache: "no-store" });
      return {
        contentType: result.headers.get("content-type"),
        ok: result.ok,
      };
    }, href!);
    expect(response.ok).toBe(true);
    expect(response.contentType).toBe(expectedContentType);
  }
});

test("municipality navigation uses crawlable links", async ({ page }) => {
  await page.goto(`${BASE_URL}/explorer/municipalities`);
  const municipalityHrefs = await page
    .getByTestId("municipal-list-row")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  // Georgia heads the list, then the 64 municipalities.
  expect(municipalityHrefs.shift()).toBe("/explorer/municipalities/georgia");
  expect(municipalityHrefs).toHaveLength(64);
  expect(new Set(municipalityHrefs)).toEqual(
    new Set(MUNICIPALITY_ROUTES.map(({ slug }) => `/explorer/municipalities/${slug}`)),
  );
});

test("municipality metadata description uses reviewed punctuation", async ({ page }) => {
  await page.goto(`${BASE_URL}/explorer/municipalities/tbilisi`);
  const description = page.locator('meta[name="description"]');
  await expect(description).toHaveAttribute("content", /ქალაქ თბილისის მუნიციპალიტეტის ფაქტობრივი ბიუჯეტი/);
  await expect(description).not.toHaveAttribute("content", /მუნიციპალიტეტიის/);
});

test("legacy municipality codes redirect directly to their canonical slugs and keep browser hash state", async ({ page, request }) => {
  test.setTimeout(60_000);

  for (const { code, slug } of MUNICIPALITY_ROUTES) {
    const oldResponse = await request.get(`${BASE_URL}/explorer/municipalities/${code}`, { maxRedirects: 0 });
    expect(oldResponse.status(), code).toBe(308);
    expect(oldResponse.headers().location, code).toBe(`/explorer/municipalities/${slug}`);
    const slugResponse = await request.get(`${BASE_URL}/explorer/municipalities/${slug}`, { maxRedirects: 0 });
    expect(slugResponse.status(), slug).toBe(200);
  }

  await page.goto(`${BASE_URL}/explorer/municipalities/06#r=2016-2021`);
  await expect(page).toHaveURL((url) =>
    url.pathname === "/explorer/municipalities/batumi" && new URLSearchParams(url.hash.slice(1)).get("r") === "2016-2021",
  );
  await expect(page.getByTestId("range-start-handle")).toHaveAttribute("aria-valuenow", "2016");
  await expect(page.getByTestId("range-end-handle")).toHaveAttribute("aria-valuenow", "2021");
  expect((await request.get(`${BASE_URL}/explorer/municipalities/unknown`)).status()).toBe(404);
});

test("sitemap publishes every municipality slug and no numeric municipality page", async ({ request }) => {
  const xml = await (await request.get(`${BASE_URL}/sitemap.xml`)).text();
  const paths = [...xml.matchAll(/<loc>https:\/\/[^/]+([^<]+)<\/loc>/g)].map((match) => match[1]);
  const municipalityPaths = paths.filter((path) => /^\/explorer\/municipalities\/(?!georgia$|region\/)/.test(path));

  expect(municipalityPaths).toEqual(MUNICIPALITY_ROUTES.map(({ slug }) => `/explorer/municipalities/${slug}`));
  expect(municipalityPaths.some((path) => /\/\d{2}$/.test(path))).toBe(false);
});

test("sitemap keeps its XML contract and offers a readable browser view", async ({ page, request }) => {
  const response = await request.get(`${BASE_URL}/sitemap.xml`);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]?.toLowerCase()).toContain("application/xml");

  const xml = await response.text();
  expect(xml).toContain('<?xml-stylesheet type="text/xsl" href="/sitemap.xsl"?>');
  // The sitemap builder's URLs, the trade pages among them, are asserted in tests/seo/routes.test.ts.
  // 1550 less the 19 old topic hubs and their 19 English mirrors, plus the 8 group pages in both languages, plus main's 14 Money and banks pairs (Who borrows, Loans by region and its 12 area pages), plus Largest electricity users in both languages.
  expect([...xml.matchAll(/<loc>https:\/\/[^<]+<\/loc>/g)]).toHaveLength(1558);

  const consoleIssues: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleIssues.push(message.text());
  });
  page.on("pageerror", (error) => consoleIssues.push(error.message));

  for (const viewport of [
    { width: 1366, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const navigation = await page.goto(`${BASE_URL}/sitemap.xml`);
    expect(navigation?.status()).toBe(200);
    await expect(page).toHaveTitle("Fiscal.ge / XML sitemap");
    await expect(page.getByRole("heading", { name: "Public pages" })).toHaveCount(1);
    await expect(page.locator(".sitemap-row")).toHaveCount(1558);
    await expectNoPageOverflow(page);

    if (viewport.width < 720) {
      const firstRowGeometry = await page.locator(".sitemap-row").first().evaluate((row) => {
        const url = row.querySelector<HTMLElement>(".url")!.getBoundingClientRect();
        const lastModified = row.querySelector<HTMLElement>(".last-modified")!.getBoundingClientRect();
        return { urlBottom: url.bottom, lastModifiedTop: lastModified.top };
      });
      expect(firstRowGeometry.lastModifiedTop).toBeGreaterThanOrEqual(firstRowGeometry.urlBottom);
    }
  }

  expect(consoleIssues).toEqual([]);
});

test("municipality index server-renders the existing country and region tab links", async ({ page, request }) => {
  const response = await request.get(`${BASE_URL}/explorer/municipalities`);
  expect(response.ok()).toBe(true);
  const html = await response.text();
  const countryHrefs = html.match(/href="\/explorer\/municipalities\/georgia"/g) ?? [];
  const regionHrefs = html.match(/href="\/explorer\/municipalities\/region\/[^\"]+"/g) ?? [];
  const municipalityHrefs = [
    ...html.matchAll(/href="(\/explorer\/municipalities\/(?!georgia")[a-z][a-z0-9-]*)"/g),
  ].map((match) => match[1]);
  // Georgia heads both tabs.
  expect(countryHrefs).toHaveLength(2);
  expect(regionHrefs).toHaveLength(11);
  expect(municipalityHrefs).toHaveLength(64);
  expect(new Set(municipalityHrefs)).toEqual(
    new Set(MUNICIPALITY_ROUTES.map(({ slug }) => `/explorer/municipalities/${slug}`)),
  );
  expect(html).toMatch(/data-testid="municipal-list-region"[^>]* hidden=""/);

  await page.goto(`${BASE_URL}/explorer/municipalities`);

  const country = page.locator('a[href="/explorer/municipalities/georgia"]');
  const regions = page.locator('a[href^="/explorer/municipalities/region/"]');
  await expect(country).toHaveCount(2);
  await expect(regions).toHaveCount(11);
  await expect(country.first()).toBeVisible();
  await expect(country.last()).toBeHidden();
  await expect(regions.first()).toBeHidden();
  await expect(page.getByTestId("municipal-list-row")).toHaveCount(65);

  await page.getByTestId("level-region").click();
  await expect(country.first()).toBeHidden();
  await expect(country.last()).toBeVisible();
  await expect(regions.first()).toBeVisible();
  await expect(page.getByTestId("municipal-list-row")).toHaveCount(12);
});

test("municipality breadcrumbs include the region in visible and structured hierarchy", async ({ page }) => {
  await page.goto(`${BASE_URL}/explorer/municipalities/chiatura`);

  // Only the trail on screen: below 768px a separate back-link replaces it.
  const visibleLabels = await page
    .locator('nav[aria-label="ნავიგაციის ბილიკი"]:visible')
    .locator('a, [aria-current="page"]')
    .allTextContents();
  const structured = await page.locator('[data-testid="breadcrumb-json-ld"]').textContent();
  const structuredLabels = JSON.parse(structured ?? "{}").itemListElement.map(
    (item: { name: string }) => item.name,
  );

  expect(visibleLabels).toEqual([
    "მთავარი",
    "მონაცემები",
    "ბიუჯეტი",
    "მუნიციპალიტეტები",
    "იმერეთი",
    "ჭიათურა",
  ]);
  expect(structuredLabels).toEqual([
    "მთავარი",
    "მონაცემები",
    "ბიუჯეტი",
    "მუნიციპალიტეტები",
    "იმერეთი",
    "ჭიათურა",
  ]);
  await expect(page.locator('nav[aria-label="ნავიგაციის ბილიკი"]:visible a', { hasText: "იმერეთი" })).toHaveAttribute(
    "href",
    "/explorer/municipalities/region/imereti",
  );
});

test("Tbilisi municipality breadcrumbs distinguish the region from the city", async ({ page }) => {
  await page.goto(`${BASE_URL}/explorer/municipalities/tbilisi`);

  const expectedLabels = [
    "მთავარი",
    "მონაცემები",
    "ბიუჯეტი",
    "მუნიციპალიტეტები",
    "თბილისის რეგიონი",
    "თბილისი",
  ];
  const visibleLabels = await page
    .locator('nav[aria-label="ნავიგაციის ბილიკი"]:visible')
    .locator('a, [aria-current="page"]')
    .allTextContents();
  const structured = await page.locator('[data-testid="breadcrumb-json-ld"]').textContent();
  const structuredLabels = JSON.parse(structured ?? "{}").itemListElement.map(
    (item: { name: string }) => item.name,
  );

  expect(visibleLabels).toEqual(expectedLabels);
  expect(structuredLabels).toEqual(expectedLabels);
  await expect(page.locator('nav[aria-label="ნავიგაციის ბილიკი"]:visible a', { hasText: "თბილისის რეგიონი" })).toHaveAttribute(
    "href",
    "/explorer/municipalities/region/tbilisi",
  );
});

// The Budget hub moved from /explorer to the Budget group page, which keeps its one lead line.
test("the Budget group page states its data scope in one lead line", async ({ page }) => {
  await page.goto(`${BASE_URL}/explorer/budget`);

  const introduction = page.locator("h1 + p");
  await expect(introduction).toHaveText("ბიუჯეტი, ვალი და დეფიციტი");
});

test("methodology exposes a stable processed-data download", async ({ page, request }) => {
  await page.goto(`${BASE_URL}/methodology/expenditure`);
  await expect(page.getByTestId("processed-dataset-download")).toHaveAttribute(
    "href",
    "/downloads/data/national-expenditure.csv",
  );
  const response = await request.get(`${BASE_URL}/downloads/data/national-expenditure.csv`);
  expect(response.ok()).toBe(true);
  expect((await response.body()).subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
});

for (const [route, expectedLabels] of [
  ["/methodology", ["მთავარი", "მეთოდოლოგია"]],
  ["/methodology/expenditure", ["მთავარი", "მეთოდოლოგია", "ხარჯების მეთოდოლოგია"]],
] as const) {
  test(`${route} keeps visible and structured breadcrumbs aligned`, async ({ page }) => {
    await page.goto(`${BASE_URL}${route}`);
    const visibleLabels = await page
      .locator('nav[aria-label="ნავიგაციის ბილიკი"] [data-breadcrumb-label]')
      .allTextContents();
    const structured = await page.locator('[data-testid="breadcrumb-json-ld"]').textContent();
    const structuredLabels = JSON.parse(structured ?? "{}").itemListElement.map(
      (item: { name: string }) => item.name,
    );

    expect(visibleLabels).toEqual([...expectedLabels]);
    expect(structuredLabels).toEqual([...expectedLabels]);
  });
}

test("the municipal parent dataset lists exactly the entity pages that exist", async ({ page, request }) => {
  await page.goto(`${BASE_URL}/explorer/municipalities`);
  const parent = JSON.parse(
    (await page.getByTestId("explorer-dataset-json-ld").textContent()) ?? "{}",
  );
  const parts: string[] = parent.hasPart.map((part: { "@id": string }) => part["@id"]);
  for (const part of parent.hasPart) {
    expect(part["@type"]).toBe("Dataset");
    expect(part.name.length).toBeGreaterThan(0);
    expect(part.description.length).toBeGreaterThanOrEqual(50);
    expect(part.creator).toMatchObject({ "@type": "Organization", name: "Fiscal.ge" });
    expect(part.license).toBe("https://creativecommons.org/licenses/by/4.0/");
    expect(part).not.toHaveProperty("distribution");
  }

  // The sitemap is the site's own statement of which entity pages exist, so the
  // two cannot drift apart without this failing.
  const sitemap = await (await request.get(`${BASE_URL}/sitemap.xml`)).text();
  // This is the Georgian page, and a Dataset @id follows its page's language,
  // so its parts are the Georgian URLs; the /en twins list the /en ones.
  const entityUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((match) => match[1])
    .filter((url) => /\/explorer\/municipalities\/./.test(url) && !url.includes("/en/"));

  expect(parts.toSorted()).toEqual(entityUrls.map((url) => `${url}#dataset`).toSorted());
  expect(new Set(parts).size).toBe(parts.length);

  // ...and the relationship closes in the other direction.
  for (const route of ["/explorer/municipalities/tbilisi", "/explorer/municipalities/georgia"]) {
    await page.goto(`${BASE_URL}${route}`);
    const child = JSON.parse(
      (await page.getByTestId("explorer-dataset-json-ld").textContent()) ?? "{}",
    );
    expect(child.isPartOf["@id"]).toBe("https://fiscal.ge/explorer/municipalities#dataset");
    expect(parts).toContain(child["@id"]);
  }
});

test("the country aggregate does not claim the per-resident measure", async ({ page }) => {
  await page.goto(`${BASE_URL}/explorer/municipalities/georgia`);
  const node = JSON.parse(
    (await page.getByTestId("explorer-dataset-json-ld").textContent()) ?? "{}",
  );
  const measures = node.variableMeasured.map((measure: { propertyID: string }) => measure.propertyID);
  expect(measures).toEqual(["amount_gel", "share_of_total_pct"]);
});

// Release 2 page titles: every place page of these families is titled for the way people search.
const PLACE_TITLE_FAMILY =
  /^\/explorer\/(?:demography\/population|education\/(?:schools|kindergartens)|health\/(?:pensions|subsistence-allowance|causes-of-death\/regions)|unemployment\/regions|wages\/regions|money\/regions|business\/regions|housing\/regions|internet\/homes|transport\/regions|living-standards\/(?:income|spending)\/regions|science-culture\/museums|environment\/(?:waste|forests)|economy\/regions)\/[^/]+(?:\/[^/]+)?$/;

test("sitemap-wide: every deep explorer page has a unique title, and place-page titles are search-shaped", async ({ request }) => {
  test.setTimeout(180_000);

  const xml = await (await request.get(`${BASE_URL}/sitemap.xml`)).text();
  const paths = [...xml.matchAll(/<loc>https:\/\/[^/]+([^<]+)<\/loc>/g)].map((match) => match[1]!);
  // Four or more path segments, counted after the optional /en prefix, so a Georgian page and its English mirror
  // sit at the same depth (/explorer/demography/population/khashuri is 4; /en/explorer/... is also 4).
  const deepPaths = paths.filter((path) => {
    const unprefixed = path.replace(/^\/en(?=\/)/, "");
    return unprefixed.startsWith("/explorer/") && unprefixed.split("/").length - 1 >= 4;
  });
  expect(deepPaths.length).toBeGreaterThan(1000);

  const titles = new Map<string, string>();
  const queue = [...deepPaths];
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (queue.length > 0) {
        const path = queue.shift()!;
        const response = await request.get(`${BASE_URL}${path}`);
        expect(response.status(), path).toBe(200);
        const match = (await response.text()).match(/<title[^>]*>([^<]*)<\/title>/);
        expect(match, `${path} has a <title>`).not.toBeNull();
        titles.set(path, match![1]!.replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"'));
      }
    }),
  );

  const byTitle = new Map<string, string[]>();
  for (const [path, title] of titles) byTitle.set(title, [...(byTitle.get(title) ?? []), path]);
  const duplicates = [...byTitle].filter(([, group]) => group.length > 1).map(([title, group]) => `${title}: ${group.join(", ")}`);
  expect(duplicates).toEqual([]);

  const familyPaths = deepPaths.filter((path) => PLACE_TITLE_FAMILY.test(path.replace(/^\/en(?=\/)/, "")));
  expect(familyPaths.length).toBeGreaterThanOrEqual(1080); // 540 per language today
  const dashed = familyPaths.filter((path) => titles.get(path)!.includes(" — "));
  expect(dashed).toEqual([]);
  const unshaped = familyPaths.filter((path) => !/ \d{4}(\/\d{2})? \| Fiscal\.ge$/.test(titles.get(path)!));
  expect(unshaped).toEqual([]);

  const georgianInEnglish = deepPaths.filter((path) => path.startsWith("/en/") && /[Ⴀ-ჿ]/.test(titles.get(path)!));
  expect(georgianInEnglish).toEqual([]);
});
