import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { geostatMediaId, listGeostatFiles, normalizeFileName, parseGeostatCalendar, releasesNear } from "../../../lib/data/sourceUpdates/geostat";

const fixture = (name: string) => fs.readFile(path.join(process.cwd(), "tests/fixtures/source-updates", name), "utf8");
const PAGE = "https://www.geostat.ge/en/modules/categories/326";

describe("Geostat category pages", () => {
  test("lists each file under its normalized name with a canonical www URL", async () => {
    const files = listGeostatFiles(await fixture("geostat-category-326.html"), PAGE);
    expect(files.get("0502en0101_turnover.xlsx")).toEqual(["https://www.geostat.ge/media/84658/0502EN0101_Turnover.xlsx"]);
    expect(files.get("relative-link-example.xlsx")).toEqual(["https://www.geostat.ge/media/84700/Relative-Link-Example.xlsx"]);
  });

  test("keeps every link when a file name appears twice", async () => {
    const files = listGeostatFiles(await fixture("geostat-category-326.html"), PAGE);
    expect(files.get("0502en0109_purchase-of-goods-and-services.xlsx")).toEqual([
      "https://www.geostat.ge/media/84666/0502EN0109_Purchase-of-goods-and-services.xlsx",
      "https://www.geostat.ge/media/70001/0502EN0109_Purchase-of-goods-and-services.xlsx",
    ]);
  });

  test("normalizes encoding and case so archived names match page links", () => {
    expect(normalizeFileName("https://geostat.ge/media/84609/consumer-price-index-2010%3D100.xlsx")).toBe("consumer-price-index-2010=100.xlsx");
    expect(normalizeFileName("consumer-price-index-2010=100.xlsx")).toBe("consumer-price-index-2010=100.xlsx");
    expect(normalizeFileName("Consumer-Price-Indices-%28Previous-month%3D100%29.XLSX")).toBe("consumer-price-indices-(previous-month=100).xlsx");
  });

  test("unescapes HTML entities in links", () => {
    const files = listGeostatFiles('<a href="https://geostat.ge/media/74831/R&amp;D-Personal.xlsx">x</a>', PAGE);
    expect(files.get("r&d-personal.xlsx")).toEqual(["https://www.geostat.ge/media/74831/R&D-Personal.xlsx"]);
  });

  test("reads the media id from a media URL only", () => {
    expect(geostatMediaId("https://geostat.ge/media/83082/x.xlsx")).toBe(83082);
    expect(geostatMediaId("https://www.geostat.ge/en/modules/categories/326")).toBeNull();
  });
});

describe("Geostat release calendar", () => {
  test("parses every dated release of the year", async () => {
    const entries = parseGeostatCalendar(await fixture("geostat-calendar-2026.html"), 2026);
    expect(entries).toHaveLength(425);
    expect(entries).toContainEqual({ date: "2026-01-05", title: "Consumer Price Index (December, 2025)" });
  });

  test("finds releases near a date by title prefix only", async () => {
    const entries = parseGeostatCalendar(await fixture("geostat-calendar-2026.html"), 2026);
    expect(releasesNear(entries, ["Consumer Price Index"], "2026-12-09", 14, 30)).toEqual([{ date: "2026-12-03", title: "Consumer Price Index (November, 2026)" }]);
    expect(releasesNear(entries, ["consumer price index"], "2026-12-09", 14, 30).some(e => e.title.startsWith("Harmonised"))).toBe(false);
  });
});
