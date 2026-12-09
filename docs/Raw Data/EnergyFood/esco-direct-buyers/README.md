# ESCO direct buyers of electricity, 2019–2025

Collected on **9 December 2026** from <https://esco.ge/energy-balance/by-year-1>. ESCO (ელექტროენერგეტიკული სისტემის კომერციული ოპერატორი, the state company that runs Georgia's wholesale electricity market) publishes a yearly **Electricity balance of Georgia** as a PDF, in Georgian (`energobalans_YYYY_geo.pdf`) and English (`energobalans_YYYY_eng.pdf`). The files in `official/` are saved byte for byte under ESCO's own names. Nothing here is edited by hand except `company-map.csv`.

The package feeds the Largest electricity users page (`/explorer/energy-food/electricity-users`). `extract.py` reads the originals once, offline; CI does not run it. `npm run data:check-electricity-buyers` checks every file against `source-manifest.json` and the CSV against the SHA-256 that `validation-report.json` records, so a value edited by hand fails.

## Files

| File | What it is |
| --- | --- |
| `official/` | The 2019–2025 balances in Georgian (served) and English (names only), and a capture of the index page. |
| `source-manifest.json` | One entry per file: `source_id`, `document`, `url`, `local_file`, `bytes`, `sha256`, `retrieved_on`, `used_for` (`served`, `labels` or `capture`). |
| `company-map.csv` | The reviewed name list: every ESCO buyer name 2019–2025 (quotation marks dropped, spaces collapsed), its stable id, `kind` (`company`, or `station` for a power plant's own use), its English name and, where two different names share one id, the `evidence` for it. |
| `extract.py` | Reads the section with poppler's `pdftotext -bbox` (words and their positions), maps the names, checks the sums and writes the two outputs below. Standard library only. |
| `test_extract.py` | Regression tests: the totals, row counts, spot values, the name-map rules and the committed outputs. `python3 -I test_extract.py` |
| `esco-direct-buyers-annual.csv` | UTF-8 with BOM: `year,entity_id,value,value_status,unit,source_id,document,page,line`. `value` is GWh (ESCO's million kWh). `electricity_buyer.total` is ESCO's own total row. `line` is the name as printed. |
| `validation-report.json` | `passed`, `failures`, `rows`, `years` and `csv_sha256`, the SHA-256 of the CSV written beside it. |

## What is read

Each Georgian balance has a section **"პირდაპირი მომხმარებლები"** (Direct customers): its own line is the total of all direct buyers, and every following line that starts with "-" is one buyer, twelve months then the year, in million kWh. The section ends at "გაჩერებული ელ.სადგურების ს/მ". Buyers per year: 2019 17 · 2020 17 · 2021 47 · 2022 56 · 2023 62 · 2024 67 · 2025 69.

- **The yearly column** is right-aligned and set in another font, a point or two off its row; a row gathers every word within 4 points of its top, and the yearly figure is the one that ends at the page's right-hand column. For two buyers ESCO left that column blank: Geo Servers in 2019 (0.012 + 2.884) and Lomisi in 2023 (0.728 + 0.761). Their year is the sum of the printed months, rounded to one decimal, with `value_status` `summed_months`. Lomisi's 2023 figure was first read wrongly as 0.761 by a plain-text reading; the position check is why.
- **Sums**: in every year the buyers add up to ESCO's printed total within its rounding (at most 0.05 GWh per row); 2025 adds up to 3,429.4 against 3,429.8 printed.
- **Names** differ in quotation marks and spacing between years and are compared without them. Two different names share an id only with evidence in `company-map.csv`: HeidelbergCement Georgia (to 2023) and Georgian Cement (from 2024), the same cement company renamed after its 2023 buy-out; and "ეს ეიჩ ლდტ" / "ეს ეიჩ ლტდ", a spelling slip.
- **Not joined**: Georgian Manganese and the Zestafoni Ferroalloy Plant are two buyers. Until 2020 ESCO listed the plant's consumption under Georgian Manganese (1,099.9 GWh in 2019); from 2021 it lists the plant separately (947.9 GWh in 2021) and Georgian Manganese falls to 315.7. Protech Corporation (2022–2024) and Texprint Corporation (2025) are also kept apart.
- **Stations**: five rows are power plants' own use (Gardabani TPP 2, Mestiachala 1, Mtkvari, Skhalta and Chiora hydropower plants). They count in ESCO's total but are never named on the page.
- **English names** come from ESCO's English files where they are clear, corrected where ESCO's transliteration is not ("Eiateq Sholoushenzi" is AI Tech Solutions, "RMG Cooper" is RMG Copper).
- Before 2019 ESCO lists only 4 to 9 buyers; those years are not read. The 2026 balance is updated during the year and is not read until it is complete.
