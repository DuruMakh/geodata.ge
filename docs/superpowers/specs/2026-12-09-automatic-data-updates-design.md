# Automatic data updates from official sources — design

Date: 2026-12-09 · Thread "Automate data updates from sources" · Status: draft for owner approval

## 1. Intent

Today nothing on fiscal.ge updates by itself. When Geostat, NBG or the Ministry of Finance publish new
figures, the site keeps showing the old ones until someone notices, downloads the file, re-runs that topic's
cleaning script and releases. The owner wants this automated: for every dataset it must be written down
how it is updated, from where, and when, and the updating itself should happen without anyone having to
remember it.

Why it matters: the site's value is being current and correct. On 2026-12-09 it is already behind: CPI on
the site ends at September 2026 while October and November are published; NBG replaced its money and
external-sector files on 25 November and 7 December; about 167 of the archived Geostat file links now
return 404 because Geostat re-uploaded those tables (19 of 30 topics). Some of those re-uploads are the same
figures, some are revisions. Nobody can tell which without checking.

## 2. Goals, non-goals, anti-goals

Goals
- G1. A written update register: one entry per dataset with publisher, frequency, usual release date,
  how the file is found and fetched, which recipe updates it, and whether the cloud can reach it.
- G2. A checker that, every day, finds out for every archived official file whether the publisher now
  serves a different version, and reports what is new per dataset.
- G3. When something is new, the update is prepared without the owner's work: download, recipe, checks,
  a plain-language "what changed" note and a preview link.
- G4. Recipes run on next year's files without code edits in the normal case (no hard-coded last year or
  row counts), so the January–September 2027 release season (2026 annual figures) can be handled.
- G5. Catch up on what is already stale (CPI Oct–Nov 2026, NBG November files, Geostat re-uploads).

Non-goals
- No new datasets, pages or charts. No change to what pages show beyond newer numbers.
- No public "data status" page in this work (possible later; owner decides).
- No automatic extraction from PDFs for production (AGENTS.md non-negotiable) — budget PDFs stay
  Claude-prepared and owner-reviewed.
- Sub-annual data stays limited to what is approved (monthly CPI; latest-amount points on Foreign debt and
  Reserves). A monthly NBG file changing does not create monthly pages.

Anti-goals (would be failure even if it "works")
- A wrong or silently revised number goes live without anyone having seen the change.
- Official rows dropped or historical values overwritten without being listed in the change note.
- Hammering official sites (parallel crawling, retry loops) or crawling paths a site disallows.
- A daily stream of "nothing new" messages to the owner.
- Breaking a release: updates follow the existing one-merge-at-a-time release rule.

## 3. How it works today (what this builds on)

- Every official file is archived in `docs/Raw Data/<Topic>/…` and listed in
  `data/methodology/source-archives/<topic>.csv` (30 files, ~740 rows) with its official URL, SHA-256,
  byte size and retrieval date. This registry is the backbone: it already says exactly which file each
  number came from.
- Recipes: most Geostat/NBG topics have a Python research package (`docs/Raw Data/<Topic>/<pkg>/prepare.py`
  plus `source-manifest.json`, `validation-report.json`) and a TypeScript promoter
  (`apps/web/lib/data/<topic>/prepare*.ts`, run by `npm run data:prepare-<topic>`) that re-reads every
  value from the archived cell and writes `data/imports/*.csv`. Both hard-code the covered years (e.g.
  `years(2015, 2025)` in Crime), the expected observation count (`OBSERVATIONS = 4643` in Business) and a
  `REVIEWED_AT` date. So today a new file means code edits.
- Inflation is the only topic with a written refresh recipe (`docs/data-methodology/inflation-cpi-national.md`
  "Monthly refresh"), including a revision guard against the committed CSV.
- Release: merge to `main` → CI → Deploy production → Vercel builds the static site from the CSVs.
  Branch pushes give Vercel previews. `[skip ci]` merges do not deploy.

Source behaviour (checked 2026-12-09 from the cloud)
- Geostat: every re-upload gets a new `/media/<id>/` URL and the old one 404s. The current link is found by
  file name on the topic's category page (`geostat.ge/en/modules/categories/<id>`, needs `curl -L`).
  Geostat publishes a release calendar (`geostat.ge/en/calendar`, 425 entries for 2026 with day and title),
  copy in `/mnt/project-files/data-auto-update/geostat-calendar-2026.tsv`.
- NBG: stable URLs, content replaced in place, `Last-Modified` header present.
- MoF / treasury / pensions.ge: stable download URLs; reachable. Budget execution reports are yearly PDFs.
- Blocked from the cloud: ssa.moh.gov.ge (13 archived SSA sources, Cloudflare), moh.gov.ge. Claude's
  browser on the owner's computer has worked for these.

## 4. Approaches considered

1. Fixed robots only (GitHub Actions per dataset: download, recipe, open PR). Free and predictable, but every
   layout change (Geostat adds a row, renames a sheet) stops it until someone repairs it, and making ~30
   recipes that robust is a large rebuild.
2. Claude does everything on a schedule. Copes with layout changes, but spends Claude time every day even
   when nothing is new, and the "is there something new" decision is harder to audit.
3. **Chosen (owner left the how to us):** a deterministic checker script decides *whether* something is new;
   Claude does the update only when it is, using the topic's recipe, repairs a recipe when a layout changed,
   and hands the owner a preview. Cheap on quiet days, auditable, and robust to layout changes.

## 5. Design

### 5.1 Update register — `data/methodology/update-schedule.csv`

One row per dataset group (the 30 source-archive groups plus the budget groups listed in Appendix A).
Columns:

| column | meaning |
|---|---|
| `dataset_id` | matches `dataset_id` in source-archives |
| `topic_en`, `topic_ka` | display names |
| `publisher` | geostat / nbg / mof / treasury / pension_agency / ssa / imf / world_bank |
| `frequency` | monthly / quarterly / annual / irregular / closed (no longer updated) |
| `site_granularity` | what the site shows (annual / monthly) — decides when an update matters |
| `usual_release` | plain text, e.g. "Geostat calendar 'Indicators of Health Care', late July" |
| `calendar_match` | Geostat calendar title prefix(es), `;`-separated, empty if none |
| `discovery` | `geostat_category` / `stable_url` / `device_browser` / `manual` |
| `category_pages` | Geostat category URL(s) where the files are listed |
| `recipe` | the npm command(s) that rebuild this dataset |
| `handling` | `auto_prepare` (the daily run prepares it) or `notify_only` (budget, PDFs, mappings: the run only reports it) |
| `notes` | known quirks |

The register is validated in `data:validate` (every source-archives dataset has a row; commands exist).

### 5.2 Source checker — `npm run data:check-sources`

`apps/web/scripts/check-source-updates.ts`, read-only (writes only to a report path given on the command
line, never to the repo's data). For each source-archives row:

- Geostat: fetch each category page from the register once; find the link whose file name matches the
  archived `official_filename` (case-insensitive, ignoring the `/media/<id>/` part); if the media id differs,
  download and hash. Results: `unchanged`, `changed` (new hash), `not_listed` (file name no longer on the
  page — possible renaming or layout change), `unreachable`.
- Stable URLs (NBG, MoF, treasury, pensions.ge): conditional request using `Last-Modified`/`ETag` when
  present, otherwise download and hash.
- `device_browser` sources: reported as `needs_device` with their calendar date; never fetched from cloud.
- Calendar: for datasets with `calendar_match`, list releases in the last 14 and next 30 days, so a
  release that happened but whose file has not changed yet shows as `expected_not_seen`.

Politeness: one request at a time per host, ~1 s gap, timeouts with at most one retry, a descriptive
User-Agent without personal data, and nothing a site's robots.txt disallows.

Output: `report.json` (per file and per dataset) and `report.md` (plain-English summary grouped by dataset:
new / revised-looking / broken / waiting on device). A dataset is "new" when any of its files changed.

### 5.3 Daily update run

A scheduled task wakes a dedicated long-lived project thread ("Data updates") every day at about
10:20 Tbilisi. The thread works on its own branch (thread sessions may push only to their own branch), which
it resets from `main` at the start of each new update. The run:

1. Runs `data:check-sources` on a fresh checkout of `main`.
2. Nothing changed → ends silently (no message to the owner).
3. Files changed → for each changed dataset group (except `notify_only` groups, below): download the new
   files into the topic's archive, update its source-archives rows (URL, size, SHA-256, retrieved date) and
   run the recipe.
4. **Only a change in what the site shows reaches the owner.** If the recipes give byte-identical
   `data/imports` CSVs (an identical re-upload, or an NBG monthly file whose new month the yearly site does
   not show), the archive bookkeeping is kept on the branch as housekeeping and rides along with the next
   real update; no message. A year is added only when the publisher publishes the full-year (annual)
   figure, exactly as the recipes do today; preliminary figures keep the status they have today. The one
   monthly exception is the approved latest-amount points on Foreign debt and Reserves, which are offered
   together with the monthly CPI update.
5. If a recipe fails because the layout changed, Claude repairs the recipe in the same branch and says so in
   the note. If it cannot, it reports the dataset as blocked and moves on.
6. Runs the narrow checks for the touched topics plus `data:validate`, builds locally, and takes
   screenshots of the affected pages.
7. Posts one message to the owner: what changed in plain words (from the change report, 5.4), the
   screenshots, and a decision card: "Release it" / "Live preview first" / "Hold". Nothing is pushed before
   that choice (the project's review-before-push rule). "Live preview first" pushes the branch for a Vercel
   preview and asks again. While a card is waiting, newer changes join the same update instead of starting a
   second one, so the owner never has two updates open.
8. On "Release it": push, PR, CI, then merge **in turn** — before merging, the thread asks the coordinator
   for the release slot (one release at a time, the next only after the previous is live), then checks the
   live site with the existing after-release routine.

`notify_only` groups (budget execution reports, budget-law amendments, municipal budgets and anything else
extracted from PDFs or needing new mappings): AGENTS.md forbids automated production document extraction,
so the run only tells the owner "a new <report> is out" with the link and the usual release timing, and the
preparation is done in an ordinary reviewed thread when the owner says go. Law amendments are watched on the
MoF budget page and matsne listing named in the register, not through archived files.

### 5.4 Change report (generalised revision guard)

For every rewritten `data/imports/*.csv`, compare old vs new by key (series/indicator + period + dimension
columns): added periods, changed values (old → new, with % difference), removed rows, label changes.
Rules: removed official rows are a stop (never silently dropped); revisions are allowed but always listed,
largest first; a value changing by more than a threshold (default 10% or sign flip) is flagged. The report
is attached to the note and committed under `data/reports/updates/<date>.md`.

### 5.5 Recipes that run on new years without edits

Each recipe loses its hard-coded last year and row count: the covered years are read from the official file
(the year header row), expected counts are computed from what was read, and the existing integrity checks
(sums to totals, reconciliation, every value re-read from its cell, first year unchanged, no row removed)
stay. `REVIEWED_AT` changes only for rows whose data changed, so re-running a recipe on an unchanged file
gives byte-identical output. The Python research packages (`prepare.py`) are year-proofed together with
their TypeScript promoters. Methodology docs gain a short "How this
updates" section pointing to the register. Done topic by topic (Phase 4).

### 5.6 Sources the cloud cannot reach

SSA and Ministry of Health sources: the run checks whether the owner's computer is connected; if so it uses
Claude's built-in browser there to download the files and continues as normal; if not, the note says
"waiting for your computer" and the dataset is retried on the next run. The owner never downloads by hand.

## 6. Phases

| # | What | Proves it works |
|---|---|---|
| 1 | Register (all ~35 dataset groups) + checker script + first full report | Checker run lists the known stale items (CPI Oct–Nov, NBG Nov, Geostat re-uploads) and classifies every archived file; unit tests on fixtures for each discovery method |
| 2 | Catch-up release: CPI Oct–Nov with the existing monthly recipe, plus the current backlog of changed files (split by topic where a recipe needs repair) | Change reports reviewed by owner, preview approved, live site shows Nov 2026 CPI |
| 3 | Daily run live: scheduled task + "Data updates" thread; CPI is the first topic handled end-to-end | Next CPI release (early January 2027, calendar) is picked up and offered without anyone asking |
| 4 | Year-agnostic recipes, in three parallel groups: (a) Geostat society topics, (b) Geostat economy topics, (c) NBG, MoF and other publishers | Each recipe re-run on its current file gives byte-identical CSVs; a fixture with an extra year passes; ready before the first 2027 annual releases (External trade 20 January) |
| 5 | Optional, owner's later choice: routine updates go live on their own | — |

## 7. Decisions

Owner's:
- How updates go live: decision card posted 2026-12-09; recommended "preview first, owner approves".

Ours (owner left the how to us):
- Approach 3; checker in TypeScript beside the other data scripts; register as a CSV in
  `data/methodology/`; daily run at ~10:20 Tbilisi (after Geostat's usual morning publications).
- Re-uploads with identical figures are bundled as housekeeping rather than separate updates.
- The owner hears only about changes to what the site shows; one open update at a time.
- Archive retention follows the CPI rule: only the latest version of a file stays in the working tree, older
  versions remain in git history, public download paths do not change.
- Budget and other PDF-based groups are `notify_only` (AGENTS.md: no automated production document
  extraction).
- Change-report threshold: flag revisions over 10% or a sign change; the review-date column is ignored.
- Docs that today say "no automated fetch, schedule or notification" (`inflation-cpi-national.md`,
  `docs/deployment.md`) are updated in Phase 1 and 3.

## Appendix A — dataset inventory (2026-12-09)

Latest period on the site from `data/imports`; "replaced" = archived Geostat links now 404 (re-uploaded).
Release timing from the Geostat 2026 calendar unless noted.

| Dataset group | Publisher | Site shows to | Frequency used | Usual release of annual figures | Replaced links | Cloud |
|---|---|---|---|---|---|---|
| inflation (CPI national, categories, cities, products) | Geostat (+NBG target) | 2026-09 (monthly) | monthly | 3rd–5th of each month; weights January | 16 | yes |
| gdp, economic-sectors, gdp-expenditure | Geostat (+World Bank) | 2025 | annual (revised quarterly) | 20 Mar prelim.; revisions quarterly; final in autumn | 7 | yes |
| regional-economies | Geostat | 2024 | annual | regional GDP once a year (Q4) | 0 | yes |
| business | Geostat | 2025 | annual | Activities of Enterprises Q4: early March | 21 | yes |
| trade (overview, composition, partners, products, domestic) | Geostat | 2025 | annual | 20 Jan preliminary; revised during the year | 18 | yes |
| trade-services | NBG/Geostat | 2024 | annual | Data on trade in services by country: once a year | — | yes |
| external-flows (current account, FDI, remittances), external-position | NBG + Geostat | 2025 | annual | FDI 11 Mar prelim., 17 Aug adjusted; NBG BoP quarterly | 6 | yes |
| money (money and banks, loans detail) | NBG | 2025 | annual (NBG monthly files) | December data in late January | 5 | yes |
| debt (government debt) | MoF | 2030 (incl. projections) | annual | MoF debt bulletins / budget documents | 0 | yes |
| deficit (general government balance) | IMF WEO | 2031 (incl. projections) | twice a year | IMF WEO April and October | — | yes |
| revenue, expenditure, admin spending, budget facts | MoF / treasury | 2025 actual, 2026 plan | annual + law amendments | annual execution report (spring); 2026 plan redone when the law is amended | 1 | yes (PDFs: always review) |
| expenditure-types | MoF GFS | 2025 | annual | MoF GFS workbook update | 0 | yes |
| tax-breaks-refunds | MoF / treasury | 2025 | annual | MoF tax expenditures report; treasury refunds | 0 | yes |
| municipalities (budgets, population) | MoF / Geostat | 2025 | annual | MoF municipal execution; Geostat population 24 Apr | 0 | yes |
| demography | Geostat | 2025 / 1 Jan 2026 | annual | 24 Apr (population, migration); 27 Mar vital stats | 11 | yes |
| labour / unemployment | Geostat | 2025 | annual | 11 May | 0 | yes |
| wages | Geostat | 2025 | annual | 18 Mar (Q4); occupation/median once a year | 0 | yes |
| poverty, household-income | Geostat | 2025 | annual | 25 May (living conditions) | 0 | yes |
| health | Geostat | 2025 | annual | 29 Jul | 2 | yes |
| social-protection | Geostat + SSA + Pension Agency | 2025 | annual | Geostat 6 Feb; pensions 25 Feb; SSA monthly files | 4 | SSA: no (device browser) |
| education | Geostat | 2025 | annual | higher/vocational 27 Feb; schools autumn | 11 | yes |
| science-culture | Geostat | 2025 | annual | museums/theatres 12 Jun; R&D once a year | 6 | yes |
| crime | Geostat | 2025 | annual | 5 Feb (legal system); 18 Mar (courts, prisons) | 8 | yes |
| housing | Geostat | 2025 | annual | permits 30 Jan; property prices quarterly; cost index monthly | 17 | yes |
| transport | Geostat | 2025 | annual | 4 Mar | 11 | yes |
| energy-food | Geostat | 2025 | annual | energy balance (autumn); crops 15 Apr; livestock 16 Feb | 2 | yes |
| environment | Geostat | 2025 | annual | emissions 24 Jul; others once a year | 21 | yes |
| internet | Geostat | 2026 (survey year) | annual | 2 Sep | 0 | yes |

Rows are refined into the register in Phase 1; the checker then replaces "replaced links" with exact
per-file status.
