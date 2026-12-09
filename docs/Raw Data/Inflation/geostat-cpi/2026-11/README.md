# Geostat CPI — vintage 2026-11

Untouched Geostat consumer price index workbooks, retrieved on 2026-12-09, covering data through November 2026 (release: 2026-12-03). English files are canonical; Georgian files prove identical values. The national sheet and, in the `yoy`, `mom` and `avg12` files, the six city sheets are read by the existing preparation tools. `source-manifest.csv` records all twelve URLs, retrieval dates, sizes and SHA-256 hashes. `npm run data:check-inflation` re-verifies them.

This vintage replaces 2026-09 (the October 2026 release was never archived; November's workbooks repeat the full history). Earlier vintage originals remain byte for byte in Git history; public download paths stay stable. Basket weights, inflation targets and individual-product originals are separate packages.
