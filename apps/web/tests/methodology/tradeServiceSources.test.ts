import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { expect, test } from "vitest";
import { TRADE_SERVICES_COUNTRY_SOURCES, TRADE_SERVICES_DOCUMENT_IDS, TRADE_SERVICES_SOURCES } from "../../lib/data/tradeServices/types";
import { loadReviewedSourceManifest } from "../../lib/methodology/sourceManifest";
import { expectedOriginalSourcePaths } from "../../lib/methodology/sourceInventory";
import { loadWorkbookSources } from "../../lib/methodology/workbookSources";

const originals = [
  { sourceId: TRADE_SERVICES_COUNTRY_SOURCES.export, filename: "Georgian-Exports-of-services-by-countries.xlsx", bytes: 25782, hash: "5831e96bb9227d1238db148e21ab1e2de4bc2ad11c382b809bb6bbd525d600b2", year: "2020-2025" },
  { sourceId: TRADE_SERVICES_COUNTRY_SOURCES.import, filename: "Georgian-Imports-of-services-by-countries.xlsx", bytes: 31592, hash: "d4917751613846df97e68279add0eba3fec0fd4963a88868206f6f436f18cdc2", year: "2020-2025" },
  { sourceId: TRADE_SERVICES_SOURCES.export, filename: "Georgian-Exports-of-services-by-types.xlsx", bytes: 13594, hash: "3cef3c102a647be39103033fc7bc88d4c18151be7e3ae3dfc5552350e224684b", year: "2020-2025" },
  { sourceId: TRADE_SERVICES_SOURCES.import, filename: "Georgian-Imports-of-services-by-types.xlsx", bytes: 12718, hash: "5c1d934c8dcbeb77fb73a65ae02602a24704faebc216571bdec9d07f94739067", year: "2020-2025" },
  { sourceId: "geostat_services_metadata_2025", filename: "1004_180325_EN.PDF", bytes: 96228, hash: "cefc7fa285640ef5a7200619c7d54a50d5b21f467c7a27e3113ff6af419dbb27", year: "2020-2024" },
];
// Geostat's 31 October 2025 edition, replaced by the 30 October 2026 one (which names fewer countries): kept as history
// under its own source ids and a superseded download folder, never bound to a page (owner decision 2026-12-10).
const superseded = [
  { filename: "Georgian-Exports-of-services-by-countries.xlsx", bytes: 25417, hash: "f34b544286ef73baf0a045b5273aa916eae5515e680c9361cfbae6294c1e1e9f" },
  { filename: "Georgian-Imports-of-services-by-countries.xlsx", bytes: 30672, hash: "06a2ce5527af858c2e9670354ef26fd549a255a9d02b37a3656aeb8cf621af50" },
  { filename: "Georgian-Exports-of-services-by-types.xlsx", bytes: 13817, hash: "091845ddd121d21e43332cfcdf69008ec3d9444fae279fbe3c6002ba0d75fda3" },
  { filename: "Georgian-Imports-of-services-by-types.xlsx", bytes: 13030, hash: "100b9a901dffd1db6604aac7c0b46094e8e46ac425c2090d2d9e18e1141a01d6" },
];
test("registers exactly the five accepted Services originals and the four superseded ones with unchanged bytes and native source bindings", async () => {
  const root = path.resolve(process.cwd(), "../..");
  const manifestBytes = await readFile(path.join(root, "data/methodology/source-archives/trade.csv"));
  expect(manifestBytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  const manifest = await loadReviewedSourceManifest(root, "trade");
  const services = manifest.filter(row => row.source_id.startsWith("geostat_services_") && !row.source_id.endsWith("-2025-10-31-edition"));
  expect(services).toHaveLength(5);
  const old = manifest.filter(row => row.source_id.endsWith("-2025-10-31-edition"));
  expect(old.map(row => row.official_filename).sort()).toEqual(superseded.map(file => file.filename).sort());
  for (const file of superseded) {
    const row = old.find(source => source.official_filename === file.filename)!;
    expect(row).toMatchObject({ byte_size: file.bytes, sha256: file.hash, year: "2020-2024", public_download_path: `downloads/methodology/trade/files/superseded-2025-10-31/${file.filename.toLowerCase()}`, repository_source_path: `docs/Raw Data/Trade/superseded/geostat-services-2025-10-31-edition/${file.filename}` });
    expect(createHash("sha256").update(await readFile(path.join(root, row.repository_source_path))).digest("hex")).toBe(file.hash);
    expect(Object.values(TRADE_SERVICES_DOCUMENT_IDS)).not.toContain(row.source_id);
  }
  const inventory = await expectedOriginalSourcePaths(root, "trade");
  expect(inventory.map(row => row.path).sort()).toEqual(manifest.map(row => row.repository_source_path).sort());
  const documents = parse(await readFile(path.join(root, "data/sources/source-documents.csv")), { bom: true, columns: true, skip_empty_lines: true }) as Record<string, string>[];
  for (const expected of originals) {
    const row = services.find(source => source.source_id === expected.sourceId)!;
    expect(row).toMatchObject({ official_filename: expected.filename, byte_size: expected.bytes, sha256: expected.hash, year: expected.year, public_download_path: `downloads/methodology/trade/files/${expected.filename.toLowerCase()}` });
    const bytes = await readFile(path.join(root, row.repository_source_path));
    expect(bytes.byteLength).toBe(expected.bytes);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(expected.hash);
    if (expected.sourceId in TRADE_SERVICES_DOCUMENT_IDS) {
      expect(documents.find(document => document.source_id === TRADE_SERVICES_DOCUMENT_IDS[expected.sourceId])).toMatchObject({ source_url_or_file: row.repository_source_path, last_reviewed_at: "2026-12-10" });
    }
  }
  expect(services.filter(row => /countries/i.test(row.official_filename))).toHaveLength(2);
  for (const locale of ["ka", "en"] as const) {
    const sources = (await loadWorkbookSources("trade", undefined, locale)).filter(source => services.some(row => row.downloadHref === source.downloadHref));
    expect(sources).toHaveLength(5);
    expect(sources.every(source => source.title && source.downloadHref.startsWith("/downloads/methodology/trade/files/"))).toBe(true);
    if (locale === "en") expect(sources.every(source => !/\p{Script=Georgian}/u.test(source.title))).toBe(true);
  }
});
