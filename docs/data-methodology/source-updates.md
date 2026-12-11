# How datasets are kept up to date

Design: `docs/superpowers/specs/2026-12-09-automatic-data-updates-design.md`. This page owns the update register and
the source checker. Neither changes any data on its own.

## The update register

`data/methodology/update-schedule.csv` has one row per methodology dataset (the ids in
`LIVE_METHODOLOGY_IDS`). `npm run data:check-update-register`, part of `npm run data:validate`, fails when a
dataset is missing or listed twice, a recipe is not an npm script, or a category page is not a Geostat category URL.

| column | meaning |
|---|---|
| `dataset_id` | matches `dataset_id` in `data/methodology/source-archives/` |
| `topic_en`, `topic_ka` | display names |
| `publisher` | geostat / nbg / mof / treasury / pension_agency / ssa / imf / world_bank / mixed |
| `frequency` | how often the publisher updates the files we use: monthly / quarterly / annual / irregular / closed |
| `site_granularity` | what the site shows (annual / monthly); decides when a changed file changes the site |
| `usual_release` | plain text, from the Geostat release calendar or the publisher's habit |
| `calendar_match` | Geostat calendar title prefixes, `;`-separated |
| `discovery` | `geostat_category` (current links read from the category pages), `stable_url`, `device_browser`, `manual` |
| `category_pages` | Geostat category pages, English and Georgian, that list the dataset's files |
| `recipe` | the npm scripts that rebuild the dataset's CSVs |
| `handling` | `auto_prepare` (the daily run may prepare the update) or `notify_only` (budget documents, PDFs, mappings: reported only, prepared in a reviewed thread) |
| `notes` | known quirks |

## The source checker

`npm run data:check-sources -- --out <dir> [--dataset <id>]...` (from `apps/web`) compares every archived official
file with what its publisher serves now and writes `report.json` and a plain-English `report.md` into `<dir>`. It
never writes to the repository. In a cloud session it restarts itself with `NODE_USE_ENV_PROXY=1` so Node's `fetch`
uses the session proxy.

How it finds the current file:

- **Geostat** gives every re-upload a new `/media/<id>/` address and the old one stops working. The checker reads the
  dataset's category pages once and looks the archived file name up there (case and URL-encoding ignored). The same
  id means unchanged without downloading; a new id is downloaded and its SHA-256 compared with the archived one.
- **Stable addresses** (NBG, Ministry of Finance, treasury, Pension Agency, World Bank) are downloaded and compared.
- It is polite: one request at a time per site, at least one second apart, a 30-second timeout and one retry.

What each file status means:

| status | meaning |
|---|---|
| `unchanged` | same upload, or a re-upload with identical bytes |
| `changed` | the publisher serves different bytes: new or revised data |
| `not_listed` | the file name is no longer on the category page (renamed, moved, or listed twice with neither the archived upload) |
| `unreachable` | the site did not answer, answered with an error, or sent a web page instead of the file |
| `needs_device` | the site blocks cloud requests (ssa.moh.gov.ge, moh.gov.ge); fetched through the owner's computer |
| `not_checked` | not checked by the tool: archived web pages, web.archive.org and matsne copies, Geostat one-off PDF publications, tables extracted from a zip (the zip's own row is checked), and every file of a dataset whose register `discovery` is `manual` (watched by hand) |

A dataset is **new** when any file changed, **needs attention** when a file is not listed or unreachable, **waiting for
the owner's computer** when only blocked-site files remain, and **quiet** otherwise. The report also lists Geostat
calendar releases from the last 14 days for datasets with no changed file and no archive dated on or after the release ("announced but not seen yet").

## Loading a change

`npm run data:apply-source-updates -- --report <dir>/report.json --dataset <id> [--dataset <id>]...` (from
`apps/web`) loads every `changed` file of the named datasets into the archive. It downloads each file again, stops
before writing anything if the bytes differ from the report's SHA-256 (the file changed since the check), and writes it
over its `repository_source_path`. It then updates, in place, every record that describes the file: the
source-archives row of **every** topic that archives that path (URL, `byte_size`, `sha256`, `retrieved_at` = the run
date in Tbilisi, `retrieved_at_basis` = `exact`), any research-package manifest record under `docs/Raw Data` that
carries the old hash (hash in the same letter case, size, URLs with the same file name, retrieval date in the same
format). CSV and JSON files keep their layout; only the touched values change. Review dates are left alone
(`data/sources/source-documents.csv`, the data CSVs' `last_reviewed_at`): they move only when a recipe finds that a figure
changed, so Geostat re-saving a file with the same figures does not re-date a page. A file that another topic also archives (for example the population file read by Population and
Pensions and social help) is refused unless that topic is named too, so no recipe is left reading a file it was not
re-run on. Neither the tool nor the recipes write the source-archives `year` coverage column: whoever loads a file updates that row's `year` by hand to the years the new file prints, and the methodology page shows it. Run the named topics' recipes next.

## Recipes that read their years from the file

A recipe listed here takes its years, counts and latest point from the official files, so a new year or a new month
needs no code edit, and a re-run with no new data writes identical files. Each topic's methodology doc has a "How
this updates" section.

- NBG and Ministry of Finance (Phase 4 group c, design `docs/superpowers/specs/2026-12-10-phase4-nbg-mof-recipes-design.md`):
  money, external-flows (current account, foreign investment, money transfers, foreign debt and reserves),
  expenditure-types and tax-breaks-refunds. Debt stays `notify_only` because its inputs are PDF bulletins.
- Geostat society (Phase 4 group a, design `docs/superpowers/specs/2026-12-10-society-recipes-update-design.md`):
  crime, health, social protection, education, science and culture, environment, transport, demography,
  unemployment and labour detail, wages, poverty, household income and internet. Health and demography are
  `notify_only` while the owner holds Geostat's December 2026 population revision. Social protection's Social
  Service Agency workbooks still need a device to download.


## Year-agnostic Geostat economy recipes

The recipes for GDP, Economy by sector, GDP by expenditure, Regional economies, Business, Housing and construction, Energy and food, and Trade (overview, partners, products, domestic exports, services, composition) read their years, preliminary status and review dates from the files, not from code. A new year in a refreshed file flows through with `npm run data:apply-source-updates` and the topic's `data:prepare-*` commands, with no code edit; each topic's methodology page has a `How this updates` section. One exception is Trade services by country: the 2025 edition is held until the owner decides how to treat countries Geostat dropped from it. The `year` coverage column of the source-archives rows is not rewritten by these recipes; check it when a refresh adds a year. The plan is `docs/superpowers/plans/2026-12-10-phase4b-geostat-economy-recipes.md`.

## The change report

`cd apps/web && npm run data:change-report -- --base <git ref> [--out <file>]` compares every
`data/imports/*.csv` in the working tree with its version at `<ref>`, row by row rather than line by line. A row is
identified by its series, period and dimension columns (`year`, `period`, `series_id`, `indicator_id`, `entity_id`,
`geography_id`, `sex`, `measure` and the like; the list is `KEY_COLUMNS` in
`apps/web/lib/data/sourceUpdates/changeReport.ts`, and a test checks that every import file has a unique identity
under it). Every other column is compared, so a new source, vintage, basis, label or figure is a change of the same
row. `last_reviewed_at` and cell locators are ignored. The report lists:

- rows added, with the periods or years they add;
- figures revised, largest first; a revision over 10%, a sign change or a blank filled is marked ⚠;
- other columns that changed (source, vintage, label, status), with how many rows and a few examples;
- under **STOP**: rows removed (named), files removed, and files that cannot be compared because two rows share an
  identity or the identifying columns changed. Nothing is released until the cause is known.

It exits 0 when there is no stop, 1 on a stop, and 2 when the report could not be made (an unknown base, a broken
CSV). It runs from any folder inside the repository; `--out` paths are relative to the current folder.

## The daily run

A scheduled task wakes the "Data updates" thread every day at 10:20 Tbilisi. Its session:

1. Brings its branch up to date: `git fetch origin main`, then merges `origin/main` into the branch (a merged update
   is already in `main`, so this keeps only what has not gone out yet: an update waiting on the owner, or archive
   bookkeeping from earlier runs). After a merged release the branch is restarted from `origin/main`.
2. Runs `npm run data:check-sources -- --out /tmp/check` (about 10 minutes).
3. Nothing changed: ends without a message.
4. For each dataset with changed files whose register `handling` is `auto_prepare`, it:
   - downloads the new files into the topic's archive folder (the latest version only, as the CPI rule says);
   - updates that topic's `source-archives` rows (URL, size, SHA-256, retrieved date);
   - runs the register's `recipe` commands.
   For `notify_only` datasets it only notes "a new <report> is out" with the link.
5. Runs `npm run data:change-report -- --base origin/main --out ../../data/reports/updates/<YYYY-MM-DD>.md` and commits
   the report with the update (spec §5.4). If it reports no change in what the site shows, the archive bookkeeping is
   committed on the branch as housekeeping (so the next run does not download the same files again) and goes out with
   the next real update; the report is not kept and there is no message. Housekeeping is not pushed on its own, so
   when the session's machine has been replaced it is lost and the same files are simply downloaded again. Exit 1 (STOP) is reported to the owner as
   blocked; exit 2 is a failure of the run itself and is fixed before anything else.
6. A recipe that fails because the publisher changed the file's layout is repaired in the same branch and the repair
   is described in the message; if it cannot be repaired, the dataset is reported as blocked.
7. Runs the narrow tests for the touched topics, `npm run data:validate`, and a local build, then takes screenshots of
   the affected pages.
8. Sends the owner one message: what changed in plain words (from the change report), the screenshots, and a decision
   card: "Release it" / "Live preview first" / "Hold". Nothing is pushed before that choice. While a card waits, newer
   changes join the same update.
9. On "Release it": `npm run check` and `npm run build`, push, PR, CI, then merge in turn. It asks the coordinator for
   the release slot first, and checks the live site after the release.

Sources the cloud cannot reach (`needs_device` in the checker) are fetched with Claude's built-in browser on the
owner's computer when it is connected; otherwise the message says "waiting for your computer" and the next run
tries again.
