import { describe, expect, test } from "vitest";
import type { FileCheck, SourceCheckReport } from "../../../lib/data/sourceUpdates/checkSources";
import { renderReportMarkdown } from "../../../lib/data/sourceUpdates/report";

const file = (status: FileCheck["status"], name: string, detail = ""): FileCheck =>
  ({ dataset_id: "x", source_id: name, official_filename: name, archived_url: "", current_url: null, status, detail });

const report: SourceCheckReport = {
  checked_at: "2026-12-09",
  datasets: [
    { dataset_id: "crime", topic_en: "Crime", summary: "attention", files: [file("not_listed", "crimes.xlsx", "file name no longer on the category page")], releases: [] },
    { dataset_id: "inflation", topic_en: "Inflation", summary: "new", files: [file("changed", "cpi-yoy.xlsx"), file("unchanged", "weights.xlsx")], releases: [] },
    { dataset_id: "social-protection", topic_en: "Social protection", summary: "waiting_on_device", files: [file("needs_device", "export.php")], releases: [] },
    { dataset_id: "business", topic_en: "Business", summary: "quiet", files: [], releases: [{ date: "2026-12-03", title: "Activities of Enterprises (III Quarter, 2026)" }] },
    { dataset_id: "health", topic_en: "Health", summary: "quiet", files: [], releases: [{ date: "2026-12-20", title: "Indicators of Health Care" }] },
  ],
};

describe("renderReportMarkdown", () => {
  test("leads with the date and new data, then the other sections in order", () => {
    const md = renderReportMarkdown(report);
    expect(md.split("\n")[0]).toBe("# Official sources check — 2026-12-09");
    const order = ["## New data", "## Needs attention", "## Waiting for the owner's computer", "## Announced but not seen yet"].map(h => md.indexOf(h));
    expect(order.every(i => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(md).toMatch(/Inflation[\s\S]*cpi-yoy\.xlsx/);
    expect(md).not.toMatch(/weights\.xlsx/);
    expect(md).toMatch(/crimes\.xlsx — file name no longer on the category page/);
  });

  test("does not list a release already archived on or after its date", () => {
    const md = renderReportMarkdown({ checked_at: "2026-12-10", datasets: [
      { dataset_id: "inflation", topic_en: "Inflation", summary: "quiet", files: [], latest_retrieved_at: "2026-12-09", releases: [{ date: "2026-12-03", title: "Consumer Price Index (November, 2026)" }] },
      { dataset_id: "business", topic_en: "Business", summary: "quiet", files: [], latest_retrieved_at: "2026-11-01", releases: [{ date: "2026-12-03", title: "Activities of Enterprises" }] },
    ] });
    expect(md).not.toMatch(/Consumer Price Index/);
    expect(md).toMatch(/Business: Activities of Enterprises, 2026-12-03/);
  });

  test("lists a past release of a quiet dataset, not a future one", () => {
    const md = renderReportMarkdown(report);
    expect(md).toMatch(/Business: Activities of Enterprises \(III Quarter, 2026\), 2026-12-03/);
    expect(md).not.toMatch(/Indicators of Health Care/);
  });

  test("shows problems and blocked files of a dataset that also has new data", () => {
    const md = renderReportMarkdown({ checked_at: "2026-12-09", datasets: [{ dataset_id: "social-protection", topic_en: "Social protection", summary: "new",
      files: [file("changed", "cpi.xlsx"), file("not_listed", "gone.xlsx", "ambiguous: 1, 2"), file("needs_device", "export.php")],
      releases: [] }] });
    expect(md).toMatch(/## Needs attention[\s\S]*gone\.xlsx — ambiguous: 1, 2/);
    expect(md).toMatch(/## Waiting for the owner's computer[\s\S]*export\.php/);
  });

  test("ends with the quiet count and skips empty sections", () => {
    const md = renderReportMarkdown({ checked_at: "2026-12-09", datasets: [{ dataset_id: "gdp", topic_en: "GDP", summary: "quiet", files: [], releases: [] }] });
    expect(md.trim().split("\n").at(-1)).toBe("1 datasets quiet.");
    expect(md).not.toMatch(/## /);
  });
});
