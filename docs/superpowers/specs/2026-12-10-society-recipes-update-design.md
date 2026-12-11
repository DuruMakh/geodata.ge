# Phase 4 (a): Geostat society topics — catch-up and recipes that need no hand edits

Date: 2026-12-10. Parent design: `2026-12-09-automatic-data-updates-design.md` (§5.5, §6 phase 4), approved by the
owner on 2026-12-09; phase 4 approved 2026-12-10 09:29 Tbilisi ("Yes continue"). Brief:
`/mnt/project-files/data-auto-update/phase4-brief.md`.

## Intent

When Geostat publishes a new year for a society topic, the daily update run (phase 3) must be able to download the
file and run the topic's recipe without anyone editing code. Today every recipe names its last year, its row count and
its review date in code, so each new year needs hand edits in Python, TypeScript and tests. This group also catches up
the society topics whose files Geostat has changed since October.

Topics (13): health, social-protection, education, science-culture, crime, environment, transport, demography,
unemployment (+ labour detail), wages, poverty, household-income, internet.

## Goals, non-goals, anti-goals

- Goal: for each topic, (a) a re-run on today's archived files gives byte-identical `data/imports` CSVs and reports;
  (b) a test fixture with one extra year runs through the recipe with no code change and the new year comes out.
- Goal: catch up the 8 topics with changed files on 2026-12-10 (health, social-protection, education, science-culture,
  crime, environment, transport, demography), with a change report per rewritten CSV.
- Goal: each topic's methodology doc gets a short "How this updates" section pointing to
  `data/methodology/update-schedule.csv`.
- Non-goal: new indicators, new pages, design changes, monthly data on yearly pages.
- Anti-goals: silently dropping an official row; a "year-agnostic" reader that would also accept a layout change it
  does not understand (a moved or renamed row must still stop the recipe); weakening any existing integrity check.

## Constraints

- Every existing check stays: sums to totals, every served value re-read from its cell, first year unchanged, no
  official row removed, cross-topic checks (for example health deaths equal Population deaths).
- Preliminary figures keep the status they have today; a year is added only when the recipe already adds it.
- Archive retention: only the latest version of a file in the working tree; public download paths do not change.
- Shared files (`update-schedule.csv`, `source-updates.md`, tests that pin latest years) are touched by all three
  groups; whoever merges second redoes those edits.
- Files owned by another group's topic (GDP `geostat_nominal_current.xlsx`, used by social-protection) are refreshed by
  that group; this group consumes them after they land on `main`.
- Review before push: screenshots to the owner and an OK before any push or PR; releases one at a time through the
  coordinator.

## Approaches

1. **Year-proof each recipe in place (chosen).** Keep each topic's Python package and TypeScript promoter; replace the
   hard-coded last year with the last year found in the sheet's year heading, derive expected counts and coverage from
   what was read (the package writes them into its validation report and the promoter checks against that), and take
   review dates from the shared keep-review-dates helper. Smallest change, keeps every reviewed rule where it is.
2. One generic config-driven reader for all Geostat society tables. Rejected: rewrites thirteen reviewed readers at
   once, high risk of silent differences, and the tables differ too much (regions, sexes, footnoted cells).
3. A script that bumps the year literals for each new release. Rejected: still code edits, just automated; breaks on
   the first table that adds a year at a different time from the others.

## Design (approach 1)

- **Covered years:** each served series keeps its fixed first year; its last year is the last year in the year heading
  of its sheet. A series whose sheet gains a year gains it; a series that stops early (closed series) keeps an explicit
  end year, as today. The reader still requires every expected row label to be found exactly once.
- **Counts and coverage:** expected keys are computed from the specs plus the years read; the package's
  `validation-report.json` records them, and the promoter compares against the package instead of literals.
- **Never shrink:** the recipe fails if a series' last year is earlier than in the committed CSV or a committed row is
  missing (the shared change report also stops on removed rows).
- **Review dates:** `last_reviewed_at` is kept for rows whose data did not change and set to the run date for new or
  changed rows (shared helper from the economy thread). A report's single `reviewedAt` becomes the newest row date.
- **Retrieval dates and scope text** in packages (`RETRIEVED_AT`, "2002-2025" in README/report text) come from the
  source manifest and the years read.
- **Extra-year proof:** a test builds a copy of a real archived workbook with one more year column (values copied from
  the last year) and checks that the recipe serves that year for every series that reached the old last year.
- **Catch-up order:** year-proof a topic first (proof (a) on today's file), then load the new files with the shared
  archive-refresh tool and run the unchanged recipe. The catch-up is then the real-life proof that no hand edits are
  needed. Tests that pin a latest year move with the data.
- **Shared tools:** change report (`npm run data:change-report`, built in the "Automate data updates" thread),
  keep-review-dates helper (economy thread), archive refresh from the checker's report (this thread:
  `npm run data:apply-source-updates`). Each is built once and reused by all three groups.
- **Release:** in a few batches of topics, each with a change report and screenshots of the affected pages, released in
  turn through the coordinator.

## Left to the builder

Per-topic details: which sheets carry which heading, which series are closed, how each existing test that pins a year
is rewritten (pin "the latest year in the data" instead of a literal where the test is about coverage; keep literals
where the test is about a known historical value).
