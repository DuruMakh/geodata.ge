# Society recipes that need no hand edits (phase 4a) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the 13 Geostat society recipes run on a new year's files with no code edits, then catch up the topics whose files changed.

**Architecture:** One shared archive-refresh tool (this plan), two shared tools from sibling threads (change report, keep-review-dates helper), one shared Python test helper that adds a year column to a workbook, then one task per topic that year-proofs its Python package and TypeScript promoter in place and, where Geostat changed files, loads them with the unchanged recipe.

**Tech Stack:** TypeScript (tsx, vitest, csv-parse, decimal.js), Python 3 standard library (+ xlrd 2.0.1 for environment's .xls), npm scripts in `apps/web`.

**Spec:** `docs/superpowers/specs/2026-12-10-society-recipes-update-design.md` (parent: `2026-12-09-automatic-data-updates-design.md` §5.4–5.5).

## Global Constraints

- Re-run on today's archived files gives byte-identical `data/imports/*.csv`, `data/reports/*.json` and package outputs (`git diff --exit-code`).
- Every existing integrity check stays: sums to totals, every served value re-read from its cell, first year unchanged, no official row removed, cross-topic checks.
- A layout change the reader does not understand still stops the recipe (expected row labels found exactly once; year heading found).
- `last_reviewed_at` changes only for rows whose data changed (provenance columns `source_*` do not count as data).
- Preliminary figures keep their current status; closed series keep an explicit end year.
- Only the latest version of an archived file stays in the working tree; `public_download_path` never changes.
- Files owned by another group (GDP `geostat_nominal_current.xlsx`) are not refreshed here.
- Narrow checks only while editing (`npx vitest run <file>`, `python3 -I -m unittest` in the package); `npm run check`/build only at the end, after the owner's OK.
- No push, PR or CI before the owner's OK on screenshots.

## Review Focus

1. A new year that appears in some sheets of a topic but not yet in others (Geostat updates tables on different days): the recipe serves each series to its own last year and does not fail, unless a cross-check pairs the two series for that year — then the cross-check runs only on years both have.
2. A re-upload whose last year column is empty or all placeholders ("…", "-"): the year is not served and no error; it must not be counted as a new year.
3. A revised historical value: kept, listed in the change report, review date moves for that row only.
4. A row label Geostat renamed: the recipe stops with the label in the message (no silent drop).
5. A topic whose latest year shrank (Geostat file truncated): the recipe stops ("last year earlier than committed").

Each topic task adds tests for 1, 2 and 5 where its tables can show them; 3 and 4 are covered by the shared helper and by existing exactly-once label checks.

---

### Task 1: Archive refresh from the checker's report (shared)

**Files:**
- Create: `apps/web/lib/data/sourceUpdates/applyUpdates.ts`
- Create: `apps/web/scripts/apply-source-updates.ts`
- Modify: `apps/web/package.json` (script `data:apply-source-updates`)
- Test: `apps/web/tests/data/sourceUpdates/applyUpdates.test.ts`
- Docs: `docs/data-methodology/source-updates.md` (one paragraph "Loading a change")

**Interfaces:**
- Consumes: `SourceCheckReport`, `FileCheck`, `Fetcher`, `politeFetcher`, `USER_AGENT` from `lib/data/sourceUpdates/checkSources.ts`.
- Produces: `applySourceUpdates(input: { root: string; report: SourceCheckReport; datasets: readonly string[]; fetcher: Fetcher; today: string }): Promise<AppliedFile[]>` where `AppliedFile = { dataset_id: string; source_id: string; repository_source_path: string; old_sha256: string; new_sha256: string; url: string }`. CLI: `npm run data:apply-source-updates -- --report <report.json> --dataset <id> [--dataset <id>]...`.

Behaviour: for each `changed` file of the named datasets: download `current_url`, check its SHA-256 equals `new_sha256` (stop otherwise), write it to `repository_source_path`; then update **every** source-archives row in **every** topic that has the same `repository_source_path` (official_url_or_archive_url, byte_size, sha256 lowercase, retrieved_at = today, retrieved_at_basis = exact); update the package `source-manifest.json` and `source-manifest.csv` found in the nearest parent directory of the file that lists it by `local_file` (retrieved_file_url, resolved_file_url, retrieved_at, sha256 in the manifest's existing case, bytes); update `data/sources/source-documents.csv` `last_reviewed_at` for rows whose `source_url_or_file` names the path. CSV files keep their BOM, column order, quoting and line endings; only the touched cells change. Files whose `repository_source_path` sits under a dataset not named on the command line are refused with a message naming the owner dataset (protects other groups' files such as GDP).

- [ ] **Step 1: Write failing tests** on a temp repository fixture (two topics sharing one file, one package manifest in json+csv, a fake fetcher):
  - `"a changed file is written and every archive row naming it is updated"`: bytes on disk equal fetched bytes; both topics' rows carry the new URL, size, lowercase sha, `retrieved_at` = today; other rows byte-identical.
  - `"the package manifest json and csv are updated in place"`: only the five fields change; csv BOM kept; json key order kept.
  - `"a download whose hash differs from the report stops before writing"`: rejects with `/hash/`, no file changed.
  - `"unchanged, not_listed and needs_device files are left alone"`.
  - `"a file owned by a dataset not on the command line is refused"`: rejects naming that dataset.
- [ ] **Step 2: Run** `cd apps/web && npx vitest run tests/data/sourceUpdates/applyUpdates.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement** `applySourceUpdates` and the CLI (same proxy re-spawn as `check-source-updates.ts`; `politeFetcher(fetch, { minGapMs: 1000, timeoutMs: 60000 })`). Owner of a path = the dataset whose source-archives row lists it first in `LIVE_METHODOLOGY_IDS` order **and** whose directory under `docs/Raw Data/` the path is in; when ambiguous, any named dataset that lists the path may refresh it.
- [ ] **Step 4: Run** the test file — expect PASS.
- [ ] **Step 5: Commit** `feat(data): load changed official files from the source check into the archive`. Copy a `git format-patch -1` to `/mnt/project-files/data-auto-update/shared/` and message both sibling threads.

### Task 2: Extra-year workbook fixture helper (shared Python test helper)

**Files:**
- Create: `docs/Raw Data/_tools/extra_year.py`
- Test: `docs/Raw Data/_tools/test_extra_year.py`

**Interfaces:**
- Produces: `add_year_column(xlsx: bytes, sheet: str | None = None, factor: str = "1") -> bytes` and CLI `python3 -I extra_year.py <in.xlsx> <out.xlsx> [--sheet NAME]`. Finds, on each selected sheet (all sheets when `sheet` is None), every row whose cells right of column A include at least 3 consecutive years and whose last year cell is the maximum; inserts one column right of the last year column on every row (shifting later cells, merged ranges and the dimension), writes heading `last+1` in the same type (number or shared string) and copies each row's last-year cell (value × factor, same style) into the new column. Footnote rows below the table keep their text.
- Package tests import it with `sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "_tools"))`.

- [ ] **Step 1: Failing tests:** on a real archived workbook (`docs/Raw Data/Health/geostat-health-annual/official/Main-characteristics-of-public-health.xlsx`): heading gains 2026; each served row's 2026 cell equals its 2025 cell; a cell that was right of the table moves one column right; the result opens with `zipfile` and has the same sheet list.
- [ ] **Step 2: Run** `python3 -I -m unittest discover -s "docs/Raw Data/_tools"` — FAIL.
- [ ] **Step 3: Implement** with `zipfile` + `xml.etree.ElementTree` (namespaces preserved), standard library only.
- [ ] **Step 4: Run** — PASS. **Step 5: Commit** `test(data): helper that adds a year column to an archived workbook`.

### Tasks 3–15: one task per topic (same shape)

Order (the first is done by the lead as the pilot; its commits are the worked example for the rest):
3 crime (pilot) · 4 health · 5 demography · 6 education · 7 science-culture · 8 environment · 9 transport · 10 social-protection · 11 internet · 12 unemployment + labour detail · 13 wages · 14 poverty · 15 household-income.

Health and demography release together (health deaths are checked against Population deaths).
Social-protection's GDP file waits for the economy group; its population file comes from task 5.

**Files (per topic `<t>`):** `docs/Raw Data/<Hub>/<package>/prepare.py` (+ its `test_validation.py`, README, generated outputs), `apps/web/lib/data/<t>/{prepare*.ts,types.ts,validation.ts}`, `apps/web/tests/data/<t>/*.test.ts` and any other test that pins the topic's latest year (find with `git grep` of the latest year next to the topic's ids), `apps/web/lib/methodology/sourceInventory.ts` if it names a vintage folder, `docs/data-methodology/<t>*.md`.

**Interfaces:**
- Consumes: Task 1 CLI; Task 2 `add_year_column`; `keepReviewedAt` from the economy thread (`apps/web/lib/data/importChanges/`); `npm run data:change-report -- --base origin/main` from the parent thread.
- Produces: nothing used by other topic tasks.

- [ ] **Step 1: Inventory.** List every hard-coded last year, year range, row/observation count, `REVIEWED_AT`/`RETRIEVED_AT` date and scope text in the topic's Python, TypeScript and tests. Mark each: *coverage* (must derive), *history* (a known past value or a fixed first year — keep), *closed series* (keep explicit end).
- [ ] **Step 2: Failing extra-year test (Python).** In `test_validation.py`: `test_one_more_year_is_served_without_code_changes` — copy the package to a temp dir, replace each served `.xlsx` with `add_year_column(...)` (for `.xls`, patch the package's cell reader to return the extra column), run the package's build, assert every series whose last year was Y now has Y+1 with value equal to its Y value, and the observation count grew by exactly that number of series. Also `test_a_shorter_file_stops` (drop the last year → error mentioning "earlier than"). Run: FAIL.
- [ ] **Step 3: Year-proof `prepare.py`.** Last year from the sheet heading; first years kept; counts and coverage computed and written to `validation-report.json`; `RETRIEVED_AT` and scope text from the manifest and the years read; never-shrink check against the committed `data/imports` CSV. Run the package tests: PASS.
- [ ] **Step 4: Year-proof the TypeScript promoter.** Literal counts → the package report's counts; coverage checks (`expected*Keys`) → from the package report/coverage; year bounds inside cross-checks → the years present; `lastReviewedAt` via `keepReviewedAt` against the committed CSV, report `reviewedAt` = newest row date. Add a vitest `"a package with one more year promotes without code changes"` (temp root holding the Step 2 package output; promoter in write mode; new year present; unchanged rows keep their dates; new rows carry the injected `today`).
- [ ] **Step 5: Proof (a).** Run the package build and `npm run data:prepare-<t>` on the current archive; `git diff --exit-code -- data/imports data/reports "docs/Raw Data/<Hub>"` must be empty. Run the topic's vitest files: PASS. Commit `refactor(<t>): read covered years from the official files`.
- [ ] **Step 6: Catch-up (topics with changed files only).** `npm run data:apply-source-updates -- --report /tmp/check/report.json --dataset <t>`; re-run the package build and the promoter **without code edits** (if an edit is needed, it is a layout change: fix it in the reader as a separate commit `fix(<t>): …` and say why); `npm run data:change-report -- --base origin/main --out /mnt/project-files/data-auto-update/group-a-society/changes-<t>.md`; a removed row or a >10% change is investigated and noted. Move tests that pin the latest year/value to the new data. Run the topic's vitest files and `npx vitest run tests/methodology`: PASS. Commit `data(<t>): <what Geostat added>`.
- [ ] **Step 7: Docs.** Add `## How this updates` to the topic's methodology doc: the register row (`data/methodology/update-schedule.csv`, dataset `<t>`), what the recipe derives from the file, and what still stops it. Commit with Step 6 or alone.

### Task 16: Group finish

- [ ] Update `docs/data-methodology/source-updates.md` (which society recipes are year-agnostic) and `data/methodology/update-schedule.csv` notes where a quirk was found.
- [ ] Build locally, screenshots of every page whose data changed (Georgian + English, desktop + phone for one page per topic) into `/mnt/project-files/data-auto-update/group-a-society/screens/`.
- [ ] Post change reports + screenshots to the owner with a decision card; after the OK: `npm run check`, `npm run build`, browser specs of the touched pages, push, PR, ask the coordinator for the release slot.
