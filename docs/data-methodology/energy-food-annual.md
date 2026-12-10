# Annual energy balance and food self-sufficiency data collection and validation

## Purpose and status

This methodology governs the research package at `docs/Raw Data/EnergyFood/geostat-energy-food-annual/`, collected on 2026-10-11 from Geostat's "Energy Balance of Georgia" pages (2013–2024) and "Food Security" page, extended on 2026-10-20 with six workbooks from Geostat's "Agriculture" page for the Farming page, and on 2026-12-10 with the 2025 energy balance (2013–2025 now). The research captures are immutable. The 1,434 primary values (726 energy and food, 708 farming) are served on the Energy and food pages under the approved designs `docs/superpowers/specs/2026-10-11-energy-food-design.md` and `docs/superpowers/specs/2026-10-20-farming-design.md`; see [Serving on the Energy and food pages](#serving-on-the-energy-and-food-pages). The data of these pages is served through `query_indicators` and `/downloads/data/topics/<id>.csv`.

Annual data only. Monthly electricity and fuel figures, energy prices, quarterly livestock tables, sown area and yields, farm rows Geostat publishes only from 2016, food consumption per person and regional breakdowns are excluded.

## Sources and coverage

Geostat is the sole publisher. Fifty-eight originals are preserved under `official/`: 26 energy balance workbooks (for each year 2013–2025, "1. Aggregated Energy Balance" and "2. Electricity and heat"), the energy efficiency workbook (2013–2024), the food balance sheets (2014–2025), six agriculture workbooks (general agro sector statistics, production of annual crops, production of permanent crops, livestock numbers, livestock products, agricultural production prices), the Georgian-language editions of the 2024 aggregated balance, of the food balance sheets and of the six agriculture workbooks (label references, no value is read from them), and 16 captures of Geostat source pages. Exact URLs, retrieval dates, byte sizes and SHA-256 fingerprints live in `source-manifest.csv` and `source-manifest.json`; the same originals are published through `data/methodology/source-archives/energy-food.csv`.

| Page group | Contents | Served values |
| --- | --- | --- |
| Energy supply | `KTOE` sheet: domestic supply (Total and eight fuels), production, imports (Total and five fuels), exports | 221 |
| Energy use | `KTOE` sheet: final consumption (Total and seven users), final consumption by fuel | 182 |
| Electricity | `Electricity (GWh)` column: production (Total, thermal, hydro, wind), imports, exports, final consumption (Total and six users), losses | 179 |
| Food self-sufficiency | `Self-sufficiency ratio, %` row of 12 foods, 2014–2025 | 144 |
| Farming | Farm output (4 rows, 2010–2025), harvests (13 crops), livestock (5), meat, milk and eggs (7), 2006–2025, and farm-gate prices (12, 2014–2025) | 708 |

The energy efficiency workbook is used only to cross-check total supply and final consumption. It is not served.

The package holds, besides `official/`: `source-manifest.csv` and `.json`, `prepare.py` (finds every row and column by its printed label, never by a fixed position, and writes `energy-food-annual.csv` and `coverage.csv`), `verify_independent.mjs`, `test_validation.py`, `validation-report.json`, `independent-validation.json` and a README with the cell map. Energy values come from the `KTOE` sheet of "1. Aggregated Energy Balance". Electricity values come from the `Electricity (GWh)` column of the `GWh&TJ` sheet of "2. Electricity and heat" (spelled `GWH&TJ` from 2014). Food ratios come from the row `Self-sufficiency ratio, %` on each of the 12 food sheets. Farming values come from sheet `AG. output` of the general workbook, `Production` of the annual crops workbook, `Permanent Crops production`, `Number of livestock`, `Livestock products` and `Prices`; each farming source keeps its own retrieval date (2026-10-20).

## Energy balance, units and definitions

An energy balance is Geostat's yearly account of where a country's energy comes from and where it goes. Energy figures are in thousand tonnes of oil equivalent (the balance's `KTOE` sheet); one tonne of oil equivalent is the energy in one tonne of crude oil, so different fuels can be added together. The terajoule sheet is not used. Electricity is in GWh, as Geostat's electricity workbook publishes it.

## Domestic supply, final consumption and non-energy use

Domestic supply is production plus imports, minus exports, minus international marine and aviation bunkers, plus or minus stock changes, as Geostat publishes it. Electricity's domestic supply is imports minus exports, so it can be negative (−6.9 in 2016 and −58.3 in 2023, thousand tonnes of oil equivalent). Final consumption is industry, transport, commercial and public services, households, agriculture/forestry/fishing, not elsewhere specified (other) and non-energy use. Non-energy use is fuel used as a raw material, for example natural gas for fertiliser.

## Electricity rows

Geostat's balance has no wind column before 2016, so `electricity.production.wind` has no row for 2013–2015: a gap, never zero. The electricity loss row is labelled "Losses" except in 2016–2018, when Geostat's English workbooks print "Distribution Losses"; the check supply − energy sector − losses = final consumption passes in those years, so the row is treated as the same flow and the printed label stays in the package's `source_label`. Geostat counts solar plants in this row from the 2025 balance and labels it "Wind and Solar Electricity Plants"; earlier years are wind only. The series keeps the id `electricity.production.wind` and is shown as "Wind and solar plants"; the checks accept "Wind Electricity Plants" up to 2024 and the wider label only from 2025, never either label in the other's years. "Not elsewhere specified (Other)" final consumption is large (1,605.3 GWh in 2013, 2,552.7 in 2024; the 2025 figure is in the data); Geostat does not break it down and the pages offer no explanation of it.

## Food self-sufficiency ratio

The ratio is Geostat's published number for each of 12 foods and each year 2014–2025 (wheat, maize, potatoes, vegetables, grapes, meat, beef, pork, sheep and goat meat, poultry meat, milk and milk products, eggs). It is not recalculated. In plain terms it relates production to the quantity available, production divided by production plus imports minus exports, times 100; Geostat's published ratios mostly match that formula and a few differ (sheep and goat meat in 2017: 299 published, 291 by the formula); no reason for the difference is given. Geostat's footnotes: wheat and maize balances include products made from them converted into wheat and maize; the grape balance counts wine converted into grapes. Sheep and goat meat reaches 345% in 2018 and is kept as published. Food values show as whole percents.

## Farming

Farm output is the value of everything farms produce in a year, at current prices in million lari, not adjusted for inflation; Geostat splits it into crops, livestock and agricultural services. Harvests are thousand tonnes of crops gathered. Livestock is the number of animals at the end of the year, in thousand head. Meat is slaughter weight in thousand tonnes, milk million litres, eggs million pieces. Farm-gate prices are the average prices farmers receive when they sell, in lari per kilogram (milk per litre, eggs per piece).

Geostat enlarged its farm survey in 2016 and revised 2006–2015 so the years can be compared; detailed rows that exist only from 2016 (winter and spring wheat, white and red grapes, chicken) are not served, so every served farming row runs without gaps. Geostat prints 2025 farm output as `2025*`, a preliminary figure: those four values are stored with `value_status = preliminary`, and every other farming value is `published`. In the farming workbooks a dash "-" means the figure is not available, unlike the energy balance; no served farming cell may contain one and validation fails if it does. Quantities and output show one decimal and prices two, following each cell's number format. The pages describe the figures and state no causes.

## Dashes, gaps and unpublished cells

Geostat writes "-" where a flow did not occur. A served dash is stored as `0` with `value_status = no_flow` and listed in the validation report; charts and tables show it as a plain 0.0 and only the Excel Data sheet marks it "No flow"; there are three: crude oil imports in 2013 and 2021 and crude oil supply in 2013. Cells marked "…" (not published) occur only in an industry sub-row (non-ferrous metals) of several 2013–2020 workbooks that is never served; no served series may contain one and validation fails if it does. Nothing is estimated, interpolated or derived.

## Indicators

The 98 indicator IDs (17 energy supply, 14 energy use, 14 electricity, 12 food, 41 farming) are stable lowercase ASCII identifiers; Georgian and English labels are display data.

| Indicator IDs | Meaning | Source | Coverage |
| --- | --- | --- | --- |
| `energy.supply.{total, coal, crude_oil, oil_products, natural_gas, hydro, wind_solar_geothermal, biofuel_waste, electricity}` | Domestic supply by fuel, ktoe | `KTOE`, row Domestic supply | 2013–2025 |
| `energy.production.total`, `energy.exports.total`, `energy.imports.{total, coal, crude_oil, oil_products, natural_gas, electricity}` | Production, exports and imports, ktoe | `KTOE`, rows Production, Exports, Imports | 2013–2025 |
| `energy.final.{total, industry, transport, commercial_public, households, agriculture, other_unspecified, non_energy}`, `energy.final_fuel.{coal, oil_products, natural_gas, wind_solar_geothermal, biofuel_waste, electricity}` | Final consumption by user and by fuel, ktoe | `KTOE`, row Final consumption and its user rows | 2013–2025 |
| `electricity.production.{total, thermal, hydro}`, `electricity.imports`, `electricity.exports`, `electricity.losses`, `electricity.final.{total, industry, transport, commercial_public, households, agriculture, other_unspecified}` | Electricity, GWh | `GWh&TJ`, column `Electricity (GWh)` | 2013–2025 |
| `electricity.production.wind` | Wind and solar plants, GWh (wind only before 2025) | same column | 2016–2025 |
| `food.self_sufficiency.{wheat, maize, potato, vegetables, grapes, meat, beef, pork, sheep_goat_meat, poultry_meat, milk, eggs}` | Self-sufficiency ratio, % | the 12 food sheets of the food balance sheets | 2014–2025 |
| `farming.output.{total, crops, livestock, services}` | Farm output, million ₾ at current prices | `AG. output` | 2010–2025 |
| `farming.harvest.{wheat, barley, maize, beans, potatoes, vegetables, melons}` | Annual crop harvests, thousand tonnes | `Production` | 2006–2025 |
| `farming.harvest.{grapes, apples, peaches, tangerines, hazelnuts, walnuts}` | Permanent crop harvests, thousand tonnes | `Permanent Crops production` | 2006–2025 |
| `farming.livestock.{cattle, dairy_cows, pigs, sheep_goats, poultry}` | Animals at the end of the year, thousand head | `Number of livestock` | 2006–2025 |
| `farming.products.{meat, beef, pork, sheep_goat_meat, poultry_meat}`, `farming.products.milk`, `farming.products.eggs` | Meat in thousand tonnes, milk in million litres, eggs in million pieces | `Livestock products` | 2006–2025 |
| `farming.price.{wheat, maize, potatoes, tomatoes, apples, grapes, hazelnuts, beef, pork, poultry_meat}`, `farming.price.milk`, `farming.price.eggs` | Farm-gate prices, ₾ per kg (milk per litre, eggs per piece) | `Prices` | 2014–2025 |

All rows use `basis=actual`. Each keeps its source ID, sheet, cell, printed row and column label and number format.

## Validation and evidence

`python3 -B prepare.py --check` in the package rebuilds every output in memory, compares the bytes with the saved files, and rejects a duplicate, missing or extra observation, a year outside coverage, a published value that is not the stored value as displayed, a cell that is neither a number nor a dash (in particular a "…" cell), and a changed row or column label. It also requires, for every year:

1. production + imports − exports − bunkers + stock changes to equal domestic supply within 0.2, for each fuel column;
2. the Total column to equal the sum of the fuel columns within 0.5 for supply, imports and final consumption;
3. final consumption to equal the sum of its users (and non-energy use) within 0.5, and electricity production to equal thermal + hydro + wind within 0.5 GWh;
4. electricity supply − energy sector − losses to equal final consumption within 0.5 GWh;
5. every food ratio to lie within 10 percentage points of production ÷ (production + imports − exports) × 100 on the same sheet;
6. no negative value except electricity supply in 2016 and 2023;
7. farm output to equal crops + livestock + services within 0.5;
8. meat to equal beef + pork + sheep and goat + poultry + other meat within 0.2, and milk to equal its two printed parts within 0.2;
9. dairy cows never to exceed cattle;
10. where the food balance sheets give production of wheat, maize, potatoes, grapes, meat, milk or eggs for the same year, the farming table to match it within 0.6 (the balance sheets print whole thousand tonnes); the one known exception, grapes in 2014 (165 against 172.6), is listed in the validation report;
11. a year to be preliminary only where its own file says so: a star on a year heading in the farming or food tables, or a note "preliminary" or "provisional" in a balance workbook. The rows of one workbook and year agree, a dash stays `no_flow` and never becomes a status;
12. each balance workbook to name, in its title, the year of its row in `balance-years.csv`.

`node verify_independent.mjs` re-reads every workbook with SheetJS and separately written label tables, matches all 1,434 values, and requires total supply and final consumption to equal the energy efficiency workbook in every year that workbook prints (2013–2024). The balance year after its last is listed in `independent-validation.json` as `efficiency_years_pending` and compared once Geostat publishes the next efficiency edition; a second pending year fails the check, so a new balance year waits for the efficiency edition of the year before; likewise food years later than the farm table's last are listed as `food_production_pending_years` in `validation-report.json`. The first year of every series is pinned in the checks; the last years are what the files print. Spot values: 2025 energy supply 6,103.1, 2025 electricity production 13,837.6 GWh, 2025 wheat 19%, 2025 farm output 8,384.9 million ₾.

## How this updates

Geostat publishes the energy balance once a year (autumn to early December), the crop tables on about 15 April and the livestock tables on about 16 February (`data/methodology/update-schedule.csv`). When the update check reports a new file:

1. A new energy balance is a new page "Energy Balance of Georgia <year>" under category 328: archive its two English workbooks and the page, and add one row to `balance-years.csv`, three rows to `data/methodology/source-archives/energy-food.csv` and the page ids to the `energy-food` entry in `update-schedule.csv`.
2. A new year of the food balance sheets or of a farming workbook replaces the archived file under its existing name, with its source-archives row (size, hash, date) updated.
3. Run the refresh sequence under [Serving on the Energy and food pages](#serving-on-the-energy-and-food-pages). No code is edited: years, counts, URLs and retrieval dates come from the files, `balance-years.csv` and the source-archives rows; a year is preliminary where its file marks it, review dates are kept on rows whose figures did not change, and a row the new files no longer carry stops the run.
4. The efficiency workbook (`Energy-efficiency_ENG.XLS`) is checked against the update schedule too; while it ends one year before the newest balance year, that year is cross-checked as pending. It may not fall two years behind: refresh it before serving the next balance year.

## Serving on the Energy and food pages

`npm run data:prepare-energy-food` re-reads the package, requires both its report and the independent verification to have passed, and writes `data/imports/energy-food-annual.csv` (UTF-8 with BOM) and `data/reports/energy-food-validation.json`. `npm run data:check-energy-food` (part of `data:validate`) rebuilds both in memory and fails on any difference. The Prisma mirror table `EnergyFoodFact` is filled only by the transactional, parity-checked `npm run data:import`; CSV and database modes serve identical rows.

Refreshing the data is a deliberate sequence. In the package, run `python3 -B prepare.py --check && python3 -B -m unittest test_validation -v && node verify_independent.mjs` (after a source change first `python3 -I prepare.py`, then `node verify_independent.mjs --write` and `python3 -I prepare.py --check`; for a new balance year the archive files are copied into `official/` as `energy-balance-<year>-aggregated.xlsx`, `energy-balance-<year>-electricity.xlsx` and `energy-balance-page-<year>.html`, and `energy-balance-index-page.html` is refreshed), then run `npm run data:prepare-energy-food` and `npm run data:check-energy-food` in `apps/web`. The canonical CSV has the columns `year, indicator_id, value, published_value, unit, basis, value_status, source_id, source_sheet, source_cell, source_number_format, last_reviewed_at`; `value_status` is `published`, `no_flow` or `preliminary`, and `unit` is `ktoe`, `gwh`, `percent`, `million_gel`, `thousand_tonnes`, `thousand_head`, `million_litres`, `million_pieces`, `gel_per_kg`, `gel_per_litre` or `gel_per_piece`. The 1,434 rows are the whole table: `EnergyFoodFact` is created by migration `20261011120000_energy_food` with row-level security on and public grants revoked; its `unit` and `value_status` columns are text, so the farming rows need no new migration, and `data:import` compares it with the CSV field by field.

The pages show energy and electricity to one decimal and food ratios as whole percents, as Geostat publishes them. The wind gap before 2016 is a gap, never zero. The pages describe the figures and state no causes. The energy-food sources resolve through `get_sources`.

Excel downloads hold Summary, Data and Sources sheets in the reader's language, with the selected series and years, explicit units and validated links to the archived copies of the Geostat workbooks on fiscal.ge. Energy, electricity and farming quantities use the number format `#,##0.0`, food ratios `0` and farm-gate prices `0.00`. The Data sheet's status column reads "Published", "Preliminary" or "No flow (Geostat shows “-”)"; a year with no value (for example wind before 2016) is an empty cell and is marked unavailable, never zero. Internal cell references are not exported.

Original sources: [Energy Balance of Georgia (Geostat)](https://www.geostat.ge/en/modules/categories/328/energy-balance-of-georgia), [Food Security (Geostat)](https://www.geostat.ge/en/modules/categories/297/food-security) and [Agriculture (Geostat)](https://www.geostat.ge/en/modules/categories/196/agriculture).

## Largest electricity users

Approved by Duru on 2026-12-09 (spec `docs/superpowers/specs/2026-12-09-electricity-users-design.md`). The page `/explorer/energy-food/electricity-users` shows the companies that buy electricity directly on the wholesale market, from the "Direct customers" section of ESCO's yearly Electricity Balance of Georgia (ESCO, the Electricity System Commercial Operator; [balance by year](https://esco.ge/energy-balance/by-year-1)). ESCO prints million kWh, which the page shows as GWh (the same amount). The list covers nearly a quarter of national use (3,429.8 GWh of 14,884 in 2025). Years 2019–2025: before 2019 ESCO names fewer than ten buyers (four to eight in 2011–2018), and the 2026 balance is updated within the year, so it waits until the full year is published. ESCO lists 17 direct customers in 2019 and 2020 and 47 in 2021 (each count includes one power plant's own use): of the 2021 rise in the total (2,438.1 to 3,554.5 GWh), 349.3 GWh comes from the 30 rows first listed that year other than the Zestafoni plant (29 companies and Skhalta HPP's own use, 0.0). ESCO lists the Zestafoni plant from April 2021, the month Georgian Manganese falls from about 100 to 4.5 GWh a month while the plant starts at 95.9, so until then the plant was most likely counted under Georgian Manganese; they stay two lines. In 2025 Texprint Corporation takes Protech Corporation's place in ESCO's list with the same monthly use (12.6 GWh in December 2024, 12.8 in January 2025); with no documented change of name they are two lines, pending the owner's ruling.

**Package.** `docs/Raw Data/EnergyFood/esco-direct-buyers/` holds `official/` (the Georgian balance for each year, which the values are read from, the English edition, kept for names only, and a capture of the index page; 15 files, retrieved 2026-12-09), `source-manifest.json` (URL, bytes and SHA-256 of each), `company-map.csv` (ESCO name → stable id, kind `company` or `station`, English name, evidence for any merge), `extract.py`, `test_extract.py`, `esco-direct-buyers-annual.csv` and `validation-report.json`. `python3 -I extract.py` reads each page with `pdftotext -bbox`, groups words into rows (within 4 pt of the row's first word, because the yearly column's font sits about 1.5 pt off), and takes the yearly value as the last figure within 2 pt of the page's right edge. Where ESCO left the yearly column blank (Geo Servers 2019, Lomisi 2023) the value is the sum of the printed months, with `value_status = summed_months`.

**Names and merges.** Companies keep ESCO's Georgian names; English names are the companies' own (`data/localization/en/labels.json`). A merge needs evidence in `company-map.csv`, and `extract.py` refuses one without it: HeidelbergCement Georgia (to 2023) and Georgian Cement (from 2024) are one company, renamed after its 2023 buy-out by Georgian owners; two spellings of S.H. Ltd and of Geo Maintenance are one each. Georgian Manganese and the Zestafoni Ferroalloy Plant stay two lines, as ESCO lists them separately from 2021. Five power plants' own purchases (kind `station`) are inside ESCO's total but never named on the page; they fall into Other companies. No company is labelled by business (for example crypto mining): ESCO does not say.

**Checks.** Each year's company rows add up to ESCO's printed total within 0.05 GWh per row; row counts per year (17, 17, 47, 56, 62, 67, 69) and totals (2,863.5; 2,438.1; 3,554.5; 3,725.9; 2,778.7; 3,142.1; 3,429.8) are pinned in `test_extract.py`, with spot values (Zestafoni plant 2025 850.5, AI Tech Solutions 2025 450.2, BFDC 2019 534.2, Georgian Manganese 2020 1,011.6). `npm run data:prepare-electricity-buyers` writes `data/imports/electricity-buyers-annual.csv`, `data/taxonomy/electricity-buyers.json` and `data/reports/electricity-buyers-validation.json` (with the package CSV's SHA-256); `npm run data:check-electricity-buyers` (part of `data:validate`) rebuilds them in memory and fails on any difference. The dataset is served from the CSV only; it has no database mirror.

**Serving.** The page lists All direct buyers, the end year's 20 largest companies and Other companies (ESCO's total less those 20, so the list always adds up); a company missing from a year is blank, never zero. The hidden data tables for AI readers and the MCP dataset `energy-food-electricity-users` carry every company and the total for every year; Other companies is page-only. Excel cites ESCO's Georgian balance of each year shown, archived in `data/methodology/source-archives/energy-food.csv`.
