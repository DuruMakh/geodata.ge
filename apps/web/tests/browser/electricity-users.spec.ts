import { expect, test } from "@playwright/test";
import ExcelJS from "exceljs";
const toggle = (page: import("@playwright/test").Page, id: string) => page.locator(`[data-series-id="${id}"]`).getByTestId("series-row-toggle");
const PATH = "/explorer/energy-food/electricity-users";

for (const prefix of ["", "/en"]) {
  test(`Largest electricity users: total only, the 2025 top 20 and a line per ticked company (${prefix || "ka"})`, async ({ page }) => {
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${prefix}${PATH}`);
    await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");
    await expect(page.getByTestId("series-status")).toContainText("1 / 22");
    await expect(toggle(page, "electricity_buyer.total")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[role="tablist"]')).toHaveCount(0);
    const ranking = page.getByTestId("electricity-users-ranking-row");
    await expect(ranking).toHaveCount(20);
    await expect(ranking.first()).toHaveAttribute("data-entity-id", "electricity_buyer.zestafoni_ferroalloy_plant");
    await expect(ranking.first()).toContainText("850.5");
    await expect(page.getByTestId("electricity-users-other-row")).toHaveCount(1);
    await toggle(page, "electricity_buyer.ai_tech_solutions").click();
    await expect(page.getByTestId("series-status")).toContainText("2 / 22");
    await expect(page).toHaveURL(/sel=electricity_buyer\.total%2Celectricity_buyer\.ai_tech_solutions|sel=electricity_buyer\.total,electricity_buyer\.ai_tech_solutions/);
    expect(errors).toEqual([]);
  });

  test(`ending the range in 2021 ranks that year's companies (${prefix || "ka"})`, async ({ page }) => {
    await page.goto(`${prefix}${PATH}#view=line&sel=electricity_buyer.total&start=2019&end=2021`);
    await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");
    await expect(page.getByTestId("electricity-users-ranking")).toHaveAttribute("data-end-year", "2021");
    const ranking = page.getByTestId("electricity-users-ranking-row");
    await expect(ranking.first()).toHaveAttribute("data-entity-id", "electricity_buyer.zestafoni_ferroalloy_plant");
    await expect(ranking.first()).toContainText("947.9");
    await expect(page.locator('[data-testid="electricity-users-ranking-row"][data-entity-id="electricity_buyer.bfdc"]')).toContainText("433.6");
  });

  test(`the line under the title stays on one line at 375px (${prefix || "ka"})`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`${prefix}${PATH}`);
    await expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");
    await page.evaluate(() => document.fonts.ready);
    const latest = page.getByTestId("electricity-users-latest");
    await expect(latest).toContainText("2025");
    await expect(latest).toContainText("3,429.8");
    const { height, lineHeight } = await latest.evaluate(element => ({ height: element.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(element).lineHeight) }));
    expect(height, "the latest line stays on one line").toBeLessThan(lineHeight * 1.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("Excel follows the selection and links ESCO's balance of each year shown", async ({ page }) => {
  await page.goto(`/en${PATH}#view=line&sel=electricity_buyer.total,electricity_buyer.zestafoni_ferroalloy_plant&start=2024&end=2025`);
  await expect(page.getByTestId("series-status")).toContainText("2 / 22");
  const pending = page.waitForEvent("download"); await page.getByTestId("electricity-users-excel-download").click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe("fiscal-electricity-users-2024-2025-en.xlsx");
  const excel = new ExcelJS.Workbook(); await excel.xlsx.readFile((await download.path())!);
  expect(excel.worksheets.map(sheet => sheet.name)).toEqual(["Summary", "Data", "Sources"]);
  const links = excel.getWorksheet("Sources")!.getColumn(4).values.filter(value => typeof value === "object" && value !== null && "hyperlink" in value) as { hyperlink: string }[];
  expect(links.map(link => new URL(link.hyperlink).pathname.split("/").at(-1))).toEqual(["energobalans_2024_geo.pdf", "energobalans_2025_geo.pdf"]);
});
