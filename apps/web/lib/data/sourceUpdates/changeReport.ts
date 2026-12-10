import { parse } from "csv-parse/sync";

/** One revised figure: which row (its key columns joined), which value column, old and new text. */
export type ValueChange = { key: string; column: string; before: string; after: string; pct: number | null; flagged: boolean };

export type FileChange = {
  file: string;
  status: "unchanged" | "changed" | "added_file" | "removed_file" | "unkeyed";
  addedRows: number;
  removedRows: number;
  changedValues: ValueChange[];
  addedPeriods: string[];
  rowsBefore: number;
  rowsAfter: number;
};

/** Figures: compared, never part of a row's identity. */
const VALUE_COLUMNS = new Set(["value", "amount_gel", "published_value", "value_usd", "index_100", "source_value"]);
/** A row's publication status changes with its figure (not published → published), so it is compared too. */
const STATUS_COLUMNS = new Set(["status", "value_status", "availability", "publication_status"]);
const isValueColumn = (column: string) => VALUE_COLUMNS.has(column) || STATUS_COLUMNS.has(column) || column.endsWith("_gel");
/** Bookkeeping that moves without the data changing (spec §7: the review date is ignored). */
const IGNORED_COLUMNS = new Set(["last_reviewed_at", "source_cell", "source_cells", "source_locator", "source_number_format"]);
const PERIOD_COLUMNS = ["period", "year"];
const FLAG_SHARE = 0.1;

type Table = { columns: string[]; rows: Record<string, string>[] };
const read = (text: string): Table => {
  const rows = parse(text, { bom: true, columns: true, skip_empty_lines: true, relax_column_count: false }) as Record<string, string>[];
  const columns = (parse(text, { bom: true, to_line: 1 }) as string[][])[0] ?? [];
  return { columns, rows };
};

function keyed(table: Table, keyColumns: string[]): Map<string, Record<string, string>> | null {
  const map = new Map<string, Record<string, string>>();
  for (const row of table.rows) {
    const key = keyColumns.map((column) => row[column] ?? "").join(" · ");
    if (map.has(key)) return null;
    map.set(key, row);
  }
  return map;
}

function valueChange(key: string, column: string, before: string, after: string): ValueChange {
  const a = Number(before);
  const b = Number(after);
  const numeric = before.trim() !== "" && after.trim() !== "" && Number.isFinite(a) && Number.isFinite(b);
  if (!numeric) return { key, column, before, after, pct: null, flagged: true };
  const pct = a === 0 ? null : Math.round(((b - a) / Math.abs(a)) * 1000) / 10;
  const flagged = Math.sign(a) !== Math.sign(b) || a === 0 || Math.abs(b - a) / Math.abs(a) > FLAG_SHARE;
  return { key, column, before, after, pct, flagged };
}

/** Compares one canonical CSV before and after a refresh, by row identity rather than by line. */
export function compareCsv(file: string, beforeText: string | null, afterText: string | null): FileChange {
  const empty = { addedRows: 0, removedRows: 0, changedValues: [], addedPeriods: [] };
  if (beforeText === null && afterText === null) throw new Error(`${file}: nothing to compare`);
  if (beforeText === null) return { file, status: "added_file", ...empty, rowsBefore: 0, rowsAfter: read(afterText!).rows.length };
  if (afterText === null) return { file, status: "removed_file", ...empty, rowsBefore: read(beforeText).rows.length, rowsAfter: 0 };

  const before = read(beforeText);
  const after = read(afterText);
  const columns = after.columns.filter((column) => !IGNORED_COLUMNS.has(column));
  const keyColumns = columns.filter((column) => !isValueColumn(column));
  const valueColumns = columns.filter(isValueColumn);
  const beforeRows = keyed(before, keyColumns);
  const afterRows = keyed(after, keyColumns);
  const counts = { rowsBefore: before.rows.length, rowsAfter: after.rows.length };
  if (!beforeRows || !afterRows || before.columns.join() !== after.columns.join()) {
    const same = before.columns.join() === after.columns.join() &&
      JSON.stringify(before.rows.map((row) => columns.map((c) => row[c]))) === JSON.stringify(after.rows.map((row) => columns.map((c) => row[c])));
    return { file, status: same ? "unchanged" : "unkeyed", ...empty, ...counts };
  }

  const added = [...afterRows.keys()].filter((key) => !beforeRows.has(key));
  const removed = [...beforeRows.keys()].filter((key) => !afterRows.has(key));
  const changedValues: ValueChange[] = [];
  for (const [key, row] of afterRows) {
    const old = beforeRows.get(key);
    if (!old) continue;
    for (const column of valueColumns) if ((old[column] ?? "") !== (row[column] ?? "")) changedValues.push(valueChange(key, column, old[column] ?? "", row[column] ?? ""));
  }
  changedValues.sort((x, y) => Math.abs(y.pct ?? Infinity) - Math.abs(x.pct ?? Infinity));
  const periodColumn = PERIOD_COLUMNS.find((column) => after.columns.includes(column));
  const addedPeriods = periodColumn ? [...new Set(added.map((key) => afterRows.get(key)![periodColumn]))].sort() : [];
  const changed = added.length > 0 || removed.length > 0 || changedValues.length > 0;
  return { file, status: changed ? "changed" : "unchanged", addedRows: added.length, removedRows: removed.length, changedValues, addedPeriods, ...counts };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const formatPct = (pct: number | null) => (pct === null ? "" : ` (${pct > 0 ? "+" : ""}${pct.toFixed(1)}%)`);

/** The plain-English change report: removals first (a stop), then each changed file with its revisions. */
export function renderChangeReport(changes: readonly FileChange[], title: string): string {
  const lines = [`# ${title}`, ""];
  const stops = changes.filter((c) => c.status === "removed_file" || c.removedRows > 0);
  if (stops.length) {
    lines.push("## STOP: official rows removed", "", "Rows are never dropped silently. Find out why before anything is released.", "");
    for (const c of stops) lines.push(c.status === "removed_file" ? `- ${c.file}: the whole file was removed (${plural(c.rowsBefore, "row")})` : `- ${c.file}: ${plural(c.removedRows, "row")} removed`);
    lines.push("");
  }
  const shown = changes.filter((c) => c.status !== "unchanged" && c.status !== "removed_file");
  if (shown.length) lines.push("## Changes", "");
  for (const c of shown) {
    if (c.status === "added_file") { lines.push(`- ${c.file}: new file, ${plural(c.rowsAfter, "row")}`); continue; }
    if (c.status === "unkeyed") { lines.push(`- ${c.file}: changed, compared as whole rows (${c.rowsBefore} → ${c.rowsAfter} rows); review the diff`); continue; }
    const parts = [];
    if (c.addedRows) parts.push(`${plural(c.addedRows, "row")} added${c.addedPeriods.length ? ` (${c.addedPeriods.join(", ")})` : ""}`);
    if (c.changedValues.length) parts.push(`${plural(c.changedValues.length, "value")} revised`);
    if (c.removedRows) parts.push(`${plural(c.removedRows, "row")} removed`);
    lines.push(`- ${c.file}: ${parts.join(", ")}`);
    for (const v of c.changedValues.slice(0, 20)) lines.push(`  - ${v.key}: ${v.column} ${v.before || "(blank)"} → ${v.after || "(blank)"}${formatPct(v.pct)}${v.flagged ? " ⚠" : ""}`);
    if (c.changedValues.length > 20) lines.push(`  - … and ${c.changedValues.length - 20} more`);
  }
  if (!stops.length && !shown.length) lines.push("No change in what the site shows.");
  return `${lines.join("\n")}\n`;
}
