import { parse } from "csv-parse/sync";

/**
 * Review dates that move only when the data moves (automatic data updates, Phase 4:
 * docs/superpowers/specs/2026-12-09-automatic-data-updates-design.md §5.5). A recipe stamps every row it writes
 * with today's review date; `keepReviewDates` then puts back the previous date on each row whose data is the same as
 * in the CSV it replaces, so a re-run on an unchanged official file writes the same bytes.
 */

const REVIEW_COLUMN = "last_reviewed_at";

/** Where a value was read, not what it is: a new year column can move every cell while no figure changes. */
const PROVENANCE = new Set([
  REVIEW_COLUMN, "source_id", "source_sheet", "source_cell", "source_cells", "source_locator", "source_refs",
  "source_number_format", "source_block", "source_workbook", "source_vintage", "vintage",
]);
/** Words and states that describe a row rather than name it. */
const DESCRIPTIVE = /(^|_)(label|labels|name|names|note|notes|reason|aliases|status|confidence)(_|$)|_(ka|en)$/;
/** Numeric columns that still name a row (a year, a code, a position). */
const NUMERIC_KEY = /^(year|period|month|months|reference_date|period_end|first_period|effective_from|effective_to|snapshot_date|code|line|page|level)$|_code$|_year$|sort/;
const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

type Cell = string | number | boolean | null;
type Row = Record<string, string>;

const text = (value: Cell | undefined) => (value === null || value === undefined ? "" : String(value));

/**
 * The columns that name a row: every column except provenance, labels and states, and measures (columns that hold a
 * number or nothing on every row, unless their name marks them as a year, code or position). Throws when the result
 * does not tell the rows apart; pass `keyColumns` to `keepReviewDates` then.
 */
export function inferKeyColumns(headers: readonly string[], rows: readonly Row[]): string[] {
  const key = headers.filter((column) =>
    !PROVENANCE.has(column) && !DESCRIPTIVE.test(column) &&
    (NUMERIC_KEY.test(column) || !rows.every((row) => (row[column] ?? "") === "" || NUMBER.test(row[column]!))));
  assertUnique(key, rows);
  return key;
}

function assertUnique(key: readonly string[], rows: readonly Row[]) {
  const seen = new Set<string>();
  for (const row of rows) {
    const id = key.map((column) => row[column] ?? "").join("\u0000");
    if (seen.has(id)) throw new Error(`The key (${key.join(", ")}) does not tell the rows apart; pass keyColumns`);
    seen.add(id);
  }
}

/** Equal data: same text, or two numbers of the same value ("100.50" and "100.5"). */
const same = (a: string, b: string) => a === b || (NUMBER.test(a) && NUMBER.test(b) && Number(a) === Number(b) && trimNumber(a) === trimNumber(b));
const trimNumber = (value: string) => value.includes(".") && !/[eE]/.test(value) ? value.replace(/0+$/, "").replace(/\.$/, "") : value;

/**
 * Returns `rows` with the `last_reviewed_at` cell of every unchanged row set back to its date in `previousCsv` (the
 * CSV the recipe is about to replace, or null when there is none). A row is unchanged when the previous CSV has a row
 * with the same key and every non-provenance cell is equal. Rows whose data changed, and new rows, keep the date the
 * recipe gave them, so a recipe can stamp different rows with different dates. Without a `last_reviewed_at` column
 * the rows are returned as they are.
 */
export function keepReviewDates<T extends readonly Cell[]>(
  previousCsv: string | null,
  headers: readonly string[],
  rows: readonly T[],
  options: { keyColumns?: readonly string[] } = {},
): T[] {
  const reviewIndex = headers.indexOf(REVIEW_COLUMN);
  if (previousCsv === null || reviewIndex < 0) return [...rows];
  const previous = parse(previousCsv, { columns: true, bom: true, skip_empty_lines: true }) as Row[];
  if (!previous.length) return [...rows];
  const previousHeaders = Object.keys(previous[0]!);
  const key = options.keyColumns ?? inferKeyColumns(previousHeaders, previous);
  if (options.keyColumns) assertUnique(key, previous);
  const id = (row: Row) => key.map((column) => row[column] ?? "").join("\u0000");
  const byKey = new Map(previous.map((row) => [id(row), row]));
  const compared = headers.filter((column) => !PROVENANCE.has(column));
  return rows.map((cells) => {
    const row: Row = Object.fromEntries(headers.map((column, index) => [column, text(cells[index])]));
    const before = byKey.get(id(row));
    if (!before || !before[REVIEW_COLUMN] || !compared.every((column) => column in before && same(before[column]!, row[column]!))) return cells;
    const kept = [...cells];
    kept[reviewIndex] = before[REVIEW_COLUMN]!;
    return kept as unknown as T;
  });
}

/**
 * Stops a recipe that would drop a row of the CSV it replaces (`previousCsv`, null on a first run): a recipe never
 * removes an official row, so a file that lost a year or a series (a stale download, a relabelled column) is stopped
 * here instead of quietly shortening a page. `what` names the dataset in the message.
 */
export function refuseRemovedRows(
  previousCsv: string | null,
  headers: readonly string[],
  rows: readonly (readonly Cell[])[],
  keyColumns: readonly string[],
  what: string,
): void {
  if (previousCsv === null) return;
  const previous = parse(previousCsv, { columns: true, bom: true, skip_empty_lines: true }) as Row[];
  const index = keyColumns.map((column) => headers.indexOf(column));
  const now = new Set(rows.map((cells) => index.map((i) => text(cells[i])).join("\u0000")));
  const missing = previous.map((row) => keyColumns.map((column) => row[column] ?? "").join("\u0000")).filter((id) => !now.has(id));
  if (missing.length) {
    throw new Error(`${what}: ${missing.length} row${missing.length === 1 ? "" : "s"} of the CSV being replaced ${missing.length === 1 ? "is" : "are"} missing (first: ${missing[0]!.split("\u0000").join(" ")}). A recipe never drops an official row; check the source file, or delete the CSV first if the removal is intended.`);
  }
}

/** Today's date in Tbilisi (YYYY-MM-DD), the review date of rows a recipe changes; `DATA_REVIEWED_AT` overrides it. */
export function reviewDateToday(now: Date = new Date()): string {
  const override = process.env.DATA_REVIEWED_AT;
  if (override) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(override)) throw new Error("DATA_REVIEWED_AT must be YYYY-MM-DD");
    return override;
  }
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tbilisi", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
