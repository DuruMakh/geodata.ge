# Source update checker (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Write down how and when every dataset updates (the update register) and build a read-only checker that reports, for every archived official file, whether its publisher now serves a different version.

**Architecture:** A CSV register (`data/methodology/update-schedule.csv`, one row per methodology dataset) is validated inside `data:validate`. A pure TypeScript library under `apps/web/lib/data/sourceUpdates/` parses Geostat category pages and the Geostat calendar and classifies each archived source against what the publisher serves now, with the network behind an injected `fetch`-shaped function so tests run on fixtures. A CLI (`npm run data:check-sources -- --out <dir>`) writes `report.json` and a plain-English `report.md`. Nothing in this phase changes site data.

**Tech Stack:** TypeScript (strict), tsx, vitest, csv-parse, zod, Node 22 global `fetch`.

**Spec:** `docs/superpowers/specs/2026-12-09-automatic-data-updates-design.md` (sections 5.1, 5.2, 6 Phase 1).

## Global Constraints

- The checker is read-only: it writes only under the `--out` directory, never to `data/`, `docs/Raw Data/` or anything tracked.
- Politeness: one request at a time per host, at least 1,000 ms between requests to the same host, 30 s timeout, at most one retry, `User-Agent: fiscal.ge-source-checker/1.0 (+https://fiscal.ge/about)`. No personal data in requests. Never fetch `device_browser` sources from the cloud.
- Cloud proxy: Node's `fetch` honours `HTTPS_PROXY` only with `NODE_USE_ENV_PROXY=1` (Node ≥ 22.21). The npm script must not depend on a POSIX-only env prefix (the owner's machine is Windows): set it from the CLI by re-checking in code, see Task 4.
- Register dataset ids are exactly `LIVE_METHODOLOGY_IDS` from `apps/web/lib/methodology/types.ts` (30 ids). Reuse `loadReviewedSourceManifest` from `apps/web/lib/methodology/sourceManifest.ts` to read archived sources; do not write a second CSV reader for them.
- Status words, exactly: `unchanged`, `changed`, `not_listed`, `unreachable`, `needs_device`, `not_checked` (per file); dataset summary `new`, `quiet`, `attention`, `waiting_on_device`.
- English for code, docs and reports. Plain language in `report.md` (the owner is not a developer).

## Review Focus

1. A Geostat category page that lists the same file name twice (e.g. a Georgian and an English table with identical names, or an old and new upload) — expect the checker to pick the link whose file name matches exactly and, if still ambiguous, report `not_listed` with "ambiguous" detail rather than guess.
2. File names that differ only in case, URL-encoding (`%3D` vs `=`, `%28` vs `(`), or the `www.` host prefix — expect them to match.
3. A publisher answering 200 with an HTML error page instead of the file (Geostat does this for missing media) — expect `unreachable`, not `changed`.
4. A source whose archived URL is not a downloadable file (archived `.html` pages, `web.archive.org`, empty URL, `matsne.gov.ge`) — expect `not_checked` with a reason, never a fetch.
5. One host timing out for every request — expect each of its files `unreachable` and the run to finish with the rest of the report, not hang or abort.

---

### Task 1: Update register and its validation

**Files:**
- Create: `data/methodology/update-schedule.csv`
- Create: `apps/web/lib/data/sourceUpdates/register.ts`
- Create: `apps/web/scripts/check-update-register.ts`
- Modify: `apps/web/package.json` (add `"data:check-update-register": "tsx scripts/check-update-register.ts"`)
- Modify: `apps/web/scripts/validate-all.ts` (append `"data:check-update-register"` to `DATA_VALIDATE_CHECKS`)
- Test: `apps/web/tests/data/sourceUpdates/register.test.ts`

**Interfaces:**
- Produces:
  - `type UpdateRegisterRow = { dataset_id: MethodologyDatasetId; topic_en: string; topic_ka: string; publisher: "geostat" | "nbg" | "mof" | "treasury" | "pension_agency" | "ssa" | "imf" | "world_bank" | "mixed"; frequency: "monthly" | "quarterly" | "annual" | "irregular" | "closed"; site_granularity: "annual" | "monthly"; usual_release: string; calendar_match: string[]; discovery: "geostat_category" | "stable_url" | "device_browser" | "manual"; category_pages: string[]; recipe: string[]; handling: "auto_prepare" | "notify_only"; notes: string }` — `calendar_match`, `category_pages`, `recipe` are `;`-separated in the CSV.
  - `readUpdateRegister(repositoryRoot: string): Promise<UpdateRegisterRow[]>`
  - `validateUpdateRegister(rows: readonly UpdateRegisterRow[], npmScripts: Readonly<Record<string, string>>): void` — throws with every problem listed.

- [ ] **Step 1: Write the failing tests** in `register.test.ts`:
  - `"has exactly one row per live methodology dataset"`: `readUpdateRegister(repoRoot)` ids sorted equal `[...LIVE_METHODOLOGY_IDS].sort()`.
  - `"every recipe is an npm script"`: validation passes on the real file with the real `package.json` scripts.
  - `"rejects an unknown recipe"`: a row with `recipe: ["data:prepare-nope"]` → throws `/data:prepare-nope/`.
  - `"geostat_category rows need at least one category page"`: row with `discovery: "geostat_category", category_pages: []` → throws `/category page/`.
  - `"category pages must be geostat category URLs"`: `"https://example.com/x"` → throws; `"https://www.geostat.ge/en/modules/categories/326"` passes.
  - `"notify_only for budget datasets"`: rows `expenditure`, `revenue`, `municipalities`, `debt` in the real file have `handling === "notify_only"`.
- [ ] **Step 2: Run** `cd apps/web && npx vitest run tests/data/sourceUpdates/register.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement `register.ts`** with a zod row schema (pattern from `lib/methodology/sourceManifest.ts`), CSV read with `csv-parse/sync` (`bom: true, columns: true, skip_empty_lines: true, trim: true`). Category page rule: `^https://www\.geostat\.ge/(en|ka)/modules/categories/\d+(/[^\s]*)?$`.
- [ ] **Step 4: Fill `update-schedule.csv`** (UTF-8 with BOM, like the source-archive CSVs) — 30 rows, values from spec Appendix A and the Geostat calendar copy at `/mnt/project-files/data-auto-update/geostat-calendar-2026.tsv`. For each Geostat dataset, find the category page(s) that list its archived files: start from the archived `.html` page rows in `data/methodology/source-archives/<id>.csv`, then the Geostat menu; confirm with `curl -sL <page> | grep -o 'media/[0-9]*/[^"]*'` that the archived `official_filename`s appear. `handling = notify_only` for `expenditure`, `revenue`, `municipalities`, `debt`, `tax-breaks-refunds`; `discovery = device_browser` only where every file is on a blocked host (none of the 30 is wholly blocked; `social-protection` stays `geostat_category` + per-file `needs_device` from Task 3). `recipe` = the `data:prepare-*` script(s) that rewrite that dataset's CSVs.
- [ ] **Step 5: Implement `scripts/check-update-register.ts`** exporting `main(args)` (pattern: `scripts/prepare-business.ts`, `runAsCli`), reading `package.json` scripts and calling the two functions; print `{"status":"passed","scope":"update_register"}`. Wire it into `package.json` and `DATA_VALIDATE_CHECKS`.
- [ ] **Step 6: Run** the test file and `npx tsx scripts/check-update-register.ts` — expect PASS and the JSON line.
- [ ] **Step 7: Commit** `feat(data): update register for every dataset`.

### Task 2: Geostat page and calendar parsing

**Files:**
- Create: `apps/web/lib/data/sourceUpdates/geostat.ts`
- Create: `apps/web/tests/fixtures/source-updates/geostat-category-326.html`, `geostat-calendar-2026.html` (trimmed copies of the live pages saved 2026-12-09; keep only what the tests need plus one duplicate-name link)
- Test: `apps/web/tests/data/sourceUpdates/geostat.test.ts`

**Interfaces:**
- Produces:
  - `normalizeFileName(urlOrName: string): string` — last path segment, URL-decoded, lower-cased.
  - `geostatMediaId(url: string): number | null` — the `<id>` in `/media/<id>/`.
  - `listGeostatFiles(html: string, pageUrl: string): Map<string, string[]>` — normalized file name → absolute `https://www.geostat.ge/media/<id>/<name>` URLs in page order.
  - `type CalendarEntry = { date: string /* YYYY-MM-DD */; title: string }`
  - `parseGeostatCalendar(html: string, year: number): CalendarEntry[]`
  - `releasesNear(entries: readonly CalendarEntry[], prefixes: readonly string[], today: string, daysBack: number, daysAhead: number): CalendarEntry[]` — prefix match on title, case-insensitive.

- [ ] **Step 1: Write the failing tests:**
  - `listGeostatFiles` on the category fixture → key `"0502en0101_turnover.xlsx"` maps to `["https://www.geostat.ge/media/84658/0502EN0101_Turnover.xlsx"]`; relative `media/...` and `https://geostat.ge/media/...` hrefs both become `https://www.geostat.ge/...`.
  - `normalizeFileName("https://geostat.ge/media/84609/consumer-price-index-2010%3D100.xlsx") === "consumer-price-index-2010=100.xlsx"` and equals `normalizeFileName("consumer-price-index-2010=100.xlsx")` (Review Focus 2).
  - Duplicate name in fixture → array of 2 URLs (Review Focus 1 input).
  - `geostatMediaId("https://geostat.ge/media/83082/x.xlsx") === 83082`; non-media URL → `null`.
  - `parseGeostatCalendar(fixture, 2026)` contains `{ date: "2026-01-05", title: "Consumer Price Index (December, 2025)" }` and has 425 entries.
  - `releasesNear(entries, ["Consumer Price Index"], "2026-12-09", 14, 30)` returns the December 2026 CPI entry (or `[]` if the 2026 page has no December CPI row — assert against the fixture) and never `Harmonised Index of Consumer Prices`.
- [ ] **Step 2: Run** `npx vitest run tests/data/sourceUpdates/geostat.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** with regexes over the HTML (no new dependency). Calendar structure: `<h4 …>Month</h4>` headers followed by rows `<td id='date' …>DD</td><td …>Title</td>`; HTML-unescape titles.
- [ ] **Step 4: Run** the tests — expect PASS.
- [ ] **Step 5: Commit** `feat(data): parse Geostat category pages and release calendar`.

### Task 3: Classify every archived source

**Files:**
- Create: `apps/web/lib/data/sourceUpdates/checkSources.ts`
- Test: `apps/web/tests/data/sourceUpdates/checkSources.test.ts`

**Interfaces:**
- Consumes: `UpdateRegisterRow` (Task 1), `listGeostatFiles`, `normalizeFileName`, `geostatMediaId`, `releasesNear`, `CalendarEntry` (Task 2), `ValidatedSourceManifestRow` from `lib/methodology/sourceManifest.ts`.
- Produces:
  - `type Fetcher = (url: string, init?: { method?: "GET" | "HEAD"; headers?: Record<string, string> }) => Promise<{ status: number; headers: Headers; bytes(): Promise<Uint8Array> }>`
  - `type FileStatus = "unchanged" | "changed" | "not_listed" | "unreachable" | "needs_device" | "not_checked"`
  - `type FileCheck = { dataset_id: string; source_id: string; official_filename: string; archived_url: string; current_url: string | null; status: FileStatus; detail: string; new_sha256?: string; new_byte_size?: number }`
  - `type DatasetSummary = "new" | "quiet" | "attention" | "waiting_on_device"`
  - `type SourceCheckReport = { checked_at: string; datasets: { dataset_id: string; topic_en: string; summary: DatasetSummary; files: FileCheck[]; releases: CalendarEntry[] }[] }`
  - `checkSources(input: { register: readonly UpdateRegisterRow[]; archives: ReadonlyMap<string, readonly ValidatedSourceManifestRow[]>; calendar: readonly CalendarEntry[]; fetcher: Fetcher; today: string; delayMs?: number }): Promise<SourceCheckReport>`
  - `politeFetcher(base: typeof fetch, options: { minGapMs: number; timeoutMs: number }): Fetcher` — serialises per host, waits `minGapMs` between requests to one host, aborts at `timeoutMs`, one retry on network error or 5xx.

Classification rules (the only non-obvious algorithm):
- Host `ssa.moh.gov.ge` or `moh.gov.ge` → `needs_device`, no fetch.
- Archived URL empty, not http(s), ends in `.html`/`.htm`, or host `web.archive.org` / `matsne.gov.ge` → `not_checked` with that reason (Review Focus 4).
- Geostat `/media/` URL: look up `normalizeFileName(official_filename)` across the dataset's fetched category pages (each page fetched once per run). Not found → `not_listed`; found more than one distinct media id → `not_listed`, detail `"ambiguous: <ids>"`. Same media id as archived → `unchanged` with no download. Different id → download; response not 2xx, or body starting with `<` / `<!DOCTYPE` (HTML) → `unreachable` (Review Focus 3); sha256 equal to archived → `unchanged` (detail `"re-uploaded, same bytes"`), else `changed` with `new_sha256`, `new_byte_size`.
- Any other http(s) URL (NBG, MoF, treasury, pensions.ge, World Bank, IMF): GET, hash, compare as above.
- Dataset summary: any `changed` → `new`; else any `not_listed`/`unreachable` → `attention`; else any `needs_device` → `waiting_on_device`; else `quiet`.

- [ ] **Step 1: Write the failing tests** with an in-memory `Fetcher` mapping URL → response:
  - same media id → `unchanged`, and the fake records no download of the file URL.
  - new media id, different bytes → `changed` with the right `new_sha256`; dataset summary `new`.
  - new media id, identical bytes → `unchanged`, detail contains `same bytes`.
  - new media id, body `"<!DOCTYPE html>…"` with status 200 → `unreachable`.
  - name missing from page → `not_listed`; two ids → `not_listed` with `ambiguous`.
  - `ssa.moh.gov.ge` source → `needs_device` and the fake receives zero requests for that host.
  - archived `.html` page and `web.archive.org` URL → `not_checked`.
  - stable NBG URL with changed bytes → `changed`.
  - a host whose every request rejects (timeout) → its files `unreachable`, other datasets still reported (Review Focus 5).
  - `politeFetcher`: two calls to one host with `minGapMs: 50` start ≥ 50 ms apart (use fake timers); calls to two hosts are not delayed by each other.
- [ ] **Step 2: Run** `npx vitest run tests/data/sourceUpdates/checkSources.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** `checkSources` and `politeFetcher` (sha256 via `node:crypto`).
- [ ] **Step 4: Run** the tests — expect PASS.
- [ ] **Step 5: Commit** `feat(data): classify archived sources against what publishers serve now`.

### Task 4: Report and CLI

**Files:**
- Create: `apps/web/lib/data/sourceUpdates/report.ts`
- Create: `apps/web/scripts/check-source-updates.ts`
- Modify: `apps/web/package.json` (add `"data:check-sources": "tsx scripts/check-source-updates.ts"`)
- Create: `docs/data-methodology/source-updates.md`
- Test: `apps/web/tests/data/sourceUpdates/report.test.ts`

**Interfaces:**
- Consumes: `SourceCheckReport`, `checkSources`, `politeFetcher`, `readUpdateRegister`, `loadReviewedSourceManifest`, `parseGeostatCalendar`.
- Produces: `renderReportMarkdown(report: SourceCheckReport): string`; CLI `main(args)` accepting `--out <dir>` (required) and repeatable `--dataset <id>`.

- [ ] **Step 1: Write the failing tests** for `renderReportMarkdown` on a hand-built report: first line `# Official sources check — <checked_at date>`; a "New data" section listing `new` datasets first with each changed file name; then "Needs attention", "Waiting for the owner's computer", then "Announced but not seen yet" (a `quiet` dataset whose `releases` include a date in the last 14 days on or before `checked_at`, listed with that date and title), and one closing line `N datasets quiet.`; no section heading when its list is empty.
- [ ] **Step 2: Run** `npx vitest run tests/data/sourceUpdates/report.test.ts` — expect FAIL.
- [ ] **Step 3: Implement `report.ts`** and the CLI: read register and all 30 archives, fetch the Geostat calendar (`https://www.geostat.ge/en/calendar`) through the polite fetcher (a failed calendar fetch → empty calendar and a warning line in the report, not an abort), run `checkSources`, write `report.json` (2-space JSON) and `report.md` into `--out`, print the markdown's summary counts. Proxy: if `HTTPS_PROXY` is set and `process.env.NODE_USE_ENV_PROXY !== "1"`, re-spawn the same command once with `NODE_USE_ENV_PROXY=1` via `child_process.spawnSync(process.execPath, process.execArgv.concat(process.argv.slice(1)), { stdio: "inherit", env: { ...process.env, NODE_USE_ENV_PROXY: "1" } })` and exit with its code.
- [ ] **Step 4: Write `docs/data-methodology/source-updates.md`**: what the register is, the column meanings (copy the spec 5.1 table), how to run the checker, what each status means in plain words, and that no data is changed by it.
- [ ] **Step 5: Run** the tests, then `npm run typecheck` and `npm run lint` — expect PASS.
- [ ] **Step 6: Commit** `feat(data): source update checker CLI and plain-English report`.

### Task 5: First full run (the "what is out of date" list)

**Files:**
- Output only: `/mnt/project-files/data-auto-update/first-check/report.json`, `report.md`

- [ ] **Step 1: Run** `cd apps/web && npm run data:check-sources -- --out /tmp/source-check` (expect a few minutes: polite 1 s gaps).
- [ ] **Step 2: Verify against known facts:** `inflation` is `new` (Geostat CPI files re-uploaded with October/November 2026); `money` is `new` (NBG files modified 25 November 2026); `social-protection` SSA files are `needs_device`; every dataset has a summary; no file is `not_listed` because of a wrong category page in the register (fix register rows and re-run only those datasets with `--dataset` until true).
- [ ] **Step 3: Copy** both files to `/mnt/project-files/data-auto-update/first-check/` (wait ~10 s, re-read to confirm the network mount has them).
- [ ] **Step 4: Show the owner** the report and wait for their go before the done-check (`npm run check`, `npm run build`), any push or PR — project rule "review before pushing".
- [ ] **Step 5: Commit** any register fixes `fix(data): register category pages confirmed by the first full check`.
