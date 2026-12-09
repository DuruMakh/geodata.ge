# Largest electricity users page

Date: 2026-12-09
Status: Approved by Duru 2026-12-09 (thread "Add largest electricity users page"). Duru asked for a page of the companies that use the most electricity in Georgia, wanted it after seeing the source and the crypto-mining firms in it, and picked **Top 20 + Other companies** on 2026-12-09.

## 1. Intent

Fiscal.ge readers should be able to see which companies use the most electricity in Georgia, how much, and how that changed over the years. The press runs a "top 10 companies by electricity use" item every few months (bm.ge, Commersant); fiscal.ge should hold the official figures behind it, every year, in one place.

The page answers:

- Who used the most electricity last year? In 2025: Zestafoni ferroalloy plant 850.5 GWh, AI Tech Solutions (a crypto-mining data centre) 450.2, Rustavi Azot 230.6, Georgian Cement 208.1, Georgian Water and Power 191.8.
- How did a company's use change over time? Bitfury's data centre ("ბი ეფ დი სი") went from 534 GWh in 2019 to near zero in 2023. AI Tech Solutions appeared in 2025.
- How much do all these large buyers use together? 3,429.8 GWh in 2025, about 23% of Georgia's 14,884 GWh.

### Goals

- One new chart page in the Energy and food topic, with the same look and controls as the other chart pages.
- Official ESCO figures only, every year from 2019 to 2025, with a reviewed company list.
- A ranking of the end year's 20 largest users and "Other companies", so the "top" list is visible without ticking anything.

### Non-goals

- No labelling of companies by industry (crypto, metals, water and so on). ESCO does not classify them; fiscal.ge will not add its own tags.
- No monthly figures. ESCO publishes months, but the site's chart pages are yearly.
- No company profile pages, no links to company registries, no clickable drill-down.
- No 2026 until ESCO publishes the full year (its 2026 file is updated during the year; on 2026-12-09 it covered January to October).
- No years before 2019 on the page (see §4).

### Anti-goals

- The page must not suggest it lists every large company in Georgia. It lists the wholesale market's direct buyers only; companies supplied through Energo-Pro, Telasi or a retail supplier are not in it. The page name, total label and methodology say "direct buyers".
- A rename must not look like one company closing and another opening, and two different companies must never be merged into one line.

## 2. Source

ESCO (Electricity System Commercial Operator, `esco.ge`), the state company that runs Georgia's wholesale electricity market, publishes a yearly **Electricity balance of Georgia** as a PDF, in Georgian and English:

- Index: `https://esco.ge/energy-balance/by-year-1`
- Files: `https://esco.ge/files/data/Balance/energobalans_YYYY_geo.pdf` and `energobalans_YYYY_eng.pdf`
- Reachable from cloud sessions with plain `curl` (checked 2026-12-09).

The balance has a section **"პირდაპირი მომხმარებლები" / "Direct Customers"**: one row per company buying directly on the wholesale market, twelve monthly figures and a yearly total, in million kWh (= GWh). The section's own first row is the total of all direct customers.

Companies listed per year (parsed 2026-12-09): 2019 17 · 2020 17 · 2021 47 · 2022 56 · 2023 62 · 2024 67 · 2025 69. ESCO's total of direct customers: 2019 2,863.5 · 2020 2,438.1 · 2021 3,554.5 · 2022 3,725.9 · 2023 2,778.7 · 2024 3,142.1 · 2025 3,429.8 GWh. The parsed company rows add up to the printed totals within rounding in every year 2019–2025.

Known source quirks:

- PDFs up to about 2018 use a Latin legacy Georgian font ("pirdapiri momxmareblebi"); 2019 onward is Unicode Georgian. Only 2019–2025 are used.
- A few rows are not companies but power stations' own use (for example "მტკვარი ჰესი", "გარდაბნის თბოსადგური 2"). They count in ESCO's total but are never named on the page.
- Names vary in spelling and quotation marks between years ("ჯეო მეინთენანსი" / "ჯეომეინთენანსი"), and some companies were renamed (Heidelberg Cement Georgia became Georgian Cement).
- ESCO's English file transliterates some names badly ("Eiateq Sholoushenzi" for AI Tech Solutions).
- Many rows are 0.0 for a whole year (a registered buyer that bought nothing).

## 3. The page

| | Georgian | English |
| --- | --- | --- |
| Path | `/explorer/energy-food/electricity-users` | `/en/explorer/energy-food/electricity-users` |
| Name (proposal) | ელექტროენერგიის უმსხვილესი მომხმარებლები | Largest electricity users |
| Total row (proposal) | ყველა პირდაპირი მომხმარებელი | All direct buyers |
| Remainder row (proposal) | სხვა კომპანიები | Other companies |

It is the sixth page of Energy and food, after Farming, and appears in the sidebar, the topic section on the Society and environment group page (a sixth card), All data search and A to Z, the sitemap and `llms.txt`, as every chart page does.

Layout, top to bottom (the Money from abroad page, `components/external/money-from-abroad.tsx`, is the model):

1. **Heading**, then one short line (`LatestValueLine`): "All direct buyers · 2025: 3,430 GWh". It must fit one line on a phone. Nothing else under the heading.
2. **Chart and series list.** No tabs. Line chart or table (`ModeTabs`), year range strip, chart share button, Excel download, as on every page. The right-hand list holds, in order: All direct buyers, the end year's 20 largest companies (largest first, each showing its end-year value), then Other companies. Only All direct buyers is ticked at first; it stays first, tickable and removable. Search, `გასუფთავება` / `ყველას მონიშვნა` and the `სერიები {selected} / {all}` count follow the standard list.
3. **Source line**: "Source: ESCO · Electricity balance of Georgia · 2019–2025 · updated {date}" and the methodology link.
4. **Ranking** below the chart: the end year's top 20 with value and share of All direct buyers, then Other companies with its value and share (the shared `ExternalRanking` component). Its title names the end year: "Largest users, 2025".
5. The hidden **data tables for AI readers** (`CrawlTables`), like every chart page. Unlike Money from abroad's, they carry **every company in every year** (one table of all listed companies over 2019–2025, plus All direct buyers), not only the latest year's top 20: Duru's rule is that every figure on fiscal.ge must be readable on the page by AI (2026-11-21), and a company that left the top 20, such as Bitfury's data centre, would otherwise be hidden inside Other companies.

Behaviour:

- **Top 20 follows the chosen end year.** If a reader sets the range to end in 2021, the list and ranking show 2021's 20 largest, as Money from abroad does with its top 10.
- **Other companies** = ESCO's total of direct customers less the 20 named companies, in each year. The list therefore always adds up to the total, and station own-use rows land in it.
- A company with no row in a year shows a gap; a company ESCO printed as 0.0 shows 0.
- Units: GWh on the chart and list, the same unit as the Electricity page (`energyFood.unit.gwh`). One decimal, as ESCO prints it.
- The Excel download follows the three-sheet pattern: the selected rows over the chosen years, sources with the ESCO PDF links, notes.

## 4. Years

2019–2025. Before 2019 ESCO lists only 4 to 9 companies, because most large users then still bought through distribution companies; market rules moved them to direct purchase in 2019–2021. Starting in 2019 keeps the total line from jumping just because the list grew. The 2019–2020 to 2021 rise (17 to 47 companies) is still visible in the total; the methodology page says why. The parsed 2011–2018 figures stay in the archive, not on the page.

When ESCO publishes the complete 2026 balance, 2026 is added like any yearly update.

## 5. Company names

A reviewed company list (one row per company: stable id, Georgian name, English name, kind `company` or `station`) maps every ESCO row name in every year to one id.

- **Georgian**: ESCO's name, with quotation marks removed and spelling made consistent across years. For example "ჯორჯიან მანგანეზი", "რუსთავის აზოტი".
- **English**: the company's own English name where it is clear from ESCO's English file, the company's site or the press (for example "AI Tech Solutions", "Rustavi Azot", "Georgian Water and Power"); otherwise ESCO's English spelling.
- **Renames**: two ESCO names share one id only when a public source confirms they are the same company renamed (for example Heidelberg Cement Georgia → Georgian Cement). The line then carries the current name. Each merge is recorded with its evidence in the methodology.
- **Different companies stay separate**, even when related. The one large case is Georgian Manganese, which used 1,099.9 GWh in 2019 and 1,011.6 in 2020; from 2021 ESCO lists its Zestafoni ferroalloy plant as a separate buyer (947.9 GWh in 2021, 850.5 in 2025) while Georgian Manganese falls to 315.7 and then about 30-50 GWh. They are two lines, as ESCO lists them; the methodology says the Zestafoni plant was listed under Georgian Manganese until 2020. (Pending Duru's confirmation, 2026-12-09.)
- Ids are stable lowercase ASCII (for example `escodc.rustavi_azot`); labels are display data.

## 6. Data and checks

- Archive the 2019–2025 Georgian and English ESCO PDFs and the source-page captures under `docs/Raw Data/EnergyFood/` with the existing source-archive pattern.
- A prepare script reads the archived PDFs and writes one reviewed CSV in `data/imports/` (year, company id, value, published value, unit `gwh`, basis `actual`, source file and page), plus the ESCO total row per year. The CSV is the source of truth; the build reads it directly.
- Validation, run in `data:validate`: every ESCO row in 2019–2025 maps to a listed id; no id appears twice in a year; company rows add up to ESCO's printed total within the printed rounding (0.05 GWh per row); every year 2019–2025 is present; values are non-negative.
- Methodology: a new section in `docs/data-methodology/energy-food-annual.md` and the public `/methodology/energy-food` page: what ESCO is, what "direct buyers" means and does not cover, the years, the name rules and merges, and the 2019–2021 market change.
- `Project_Definition.md` gets a short amendment to §2I naming the sixth page; `DESIGN.md` §6.7–6.8 lists it in the sidebar and group page order.
- MCP: the dataset joins the Energy and food topic datasets served by `query_indicators`, like the other Energy and food data (amended 2026-11-11), with every company and All direct buyers for every year; Other companies is a page-only remainder and is not published. The reference fixture (`tests/factQuery/reference.test.ts`) must still pass unchanged.
- Excel: the selected rows over the chosen years, as on every page.

## 7. Reuse

- **As is**: `ExplorerHeading`, `LatestValueLine`, `ExplorerWorkspace`, `ModeTabs`, `EditorialLineChart`, `ExplorerTable`, `RangeStrip`, `ChartSelectionAids`, `ChartShareButton`, `ExcelDownloadButton` and the workbook writer, `SourceNote`, `CrawlTables`, `FlatSeriesPanel`, `ExternalRanking` (it already takes a `unit` prop for non-USD amounts), the Energy and food hub navigation, methodology page, MCP topic dataset and source archive.
- **Small additions**: a sixth entry in `ENERGY_FOOD_SECTIONS`; Georgian and English messages; a sixth card in the Energy and food section of the group page; the end-year "top N plus remainder" logic, which Money from abroad, Foreign investment and Trade partners each already do. The builder reuses Money from abroad's model logic (with the count of named items as a parameter, leaving Money from abroad's output and tests unchanged) rather than writing a fourth copy.
- **New**: the ESCO PDF prepare script, the reviewed company list and CSV, and the page's model and component, assembled from the parts above.

## 8. Left to the builder

- Whether the page lives in the Energy and food explorer component with a section-specific branch or in its own component beside it, whichever duplicates less.
- How the PDF text is parsed (the 2026-12-09 check used `pdftotext -layout`; notes in `/mnt/project-files/electricity-users/source-notes.md`).
- Hub-card chart for the new card: All direct buyers over the years, like the other cards.
- Georgian wording of labels is a proposal for Duru's proofread, listed in the thread's notes file.

## 9. Approaches considered

1. **A page like Money from abroad (chosen)**: lines over the years for ticked companies, plus the end-year ranking. Shows both "who is biggest now" and "how it changed", including the crypto rise and fall, and reuses an existing page pattern.
2. **Ranking only**: a single ranked bar list for one year with a year picker. Simpler, but loses the history and breaks the site's chart-page pattern.
3. **Companies added to the Electricity page's list**: no new page, but 20+ company rows would crowd a page about the national balance, and the units of the two sources (Geostat and ESCO) differ in coverage.

Duru chose the number of named companies: Top 20 + Other companies (covers about 93% of the direct buyers' use in 2025; top 10 covers about 78%).
