import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { checkSources, politeFetcher, type Fetcher } from "../../../lib/data/sourceUpdates/checkSources";
import type { UpdateRegisterRow } from "../../../lib/data/sourceUpdates/register";
import type { ValidatedSourceManifestRow } from "../../../lib/methodology/sourceManifest";

const PAGE = "https://www.geostat.ge/en/modules/categories/326";
const OLD = new TextEncoder().encode("PK old workbook");
const NEW = new TextEncoder().encode("PK new workbook");
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const register = (overrides: Partial<UpdateRegisterRow> = {}): UpdateRegisterRow => ({
  dataset_id: "business", topic_en: "Business", topic_ka: "ბიზნესი", publisher: "geostat", frequency: "annual", site_granularity: "annual",
  usual_release: "March", calendar_match: [], discovery: "geostat_category", category_pages: [PAGE], recipe: ["data:prepare-business"],
  handling: "auto_prepare", notes: "", ...overrides,
});
const source = (source_id: string, official_url_or_archive_url: string, official_filename = official_url_or_archive_url.split("/").at(-1) ?? "", bytes = OLD) =>
  ({ source_id, official_filename, official_url_or_archive_url, sha256: sha(bytes), byte_size: bytes.length } as unknown as ValidatedSourceManifestRow);

type Reply = { status?: number; body: string | Uint8Array } | Error;
function fakeFetcher(replies: Record<string, Reply>) {
  const requested: string[] = [];
  const fetcher: Fetcher = async (url) => {
    requested.push(url);
    const reply = replies[url];
    if (!reply) return { status: 404, headers: new Headers(), bytes: async () => new Uint8Array() };
    if (reply instanceof Error) throw reply;
    const body = typeof reply.body === "string" ? new TextEncoder().encode(reply.body) : reply.body;
    return { status: reply.status ?? 200, headers: new Headers(), bytes: async () => body };
  };
  return { fetcher, requested };
}
const page = (...hrefs: string[]) => ({ body: hrefs.map(h => `<a href="${h}">x</a>`).join("\n") });
const run = (archives: ValidatedSourceManifestRow[], replies: Record<string, Reply>, row = register()) => {
  const fake = fakeFetcher(replies);
  return checkSources({ register: [row], archives: new Map([[row.dataset_id, archives]]), calendar: [], fetcher: fake.fetcher, today: "2026-12-09" })
    .then(report => ({ report, files: report.datasets[0].files, requested: fake.requested }));
};

describe("checkSources", () => {
  test("same media id is unchanged without downloading the file", async () => {
    const { files, requested, report } = await run([source("t", "https://geostat.ge/media/84658/0502EN0101_Turnover.xlsx")],
      { [PAGE]: page("https://geostat.ge/media/84658/0502EN0101_Turnover.xlsx") });
    expect(files[0].status).toBe("unchanged");
    expect(requested).toEqual([PAGE]);
    expect(report.datasets[0].summary).toBe("quiet");
  });

  test("new media id with different bytes is changed", async () => {
    const url = "https://www.geostat.ge/media/90000/0502EN0101_Turnover.xlsx";
    const { files, report } = await run([source("t", "https://geostat.ge/media/84658/0502EN0101_Turnover.xlsx")], { [PAGE]: page(url), [url]: { body: NEW } });
    expect(files[0]).toMatchObject({ status: "changed", current_url: url, new_sha256: sha(NEW), new_byte_size: NEW.length });
    expect(report.datasets[0].summary).toBe("new");
  });

  test("new media id with identical bytes is unchanged and says so", async () => {
    const url = "https://www.geostat.ge/media/90000/0502EN0101_Turnover.xlsx";
    const { files } = await run([source("t", "https://geostat.ge/media/84658/0502EN0101_Turnover.xlsx")], { [PAGE]: page(url), [url]: { body: OLD } });
    expect(files[0].status).toBe("unchanged");
    expect(files[0].detail).toMatch(/same bytes/);
  });

  test("an HTML page served instead of the file is unreachable", async () => {
    const url = "https://www.geostat.ge/media/90000/0502EN0101_Turnover.xlsx";
    const { files, report } = await run([source("t", "https://geostat.ge/media/84658/0502EN0101_Turnover.xlsx")],
      { [PAGE]: page(url), [url]: { body: "\n<!DOCTYPE html><html>Not found</html>" } });
    expect(files[0].status).toBe("unreachable");
    expect(report.datasets[0].summary).toBe("attention");
  });

  test("a file missing from the page is not_listed and two ids are ambiguous", async () => {
    const missing = await run([source("t", "https://geostat.ge/media/84658/Gone.xlsx")], { [PAGE]: page("https://geostat.ge/media/1/Other.xlsx") });
    expect(missing.files[0].status).toBe("not_listed");
    const twice = await run([source("t", "https://geostat.ge/media/84658/A.xlsx")], { [PAGE]: page("https://geostat.ge/media/2/A.xlsx", "https://geostat.ge/media/3/A.xlsx") });
    expect(twice.files[0]).toMatchObject({ status: "not_listed", detail: expect.stringMatching(/ambiguous: 2, 3/) });
  });

  test("a name listed several times is unchanged while the archived upload is still among them", async () => {
    const { files, requested } = await run([source("t", "https://geostat.ge/media/3/Energy_ENG.xlsx")],
      { [PAGE]: page("https://geostat.ge/media/2/Energy_ENG.xlsx", "https://geostat.ge/media/3/Energy_ENG.xlsx") });
    expect(files[0]).toMatchObject({ status: "unchanged", current_url: "https://www.geostat.ge/media/3/Energy_ENG.xlsx" });
    expect(requested).toEqual([PAGE]);
  });

  test("a newer upload of the same name on the archived file's own page is downloaded and compared", async () => {
    const newer = "https://www.geostat.ge/media/5/A.xlsx";
    const { files } = await run([source("t", "https://geostat.ge/media/3/A.xlsx")],
      { [PAGE]: page("https://geostat.ge/media/3/A.xlsx", "https://geostat.ge/media/5/A.xlsx"), [newer]: { body: NEW } });
    expect(files[0]).toMatchObject({ status: "changed", current_url: newer });
  });

  test("the same name on another year's page does not count as a newer upload", async () => {
    const page2 = "https://www.geostat.ge/en/modules/categories/327";
    const fake = fakeFetcher({ [PAGE]: page("https://geostat.ge/media/3/Energy_ENG.xlsx"), [page2]: page("https://geostat.ge/media/9/Energy_ENG.xlsx") });
    const report = await checkSources({ register: [register({ category_pages: [PAGE, page2] })], archives: new Map([["business", [source("t", "https://geostat.ge/media/3/Energy_ENG.xlsx")]]]),
      calendar: [], fetcher: fake.fetcher, today: "2026-12-09" });
    expect(report.datasets[0].files[0].status).toBe("unchanged");
  });

  test("a Geostat PDF that is not on the topic page is a one-off publication, not checked", async () => {
    const { files } = await run([source("pr", "https://geostat.ge/media/70000/0708_200526_en.pdf")], { [PAGE]: page() });
    expect(files[0]).toMatchObject({ status: "not_checked", detail: expect.stringMatching(/one-off publication/) });
  });

  test("blocked ministry hosts are never fetched", async () => {
    const { files, requested, report } = await run([source("ssa", "https://ssa.moh.gov.ge/export.php?id=1", "export.php")], {}, register({ discovery: "stable_url", category_pages: [] }));
    expect(files[0].status).toBe("needs_device");
    expect(requested).toEqual([]);
    expect(report.datasets[0].summary).toBe("waiting_on_device");
  });

  test("archived web pages and web archive copies are not checked", async () => {
    const { files, requested } = await run([
      source("page", "https://www.geostat.ge/en/modules/categories/326", "business.html"),
      source("wayback", "https://web.archive.org/web/2020/https://mof.ge/x.xlsx"),
      source("empty", ""),
    ], { [PAGE]: page() });
    expect(files.map(f => f.status)).toEqual(["not_checked", "not_checked", "not_checked"]);
    expect(requested.filter(u => u !== PAGE)).toEqual([]);
  });

  test("an XML data file is compared, not mistaken for a web page", async () => {
    const url = "https://www.treasury.ge/Content/charts/newChart.xml";
    const { files } = await run([source("x", url)], { [url]: { body: '<?xml version="1.0"?><chart/>' } }, register({ dataset_id: "tax-breaks-refunds", discovery: "stable_url", category_pages: [] }));
    expect(files[0].status).toBe("changed");
  });

  test("an HTML content type is unreachable even without a doctype", async () => {
    const url = "https://mof.ge/files/download/x.xlsx";
    const fake: Fetcher = async () => ({ status: 200, headers: new Headers({ "content-type": "text/html; charset=utf-8" }), bytes: async () => new TextEncoder().encode("<!-- page --><div>moved</div>") });
    const report = await checkSources({ register: [register({ dataset_id: "debt", discovery: "stable_url", category_pages: [] })], archives: new Map([["debt", [source("x", url)]]]), calendar: [], fetcher: fake, today: "2026-12-09" });
    expect(report.datasets[0].files[0].status).toBe("unreachable");
  });

  test("a near-empty answer for a sizeable file is unreachable, not new data", async () => {
    const url = "https://nbg.gov.ge/api/category-15.json";
    const big = new Uint8Array(3030).fill(65);
    const { files } = await run([source("j", url, "api-category-15.json", big)], { [url]: { body: "[]" } }, register({ dataset_id: "money", discovery: "stable_url", category_pages: [] }));
    expect(files[0]).toMatchObject({ status: "unreachable", detail: expect.stringMatching(/2 bytes/) });
  });

  test("a stable NBG URL with new bytes is changed", async () => {
    const url = "https://nbg.gov.ge/fm/stat/money-aggregates.xlsx";
    const { files } = await run([source("m", url)], { [url]: { body: NEW } }, register({ dataset_id: "money", discovery: "stable_url", category_pages: [] }));
    expect(files[0].status).toBe("changed");
  });

  test("a host that always times out leaves the rest of the report intact", async () => {
    const dead = "https://mof.ge/files/download/a.xlsx";
    const fine = "https://nbg.gov.ge/fm/b.xlsx";
    const fake = fakeFetcher({ [dead]: new Error("timeout"), [fine]: { body: OLD } });
    const rows = [register({ dataset_id: "debt", discovery: "stable_url", category_pages: [] }), register({ dataset_id: "money", discovery: "stable_url", category_pages: [] })];
    const report = await checkSources({ register: rows, archives: new Map([["debt", [source("a", dead)]], ["money", [source("b", fine)]]]), calendar: [], fetcher: fake.fetcher, today: "2026-12-09" });
    expect(report.datasets.map(d => [d.dataset_id, d.files[0].status])).toEqual([["debt", "unreachable"], ["money", "unchanged"]]);
  });

  test("after two failures in a row a host's remaining files are skipped", async () => {
    const urls = [1, 2, 3, 4].map(n => `https://mof.ge/files/download/${n}.xlsx`);
    const fake = fakeFetcher(Object.fromEntries(urls.map(u => [u, new Error("timeout")])));
    const report = await checkSources({ register: [register({ dataset_id: "debt", discovery: "stable_url", category_pages: [] })], archives: new Map([["debt", urls.map((u, i) => source(`s${i}`, u))]]),
      calendar: [], fetcher: fake.fetcher, today: "2026-12-09" });
    expect(fake.requested).toEqual(urls.slice(0, 2));
    expect(report.datasets[0].files.map(f => f.status)).toEqual(["unreachable", "unreachable", "unreachable", "unreachable"]);
    expect(report.datasets[0].files[3].detail).toMatch(/not answering/);
  });

  test("attaches calendar releases near today", async () => {
    const fake = fakeFetcher({ [PAGE]: page() });
    const report = await checkSources({ register: [register({ calendar_match: ["Activities of Enterprises"] })], archives: new Map([["business", []]]),
      calendar: [{ date: "2026-12-03", title: "Activities of Enterprises (III Quarter, 2026)" }, { date: "2026-03-06", title: "Activities of Enterprises (IV Quarter, 2025)" }], fetcher: fake.fetcher, today: "2026-12-09" });
    expect(report.datasets[0].releases).toEqual([{ date: "2026-12-03", title: "Activities of Enterprises (III Quarter, 2026)" }]);
  });

  test("a superseded edition kept as history is not checked", async () => {
    const url = "https://www.geostat.ge/media/80006/Georgian-Exports-of-services-by-countries.xlsx";
    const old = { ...source("old", url), repository_source_path: "docs/Raw Data/Trade/superseded/geostat-services-2025-10-31-edition/Georgian-Exports-of-services-by-countries.xlsx" } as ValidatedSourceManifestRow;
    const { files, requested } = await run([old], { [PAGE]: page("https://www.geostat.ge/media/83735/Georgian-Exports-of-services-by-countries.xlsx") });
    expect(files[0]).toMatchObject({ status: "not_checked", detail: "superseded edition kept as history" });
    expect(requested).toEqual([]);
  });

  test("a manual dataset is not fetched: it is watched by hand", async () => {
    const { files, requested, report } = await run([source("m", "https://www.mof.ge/images/File/budget.xlsx")], {}, register({ dataset_id: "expenditure", discovery: "manual", category_pages: [] }));
    expect(files[0]).toMatchObject({ status: "not_checked", detail: "manual dataset: watched by hand" });
    expect(requested).toEqual([]);
    expect(report.datasets[0].summary).toBe("quiet");
  });

  test("a file taken out of a zip is checked through the zip, not compared with it", async () => {
    const zip = "https://www.geostat.ge/media/81803/Permissions_ENG.zip";
    const { files, requested } = await run([source("x", zip, "0503EN020102a_Permissions_ENG.xls")], { [PAGE]: page(zip) });
    expect(files[0]).toMatchObject({ status: "not_checked", detail: "inside Permissions_ENG.zip; checked through the zip itself" });
    expect(requested).toEqual([]);
  });

  test("reports the newest archive date of each dataset", async () => {
    const older = { ...source("a", "https://geostat.ge/media/84658/0502EN0101_Turnover.xlsx"), retrieved_at: "2026-10-01" } as ValidatedSourceManifestRow;
    const newer = { ...source("b", "https://geostat.ge/media/84658/0502EN0101_Turnover.xlsx"), retrieved_at: "2026-12-09" } as ValidatedSourceManifestRow;
    const { report } = await run([older, newer], { [PAGE]: page("https://geostat.ge/media/84658/0502EN0101_Turnover.xlsx") });
    expect(report.datasets[0].latest_retrieved_at).toBe("2026-12-09");
  });
});

describe("politeFetcher", () => {
  test("spaces requests to one host and does not delay another host", async () => {
    const starts: Record<string, number[]> = {};
    const base = (async (input: string | URL | Request) => {
      const url = String(input);
      (starts[new URL(url).host] ??= []).push(performance.now());
      return new Response("ok");
    }) as typeof fetch;
    const fetcher = politeFetcher(base, { minGapMs: 50, timeoutMs: 1000 });
    await Promise.all([fetcher("https://a.example/1"), fetcher("https://a.example/2"), fetcher("https://b.example/1")]);
    expect(starts["a.example"][1] - starts["a.example"][0]).toBeGreaterThanOrEqual(49);
    expect(starts["b.example"][0]).toBeLessThan(starts["a.example"][1]);
  });

  test("retries once after a network error", async () => {
    let calls = 0;
    const base = (async () => {
      calls += 1;
      if (calls === 1) throw new Error("reset");
      return new Response("ok");
    }) as typeof fetch;
    const reply = await politeFetcher(base, { minGapMs: 0, timeoutMs: 1000 })("https://a.example/x");
    expect(reply.status).toBe(200);
    expect(calls).toBe(2);
  });
});
