# Daily update run (Phase 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything the daily scheduled session needs to pick up a publisher's release and offer it to the owner: a change report over `data/imports`, and written run steps.

**Architecture:** A TypeScript change-report module beside the checker (`apps/web/lib/data/sourceUpdates/changeReport.ts`) compares each `data/imports/*.csv` in the working tree with its version at a git ref. A CLI writes the plain-English report and exits non-zero when an official row was removed. The run itself is a scheduled session following a runbook section in `docs/data-methodology/source-updates.md`; the scheduled task is created by the "Data updates" thread after this lands.

**Tech Stack:** TypeScript, vitest, tsx, git.

**Spec:** `docs/superpowers/specs/2026-12-09-automatic-data-updates-design.md` (§5.3, §5.4)

## Global Constraints

- Read-only over the network: the change report reads local files and `git show` only.
- Removed official rows are a stop (exit code 1). Revisions are allowed but always listed, largest first; flag over 10% or sign flip.
- `last_reviewed_at` and cell-locator columns are ignored when comparing (spec §7: "the review-date column is ignored").
- Owner-facing text is plain English.

## Review Focus

- A CSV with duplicate keys (no clean key): report row counts only, never a false "changed".
- A new CSV file (not at the base ref) or a deleted CSV file: listed, deletion is a stop.
- Non-numeric values (blank, "not_published") changing: reported as changed without a percentage.
- BOM and CRLF differences alone: no change.
- Periods in `year` or `period` columns summarised as "added 2026-10, 2026-11".

---

### Task 1: Change report module

**Files:** Create `apps/web/lib/data/sourceUpdates/changeReport.ts`; Test `apps/web/tests/data/sourceUpdates/changeReport.test.ts`.

**Interfaces — Produces:**
- `compareCsv(file: string, before: string | null, after: string | null): FileChange`
- `type FileChange = { file; status: "unchanged" | "changed" | "added_file" | "removed_file" | "unkeyed"; addedRows; removedRows; changedValues: ValueChange[]; addedPeriods: string[]; rowsBefore; rowsAfter }`
- `type ValueChange = { key: string; column: string; before: string; after: string; pct: number | null; flagged: boolean }`
- `renderChangeReport(changes: FileChange[], title: string): string`

Key = every column except value columns (`value`, `amount_gel`, `published_value`, `value_usd`, `index_100`, `source_value`, and any column ending `_gel`) and ignored columns (`last_reviewed_at`, `source_cell`, `source_cells`, `source_locator`, `source_number_format`).

Tests: identical rows with only `last_reviewed_at` changed → unchanged; added periods listed; a value change with pct and the 10% flag; sign flip flagged; removed row counted; duplicate keys → `unkeyed` with counts; BOM/CRLF ignored; file deleted → `removed_file`.

### Task 2: CLI `npm run data:change-report -- --base <ref> [--out <file>]`

**Files:** Create `apps/web/scripts/change-report.ts`; modify `apps/web/package.json`; Test `apps/web/tests/data/sourceUpdates/changeReportCli.test.ts`.

Lists `data/imports/*.csv` in the working tree and at `<ref>` (`git ls-tree`), compares each, prints the markdown (or writes `--out`), exits 1 when any file has removed rows or was removed.

### Task 3: Runbook

**Files:** Modify `docs/data-methodology/source-updates.md` (new "Daily run" section: the 8 steps of spec §5.3, with the commands), `docs/data-methodology/inflation-cpi-national.md` and `docs/deployment.md` where they say there is no automated fetch, schedule or notification.
