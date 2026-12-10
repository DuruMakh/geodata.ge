import { expect, test, type Page } from "@playwright/test";
import ExcelJS from "exceljs";

const SECTIONS = ["energy-supply", "electricity", "energy-use", "food-self-sufficiency", "farming"] as const;
const toggle = (id: string) => `[data-series-id="${id}"] [data-testid="series-row-toggle"]`;
const caret = (id: string) => `[data-series-id="${id}"] [aria-expanded]`;
const ready = (page: Page) => expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");


// 768px (and page overflow at every width) is in the layout pass of mobile-fit-charts.spec.ts.
for (const prefix of ["", "/en"]) for (const width of [390, 1440]) {
  test(`every ${prefix || "ka"} page shows no page tabs and selects only its total at ${width}px`, async ({ page }) => {
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    for (const section of SECTIONS) {
      await page.goto(`${prefix}/explorer/energy-food/${section}`);
      await ready(page);
      await expect(page.getByTestId(`energy-food-${section}`)).toBeVisible();
      await expect(page.locator('[data-testid^="energy-food-tab"]')).toHaveCount(0);
      await expect(page.getByTestId("series-status")).toContainText("1 /");
      await expect(page.locator('[data-testid="series-row-toggle"][aria-pressed="true"]')).toHaveCount(1);
      // Energy use states the latest final use.
      if (prefix && section === "energy-use") {
        await expect(page.getByTestId("energy-food-latest")).toHaveText("Final energy use · 2024: 5,456.7");
        await expect(page.getByTestId("series-status")).toContainText("1 / 7");
      }
    }
    expect(errors).toEqual([]);
  });
}

test("energy supply defaults to domestic supply and states the latest supply and imports", async ({ page }) => {
  await page.goto("/en/explorer/energy-food/energy-supply");
  await ready(page);
  await expect(page.getByTestId("energy-food-latest")).toHaveText("Energy supply · 2024: 5,914.5 · imports 5,099.0");
  await expect(page.locator(toggle("energy.supply.total"))).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(toggle("energy.production.total"))).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("series-status")).toContainText("1 / 4");
  await expect(page.getByTestId("source-label")).toContainText("Energy Balance of Georgia");
  await expect(page.getByTestId("source-label").getByRole("link")).toHaveAttribute("href", "/en/methodology/energy-food");
});

test("electricity supply 2023 is negative in the table (Review Focus 3)", async ({ page }) => {
  await page.goto("/en/explorer/energy-food/energy-supply");
  await ready(page);
  await page.locator(caret("energy.supply.total")).click();
  await page.locator(toggle("energy.supply.electricity")).click();
  await expect(page.getByTestId("series-status")).toContainText("1 / 4");
  const start = page.getByTestId("range-start-handle");
  for (let presses = 0; await start.getAttribute("aria-valuenow") !== "2022"; presses++) {
    expect(presses, "the start handle should reach 2022 within 20 presses").toBeLessThan(20);
    await start.press("ArrowRight");
  }
  // The axis reaches below zero rather than clipping the 2023 value.
  await expect.poll(() => page.getByTestId("chart-panel").getByText(/^−[\d,]+\s*$/).count()).toBeGreaterThanOrEqual(1);
  await page.getByTestId("chart-mode-table").click();
  const table = page.getByTestId("explorer-table");
  await expect(table.locator("thead")).toContainText("2022");
  await expect(table.locator("thead")).not.toContainText("2021");
  const electricity = table.locator("tbody tr", { hasText: "Electricity" });
  await expect(electricity).toContainText("−58.3");
  await expect(page).toHaveURL(/start=2022/);
});

test("electricity keeps the wind gap before 2016 as a chart, not the empty callout (Review Focus 4)", async ({ page }) => {
  await page.goto("/en/explorer/energy-food/electricity#start=2013&end=2015&sel=electricity.production.total,electricity.production.wind");
  await ready(page);
  await expect(page.getByTestId("energy-food-latest")).toHaveText("Electricity production · 2024: 14,234.1 GWh · imports 2,301.8 · exports 2,121.7");
  await expect(page.locator(toggle("electricity.production.wind"))).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("no-selection-callout")).toHaveCount(0);
  await expect(page.getByTestId("chart-panel").locator("svg").first()).toBeVisible();
  // The panel names the unit; axis ticks carry numbers only.
  await expect(page.getByTestId("chart-panel").locator("svg").first()).not.toContainText("GWh");
  await page.getByTestId("chart-mode-table").click();
  const wind = page.getByTestId("explorer-table").locator("tbody tr", { hasText: "Wind and solar plants" });
  await expect(wind).toContainText("—");
  await expect(wind).not.toContainText(/\b0\.0\b/);
});

test("food shows whole-number wheat self-sufficiency and nests four meats under meat", async ({ page }) => {
  await page.goto("/en/explorer/energy-food/food-self-sufficiency");
  await ready(page);
  await expect(page.getByTestId("energy-food-latest")).toHaveText("Wheat self-sufficiency · 2025: 19%");
  await expect(page.locator('[data-series-id="food.self_sufficiency.beef"]')).toHaveCount(0);
  await page.locator(caret("food.self_sufficiency.meat")).click();
  for (const meat of ["beef", "pork", "sheep_goat_meat", "poultry_meat"]) await expect(page.locator(`[data-series-id="food.self_sufficiency.${meat}"]`)).toBeVisible();
  await page.locator(toggle("food.self_sufficiency.beef")).click();
  // A nested tick is counted apart; the top-level count stays.
  await expect(page.getByTestId("series-status")).toContainText("1 / 8");
  await page.getByTestId("chart-mode-table").click();
  const wheat = page.getByTestId("explorer-table").locator("tbody tr").first();
  await expect(wheat).toContainText("Wheat");
  await expect(wheat.locator("td").last()).toHaveText("19%");
  await expect(page.getByTestId("explorer-table")).not.toContainText("19.0");
});

for (const [prefix, line] of [["", "პროდუქციის გამოშვება · 2025: 8,384.9 მლნ ₾"], ["/en", "Farm output · 2025: 8,384.9 million ₾"]] as const) {
  test(`farming defaults to farm output and states the 2025 value on one line at 375px (${prefix || "ka"})`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`${prefix}/explorer/energy-food/farming`);
    await ready(page);
    const latest = page.getByTestId("energy-food-latest");
    await expect(latest).toHaveText(line);
    const { height, lineHeight } = await latest.evaluate(element => ({ height: element.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(element).lineHeight) }));
    expect(height, "the latest line stays on one line").toBeLessThan(lineHeight * 1.5);
    await expect(page.locator(toggle("farming.output.total"))).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-testid="series-row-toggle"][aria-pressed="true"]')).toHaveCount(1);
    await expect(page.getByTestId("chart-panel")).toHaveAttribute("data-unit", "million_gel");
  });
}

test("ticking a price replaces the output selection and the unit label reads ₾ per kg", async ({ page }) => {
  await page.goto("/en/explorer/energy-food/farming");
  await ready(page);
  await page.locator(toggle("farming.price.wheat")).click();
  await expect(page.locator(toggle("farming.price.wheat"))).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(toggle("farming.output.total"))).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("chart-panel")).toHaveAttribute("data-unit", "price");
  await expect(page.getByTestId("chart-panel")).toContainText("₾ per kg");
  await expect(page.getByTestId("range-start-handle")).toHaveAttribute("aria-valuenow", "2014");
  await expect(page).toHaveURL(/sel=farming\.price\.wheat(&|$)/);
  // Prices read two decimals in the list, quantities one.
  await expect(page.locator('[data-series-id="farming.price.wheat"]')).toContainText("0.57");
  await expect(page.locator('[data-series-id="farming.harvest.grapes"]')).toContainText("348.9");
});

test("the list shows five headings and every row from the start", async ({ page }) => {
  await page.goto("/en/explorer/energy-food/farming");
  await ready(page);
  await expect(page.getByTestId("series-heading")).toHaveText(["Farm output, million ₾", "Harvests, thousand tonnes", "Livestock, thousand head", "Meat, milk and eggs", "Farm-gate prices, ₾ per kg"]);
  await expect(page.locator("[data-series-id]")).toHaveCount(41);
  await expect(page.locator("[data-series-id] [aria-expanded]")).toHaveCount(0);
  await expect(page.getByTestId("source-label")).toContainText("Agriculture");
});

test("clearing the selection shows the empty callout and disables Excel", async ({ page }) => {
  await page.goto("/en/explorer/energy-food/energy-supply");
  await ready(page);
  await expect(page.getByTestId("energy-food-excel-download")).toBeEnabled();
  await page.getByTestId("series-toggle-all").click();
  await expect(page.locator('[data-testid="series-row-toggle"][aria-pressed="true"]')).toHaveCount(0);
  await expect(page.getByTestId("no-selection-callout")).toBeVisible();
  await expect(page.getByTestId("energy-food-excel-download")).toBeDisabled();
});

test("Excel downloads an .xlsx of the selection", async ({ page }) => {
  await page.goto("/en/explorer/energy-food/electricity#start=2020&end=2024");
  await ready(page);
  const promise = page.waitForEvent("download"); await page.getByTestId("energy-food-excel-download").click();
  const download = await promise;
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.readFile((await download.path())!);
  expect(workbook.worksheets).toHaveLength(3);
  // The Sources sheet links to the fiscal.ge archive copies of the Geostat workbooks.
  const links: string[] = [];
  workbook.worksheets[2].eachRow(row => row.eachCell(cell => { const value = cell.value as { hyperlink?: string } | null; if (value && typeof value === "object" && value.hyperlink) links.push(value.hyperlink); }));
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) expect(link).toContain("/downloads/methodology/energy-food/files/");
});

test("switching to English keeps range, selection and table mode (Review Focus 5)", async ({ page }) => {
  await page.goto("/explorer/energy-food/energy-use#view=table&start=2018&end=2022&sel=energy.final.total,energy.final_fuel.natural_gas");
  await ready(page);
  await page.getByTestId("language-switch").getByRole("link", { name: "English", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/explorer\/energy-food\/energy-use#/);
  await ready(page);
  await expect(page.getByTestId("chart-panel")).toHaveAttribute("data-mode", "table");
  await expect(page.locator(toggle("energy.final_fuel.natural_gas"))).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("year-range-strip")).toContainText("2018–2022");
  await expect(page).toHaveURL(/start=2018/);
});

// U25-07: on a phone a year cell scrolled under the sticky label column passes behind a solid paper margin with a
// hairline edge, not a gradient (DESIGN.md §17), so no half figure shows against the label.
test("the table's sticky label column ends in a solid edge on a phone and on a desktop", async ({ page }) => {
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    // Four series: from four rows a phone table lists series as rows with a sticky label column (DESIGN.md §12).
    await page.goto("/explorer/energy-food/energy-supply#view=table&sel=energy.supply.total,energy.supply.natural_gas,energy.supply.oil_products,energy.supply.hydro");
    await ready(page);
    const table = page.getByTestId("explorer-table");
    const paper = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const soft = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.color = "var(--hairline-soft)";
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    // The header label cell and every body label cell: one straight rule, at the cell's right edge, in hairline-soft,
    // then a 10px solid paper margin; no gradient.
    for (const cell of [table.locator("thead th:first-child"), table.locator("tbody th[scope='row']").first(), table.locator("tbody th[scope='row']").last()]) {
      const edge = await cell.evaluate((element) => {
        const after = getComputedStyle(element, "::after");
        return {
          image: after.backgroundImage, color: after.backgroundColor, rule: after.borderLeftWidth, ruleColor: after.borderLeftColor,
          right: after.borderRightWidth, width: after.width, left: parseFloat(after.left), cellWidth: element.getBoundingClientRect().width,
          ruleX: element.getBoundingClientRect().right,
        };
      });
      expect(edge, `${width}px`).toMatchObject({ image: "none", color: paper, rule: "1px", ruleColor: soft, right: "0px", width: "10px" });
      expect(edge.left).toBeCloseTo(edge.cellWidth, 0);
    }
    const rules = await table.locator("thead th:first-child, tbody th[scope='row']").evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().right)));
    expect(new Set(rules).size, `${width}px: the header and body rules line up`).toBe(1);
  }
});
