import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { expect, test } from "vitest";
import { loadReviewedSourceManifest } from "../../lib/methodology/sourceManifest";
import { expectedOriginalSourcePaths } from "../../lib/methodology/sourceInventory";
import { loadWorkbookSources } from "../../lib/methodology/workbookSources";
import { loadEnglishCatalogue } from "../../lib/i18n/catalogue.server";
import { projectPublicSources } from "../../lib/methodology/publicSources";
import { buildTradePartnersWorkbookModel } from "../../lib/explorer/tradePartnersWorkbook";
import { parseTradePartnersHash } from "../../lib/explorer/tradePartnersState";
import { compositionFixture, compositionPresentation } from "../explorer/tradeCompositionFixtures";

// The archived bytes follow Geostat's editions: each original must be the file its source-archives row describes.
const originals = [
  { sourceId: "geostat_trade_export-sitc-2000-2026", filename: "Export-SITC_2000-2026.xlsx" },
  { sourceId: "geostat_trade_import-sitc-2000-2026", filename: "Import-SITC_2000-2026.xlsx" },
  { sourceId: "geostat_trade_export-bec-2000-2026", filename: "Export-BEC_2000-2026.xlsx" },
  { sourceId: "geostat_trade_import-bec-2000-2026", filename: "Import-BEC-2000-2026.xlsx" },
];

test("registers four unchanged native originals and binds both flows to their workbook sources", async () => {
  const root = path.resolve(process.cwd(), "../..");
  const manifestBytes = await readFile(path.join(root, "data/methodology/source-archives/trade.csv"));
  expect(manifestBytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  const manifest = await loadReviewedSourceManifest(root, "trade");
  // 24 current originals and the four superseded 31 October 2025 services workbooks (kept as history).
  expect(manifest).toHaveLength(28);
  const inventory = await expectedOriginalSourcePaths(root, "trade");
  expect(inventory.map(row => row.path).sort()).toEqual(manifest.map(row => row.repository_source_path).sort());
  const documents = parse(await readFile(path.join(root, "data/sources/source-documents.csv")), { bom: true, columns: true, skip_empty_lines: true }) as Record<string, string>[];
  const catalogue = await loadEnglishCatalogue(root);
  const years = (JSON.parse(await readFile(path.join(root, "data/reports/trade-composition-validation.json"), "utf8")) as { years: number[] }).years;
  for (const expected of originals) {
    const row = manifest.find(source => source.source_id === expected.sourceId)!;
    expect(row).toMatchObject({ official_filename: expected.filename, year: `${years[0]}-${years.at(-1)}`, downloadHref: `/downloads/methodology/trade/files/${expected.filename.toLowerCase()}` });
    const bytes = await readFile(path.join(root, row.repository_source_path));
    expect(bytes.byteLength).toBe(row.byte_size);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(row.sha256);
    expect(documents.find(document => document.source_id === `source.${expected.sourceId.replaceAll("-", "_")}`)).toMatchObject({ source_url_or_file: row.repository_source_path });
    expect(catalogue.documents[expected.sourceId].attribution?.text).toBe("Geostat");
  }
  for (const locale of ["ka", "en"] as const) {
    const sources = await loadWorkbookSources("trade", undefined, locale);
    const publicSources = projectPublicSources(manifest, locale, catalogue.documents);
    for (const expected of originals) {
      const source = publicSources.find(row => row.source_id === expected.sourceId)!;
      expect(source.title).toBeTruthy(); expect(source.publisher).toBeTruthy();
      if (locale === "en") expect(source.title).not.toMatch(/\p{Script=Georgian}/u);
    }
    for (const classification of ["sitc", "bec"] as const) {
      const data = compositionFixture(classification), presentation = await compositionPresentation(locale, data);
      for (const measure of ["trade.exports", "trade.imports"] as const) {
        const state = parseTradePartnersHash(`#sel=goods.total,${data.entities[0].id}&measure=${measure}`, data);
        const model = buildTradePartnersWorkbookModel({ data, state, sources, siteOrigin: "https://fiscal.ge" }, presentation);
        expect(model.sources.map(source => path.basename(source.downloadHref)).sort()).toEqual(["ftrade_1995-2026.xlsx", `${measure === "trade.exports" ? "export" : "import"}-${classification}${classification === "bec" && measure === "trade.imports" ? "-" : "_"}2000-2026.xlsx`].sort());
      }
    }
  }
});
