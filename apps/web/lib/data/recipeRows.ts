import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { keepReviewDates } from "./reviewDates";

/**
 * Steps every recipe that rewrites a reviewed CSV shares (automatic data updates, Phase 4): reading the CSV it is about
 * to replace, refusing to drop an official row, keeping review dates on unchanged rows, and naming the day the files
 * were retrieved. They guard integrity rules, so a recipe calls them instead of carrying its own copy.
 */

const ARCHIVE_DIRECTORY = "data/methodology/source-archives";

/** The committed CSV's text (BOM kept, as `keepReviewDates` expects), or null when it does not exist yet. */
export async function readPreviousCsv(repositoryRoot: string, relativePath: string): Promise<string | null> {
  return fs.readFile(path.join(repositoryRoot, relativePath), "utf8").catch(() => null);
}

const keyOf = (values: readonly unknown[]) => values.map(String).join("|");

/**
 * An official row never disappears from a CSV: a year, series or measure the new files no longer carry stops the run.
 * `rows` are the new rows in `headers` order; the key is the `keyColumns` of each. `approved` names the removals a
 * person approved (a recorded owner decision): a previous row whose `approved.keyColumns` values, joined with "|", are one of
 * `approved.keys` may go; by default none may.
 */
export function assertNoOfficialRowRemoved(
  previousCsv: string | null,
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
  keyColumns: readonly string[],
  what: string,
  approved: { keyColumns: readonly string[]; keys: ReadonlySet<string> } = { keyColumns: [], keys: new Set() },
): void {
  if (previousCsv === null) return;
  const indexes = keyColumns.map((column) => {
    const index = headers.indexOf(column);
    if (index < 0) throw new Error(`${what}: unknown key column ${column}`);
    return index;
  });
  const present = new Set(rows.map((row) => keyOf(indexes.map((index) => row[index]))));
  const dropped = (parse(previousCsv, { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[])
    .filter((row) => !present.has(keyOf(keyColumns.map((column) => row[column]))) && !approved.keys.has(keyOf(approved.keyColumns.map((column) => row[column]))));
  if (dropped.length) {
    throw new Error(`${what} no longer carry ${dropped.length} published observation(s), first ${keyColumns.map((column) => dropped[0]![column]).join(" ")}; no official row is removed`);
  }
}

/**
 * Review dates move only with the data. `rows` already carry the date this run stamps (`reviewDateToday()` or a per-row
 * date) in `last_reviewed_at`; an unchanged row gets back its date from `previousCsv`. Returns the rows, the date of
 * each (same order) and the latest date among them, the report's `reviewedAt`.
 */
export function stampReviewDates<T extends readonly unknown[]>(
  previousCsv: string | null,
  headers: readonly string[],
  rows: readonly T[],
  keyColumns: readonly string[],
): { rows: T[]; dates: string[]; reviewedAt: string } {
  const column = headers.indexOf("last_reviewed_at");
  if (column < 0) throw new Error("stampReviewDates needs a last_reviewed_at column");
  const kept = keepReviewDates(previousCsv, headers, rows as unknown as readonly (string | number | boolean | null)[][], { keyColumns }) as unknown as T[];
  const dates = kept.map((row) => String(row[column]));
  return { rows: kept, dates, reviewedAt: dates.reduce((latest, date) => (date > latest ? date : latest), "") };
}

/**
 * The latest `retrieved_at` of the given archived files, read from the topic's source-archives rows (any CSV under
 * data/methodology/source-archives). Stops when a file has no row or its row has no date.
 */
export async function capturedOnFromArchive(repositoryRoot: string, repositorySourcePaths: readonly string[]): Promise<string> {
  const directory = path.join(repositoryRoot, ARCHIVE_DIRECTORY);
  const dates = new Map<string, string>();
  for (const name of (await fs.readdir(directory)).filter((file) => file.endsWith(".csv")).sort()) {
    const rows = parse(await fs.readFile(path.join(directory, name), "utf8"), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
    for (const row of rows) if (row.repository_source_path && row.retrieved_at) dates.set(row.repository_source_path, row.retrieved_at);
  }
  const missing = repositorySourcePaths.find((file) => !dates.has(file));
  if (missing !== undefined) throw new Error(`Every source needs a source-archives row with its retrieval date (${missing})`);
  return repositorySourcePaths.map((file) => dates.get(file)!).sort().at(-1)!;
}

/** Years as runs for a stop message (`1995–2009, 2011–2025`), so a message names the years a table has. */
export function yearSpans(years: readonly (number | string)[]): string {
  const sorted = [...new Set(years.map(Number))].sort((a, b) => a - b), spans: string[] = [];
  for (let start = 0, end = 0; start < sorted.length; start = end + 1) {
    for (end = start; sorted[end + 1] === sorted[end]! + 1;) end += 1;
    spans.push(start === end ? String(sorted[start]) : `${sorted[start]}–${sorted[end]}`);
  }
  return spans.join(", ") || "no years";
}
