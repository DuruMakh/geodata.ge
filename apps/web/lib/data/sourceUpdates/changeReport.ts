import { parse } from "csv-parse/sync";

/** One changed cell: which row (its key columns joined), which column, old and new text. */
export type ValueChange = { key: string; column: string; before: string; after: string; pct: number | null; flagged: boolean };
/** A text column (source, vintage, label, status) that changed: how many rows, and the first few as examples. */
export type DetailChange = { column: string; rows: number; examples: ValueChange[] };

export type FileChange = {
  file: string;
  status: "unchanged" | "changed" | "added_file" | "removed_file" | "uncomparable";
  addedRows: number;
  removedRows: number;
  removedKeys: string[];
  changedValues: ValueChange[];
  detailChanges: DetailChange[];
  addedPeriods: string[];
  addedColumns: string[];
  removedColumns: string[];
  rowsBefore: number;
  rowsAfter: number;
};

/**
 * The columns that say which row a line is: the series, period and dimensions (spec §5.4). Every other column is
 * compared, so a new source, vintage, label or figure shows as a change of the same row and never as a row removed
 * and another added. Each file in data/imports has a unique identity under this list (tested); a file without one
 * is reported as one that cannot be compared, which is a stop.
 */
const KEY_COLUMNS = new Set([
  "year", "period", "period_label", "effective_from", "break_id",
  "series_id", "indicator_id", "entity_id", "item_id", "category_id", "product_id", "group_id", "sector_id", "scope_id",
  "geography_id", "municipality_code", "region_id", "city_id", "area_id",
  "side", "measure", "frequency", "dimension", "sex", "age_group", "settlement", "citizenship_id", "flow", "family",
]);
/** Bookkeeping that moves without the data changing (spec §7: the review date is ignored). */
const IGNORED_COLUMNS = new Set(["last_reviewed_at", "source_cell", "source_cells", "source_locator", "source_number_format"]);
const PERIOD_COLUMNS = ["period", "year"];
const FLAG_SHARE = 0.1;
const EXAMPLES = 3;

type Table = { columns: string[]; rows: Record<string, string>[] };
const read = (text: string): Table => {
  const rows = parse(text, { bom: true, columns: true, skip_empty_lines: true, relax_column_count: false }) as Record<string, string>[];
  const columns = (parse(text, { bom: true, to_line: 1 }) as string[][])[0] ?? [];
  return { columns, rows };
};
const keyColumnsOf = (table: Table) => table.columns.filter((column) => KEY_COLUMNS.has(column));
const keyOf = (row: Record<string, string>, keyColumns: readonly string[]) => keyColumns.map((column) => row[column] ?? "").join(" · ");

function keyed(table: Table, keyColumns: string[]): Map<string, Record<string, string>> | null {
  const map = new Map<string, Record<string, string>>();
  for (const row of table.rows) {
    const key = keyOf(row, keyColumns);
    if (map.has(key)) return null;
    map.set(key, row);
  }
  return map;
}

const isNumber = (text: string) => text.trim() !== "" && Number.isFinite(Number(text));
/** A figure column holds only numbers or blanks, on both sides. */
const isFigureColumn = (column: string, ...tables: Table[]) =>
  tables.every((table) => table.rows.every((row) => (row[column] ?? "").trim() === "" || isNumber(row[column]!)));

function valueChange(key: string, column: string, before: string, after: string): ValueChange {
  if (!isNumber(before) || !isNumber(after)) return { key, column, before, after, pct: null, flagged: true };
  const a = Number(before);
  const b = Number(after);
  const pct = a === 0 ? null : Math.round(((b - a) / Math.abs(a)) * 1000) / 10;
  const flagged = Math.sign(a) !== Math.sign(b) || a === 0 || Math.abs(b - a) / Math.abs(a) > FLAG_SHARE;
  return { key, column, before, after, pct, flagged };
}

/** Compares one canonical CSV before and after a refresh, by row identity rather than by line. */
export function compareCsv(file: string, beforeText: string | null, afterText: string | null): FileChange {
  const empty = { addedRows: 0, removedRows: 0, removedKeys: [], changedValues: [], detailChanges: [], addedPeriods: [], addedColumns: [], removedColumns: [] };
  if (beforeText === null && afterText === null) throw new Error(`${file}: nothing to compare`);
  if (beforeText === null) return { file, status: "added_file", ...empty, rowsBefore: 0, rowsAfter: read(afterText!).rows.length };
  if (afterText === null) return { file, status: "removed_file", ...empty, rowsBefore: read(beforeText).rows.length, rowsAfter: 0 };

  const before = read(beforeText);
  const after = read(afterText);
  const counts = { rowsBefore: before.rows.length, rowsAfter: after.rows.length };
  const keyColumns = keyColumnsOf(before);
  const beforeRows = keyed(before, keyColumns);
  if (!keyColumns.length || !beforeRows) return { file, status: "uncomparable", ...empty, ...counts };
  // A file that comes back empty (no header at all) has lost every row.
  const afterRows = after.columns.length ? keyed(after, keyColumns) : new Map<string, Record<string, string>>();
  if (!afterRows || (after.columns.length && keyColumnsOf(after).join() !== keyColumns.join())) return { file, status: "uncomparable", ...empty, ...counts };

  const addedColumns = after.columns.length ? after.columns.filter((column) => !before.columns.includes(column)) : [];
  const removedColumns = after.columns.length ? before.columns.filter((column) => !after.columns.includes(column)) : [];
  const compared = before.columns.filter((column) => after.columns.includes(column) && !KEY_COLUMNS.has(column) && !IGNORED_COLUMNS.has(column));
  const added = [...afterRows.keys()].filter((key) => !beforeRows.has(key));
  const removedKeys = [...beforeRows.keys()].filter((key) => !afterRows.has(key));
  const changedValues: ValueChange[] = [];
  const detailChanges: DetailChange[] = [];
  for (const column of compared) {
    const figure = isFigureColumn(column, before, after);
    const detail: DetailChange = { column, rows: 0, examples: [] };
    for (const [key, row] of afterRows) {
      const old = beforeRows.get(key);
      if (!old || (old[column] ?? "") === (row[column] ?? "")) continue;
      const change = valueChange(key, column, old[column] ?? "", row[column] ?? "");
      if (figure) changedValues.push(change);
      else if (++detail.rows <= EXAMPLES) detail.examples.push(change);
    }
    if (detail.rows) detailChanges.push(detail);
  }
  changedValues.sort((x, y) => Math.abs(y.pct ?? Infinity) - Math.abs(x.pct ?? Infinity));
  const periodColumn = PERIOD_COLUMNS.find((column) => after.columns.includes(column));
  const addedPeriods = periodColumn ? [...new Set(added.map((key) => afterRows.get(key)![periodColumn]!))].sort() : [];
  const changed = added.length > 0 || removedKeys.length > 0 || changedValues.length > 0 || detailChanges.length > 0 || addedColumns.length > 0 || removedColumns.length > 0;
  return {
    file, status: changed ? "changed" : "unchanged", addedRows: added.length, removedRows: removedKeys.length, removedKeys,
    changedValues, detailChanges, addedPeriods, addedColumns, removedColumns, ...counts,
  };
}

/** A stop: an official row or file removed, or a file whose rows cannot be matched. Nothing is released until the cause is known. */
export const isStop = (change: FileChange) => change.status === "removed_file" || change.status === "uncomparable" || change.removedRows > 0;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const formatPct = (pct: number | null) => (pct === null ? "" : ` (${pct > 0 ? "+" : ""}${pct.toFixed(1)}%)`);

/** The plain-English change report: stops first, then each changed file with its revisions. */
export function renderChangeReport(changes: readonly FileChange[], title: string): string {
  const lines = [`# ${title}`, ""];
  const stops = changes.filter(isStop);
  if (stops.length) {
    lines.push("## STOP: official rows removed or not comparable", "", "Rows are never dropped silently. Find out why before anything is released.", "");
    for (const c of stops) {
      if (c.status === "removed_file") lines.push(`- ${c.file}: the whole file was removed (${plural(c.rowsBefore, "row")})`);
      else if (c.status === "uncomparable") lines.push(`- ${c.file}: cannot be compared row by row (two rows share an identity, or the identifying columns changed); ${c.rowsBefore} → ${c.rowsAfter} rows`);
      else lines.push(`- ${c.file}: ${plural(c.removedRows, "row")} removed: ${c.removedKeys.slice(0, 20).join("; ")}${c.removedRows > 20 ? `; … and ${c.removedRows - 20} more` : ""}`);
    }
    lines.push("");
  }
  const shown = changes.filter((c) => c.status === "added_file" || c.status === "changed");
  if (shown.length) lines.push("## Changes", "");
  for (const c of shown) {
    if (c.status === "added_file") { lines.push(`- ${c.file}: new file, ${plural(c.rowsAfter, "row")}`); continue; }
    const parts = [];
    if (c.addedRows) parts.push(`${plural(c.addedRows, "row")} added${c.addedPeriods.length ? ` (${c.addedPeriods.join(", ")})` : ""}`);
    if (c.changedValues.length) parts.push(`${plural(c.changedValues.length, "value")} revised`);
    if (c.removedRows) parts.push(`${plural(c.removedRows, "row")} removed`);
    if (c.addedColumns.length) parts.push(`new columns: ${c.addedColumns.join(", ")}`);
    if (c.removedColumns.length) parts.push(`columns dropped: ${c.removedColumns.join(", ")}`);
    lines.push(`- ${c.file}: ${parts.join(", ") || "details changed"}`);
    for (const v of c.changedValues.slice(0, 20)) lines.push(`  - ${v.key}: ${v.column} ${v.before || "(blank)"} → ${v.after || "(blank)"}${formatPct(v.pct)}${v.flagged ? " ⚠" : ""}`);
    if (c.changedValues.length > 20) lines.push(`  - … and ${c.changedValues.length - 20} more`);
    for (const d of c.detailChanges) {
      const examples = d.examples.map((v) => `${v.key}: ${v.before || "(blank)"} → ${v.after || "(blank)"}`).join("; ");
      lines.push(`  - ${d.column} changed on ${plural(d.rows, "row")} (${examples}${d.rows > d.examples.length ? "; …" : ""})`);
    }
  }
  if (!stops.length && !shown.length) lines.push("No change in what the site shows.");
  return `${lines.join("\n")}\n`;
}
