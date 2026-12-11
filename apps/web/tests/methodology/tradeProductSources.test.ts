import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { loadReviewedSourceManifest } from "../../lib/methodology/sourceManifest";
import { loadWorkbookSources } from "../../lib/methodology/workbookSources";

// The archived bytes follow Geostat's editions: each original must be the file its source-archives row describes.
const originals = [
  "Export-Product-by-4-digit-1995-1999.xlsx", "Export-Product-by-4-digit-2000-2014.xlsx", "Export-Product-by-4-digit-2015-2026.xlsx",
  "Import-products--1995-1999_eng.xlsx", "Import-Product-by-4-digit-2000-2014.xlsx", "Import-Product-by-4-digit-2015-2026.xlsx",
];
const fileHash = async (root: string, file: string) => createHash("sha256").update(await readFile(path.join(root, file))).digest("hex");
test("retains the six exact HS4 originals alongside the existing seven Trade sources", async () => {
  const root = path.resolve(process.cwd(), "../.."), manifest = await loadReviewedSourceManifest(root, "trade");
  // 24 current originals and the four superseded 31 October 2025 services workbooks (kept as history, owner decision 2026-12-10).
  expect(manifest).toHaveLength(28);
  const bytes = await readFile(path.join(root, "data/methodology/source-archives/trade.csv"));
  expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  for (const filename of originals) {
    const row = manifest.find(source => source.official_filename === filename)!;
    expect(row.sha256).toBe(await fileHash(root, row.repository_source_path));
    expect(row.public_download_path).toBe(`downloads/methodology/trade/files/${filename.toLowerCase()}`);
  }
  const national = manifest.find(row => row.official_filename === "FTrade_1995-2026.xlsx")!;
  expect(national.sha256).toBe(await fileHash(root, national.repository_source_path));
  expect(manifest.some(row => /classificatory|6-digit/.test(row.repository_source_path))).toBe(false);
  for (const locale of ["en", "ka"] as const) {
    const sources = await loadWorkbookSources("trade", undefined, locale);
    expect(sources).toHaveLength(28);
    expect(sources.every(source => source.downloadHref.startsWith("/downloads/methodology/trade/files/"))).toBe(true);
    if (locale === "en") expect(sources.every(source => !/\p{Script=Georgian}/u.test(source.title))).toBe(true);
  }
});
