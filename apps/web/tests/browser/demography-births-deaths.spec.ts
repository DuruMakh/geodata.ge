import { expect, test, type Page } from "@playwright/test";
import { TEST_BASE_URL } from "./test-base-url";

const expectAppReady = (page: Page) => expect(page.locator("body")).toHaveAttribute("data-app-ready", "true");

test.describe("births and deaths on a place page", () => {
  // U26-13: the section has no lead line; its table names the place and the years.
  for (const [path, caption] of [
    ["/en/explorer/demography/population/georgia", "Births, deaths and natural increase, Georgia, 2014–2025"],
    ["/en/explorer/demography/population/region/imereti", "Births, deaths and natural increase, Imereti, 2015–2025"],
    ["/en/explorer/demography/population/batumi", "Births, deaths and natural increase, Batumi, 2015–2025"],
  ] as const) {
    test(`${path} ends with its section`, async ({ page }) => {
      await page.goto(`${TEST_BASE_URL}${path}`);
      await expectAppReady(page);
      const section = page.getByTestId("vital-section");
      await expect(section).not.toContainText("Births and deaths registered in");
      await section.getByTestId("vital-mode-table").click();
      // The section's own table, in its chart panel; its data-table block (DESIGN.md §8.4) follows the panel.
      const table = section.getByTestId("vital-chart-panel").getByRole("table");
      await expect(table).toContainText(caption);
      await expect(table).toContainText("Natural increase");
    });
  }

  test("the section downloads its workbook", async ({ page }) => {
    await page.goto(`${TEST_BASE_URL}/en/explorer/demography/population/batumi`);
    await expectAppReady(page);
    const pending = page.waitForEvent("download");
    await page.getByTestId("vital-excel-download").click();
    const download = await pending;
    expect(download.suggestedFilename()).toMatch(/demography-births-deaths-batumi-2015-2025/);
  });
});

test.describe("births, deaths and fertility page", () => {
  test("lists places, opens a place at its section, and shows fertility and life expectancy", async ({ page }) => {
    await page.goto(`${TEST_BASE_URL}/en/explorer/demography/births-deaths`);
    await expectAppReady(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Births, deaths and fertility");
    await expect(page.getByText("53 of 64")).toBeVisible();
    await expect(page.getByTestId("fertility-section").getByTestId("chart-break")).toHaveCount(0);
    await expect(page.getByTestId("asfr-legend")).toContainText("2014");
    await expect(page.getByTestId("life-section")).toBeVisible();
    await page.locator('a[href="/en/explorer/demography/population/batumi#births-deaths"]').first().click();
    await expect(page).toHaveURL(/\/population\/batumi#births-deaths$/);
    await expect(page.getByTestId("vital-section")).toBeInViewport();
    // The Georgian page renders.
    await page.goto(`${TEST_BASE_URL}/explorer/demography/births-deaths`);
    await expectAppReady(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("შობადობა და სიკვდილიანობა");
  });
});
