import { createHash } from "node:crypto";
import { globSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { LIVE_METHODOLOGY_IDS } from "../../methodology/types";
import { csvEscape } from "../csvEscape";
import { USER_AGENT, type Fetcher, type SourceCheckReport } from "./checkSources";
import { normalizeFileName } from "./geostat";

/**
 * Loads the files the source check found changed into the archive (automatic data updates, design §5.3 step 3):
 * writes each new file over its archived copy and updates, in place, every record that describes it — the
 * source-archives rows of every topic that archives it, the research packages' manifests, and the review date in
 * data/sources/source-documents.csv. CSV and JSON files keep their layout; only the touched values change.
 */

export type AppliedFile = { repository_source_path: string; datasets: string[]; old_sha256: string; new_sha256: string; url: string };

type Change = AppliedFile & { bytes: Uint8Array };

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const ARCHIVES = "data/methodology/source-archives";
const SOURCE_DOCUMENTS = "data/sources/source-documents.csv";

// ---- CSV records edited in place -------------------------------------------------------------------------------

type CsvField = { raw: string; value: string };
type CsvRecord = { fields: CsvField[]; end: string };

/** Splits a CSV text into records and fields, keeping each field's raw text and each record's line ending. */
function readCsv(text: string): { bom: string; records: CsvRecord[] } {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const records: CsvRecord[] = [];
  let fields: CsvField[] = [];
  let i = bom.length;
  while (i < text.length) {
    const start = i;
    let value = "";
    if (text[i] === '"') {
      i += 1;
      for (;;) {
        if (i >= text.length) throw new Error("Unterminated quoted CSV field");
        if (text[i] === '"' && text[i + 1] === '"') { value += '"'; i += 2; continue; }
        if (text[i] === '"') { i += 1; break; }
        value += text[i++];
      }
    } else {
      while (i < text.length && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") value += text[i++];
    }
    fields.push({ raw: text.slice(start, i), value });
    if (text[i] === ",") { i += 1; continue; }
    const end = text.startsWith("\r\n", i) ? "\r\n" : text[i] === "\n" ? "\n" : "";
    i += end.length;
    records.push({ fields, end });
    fields = [];
  }
  return { bom, records };
}

const writeCsv = (csv: { bom: string; records: CsvRecord[] }) => csv.bom + csv.records.map(r => r.fields.map(f => f.raw).join(",") + r.end).join("");

/** Sets a field, quoting it the way the file already quoted it. */
function setField(field: CsvField, value: string) {
  if (field.value === value) return;
  field.value = value;
  field.raw = field.raw.startsWith('"') ? `"${value.replaceAll('"', '""')}"` : csvEscape(value);
}

/** Calls `edit` with a getter/setter per data record; returns the new text, or null when nothing changed. */
function editCsv(text: string, edit: (get: (column: string) => string | undefined, set: (column: string, value: string) => void) => void): string | null {
  const csv = readCsv(text);
  const [header, ...rows] = csv.records;
  if (!header) return null;
  const columns = header.fields.map(f => f.value);
  for (const row of rows) {
    if (row.fields.length === 1 && row.fields[0].value === "") continue;
    edit(
      column => row.fields[columns.indexOf(column)]?.value,
      (column, value) => { const field = row.fields[columns.indexOf(column)]; if (field) setField(field, value); },
    );
  }
  const out = writeCsv(csv);
  return out === text ? null : out;
}

// ---- Values that follow the old value's format ------------------------------------------------------------------

const sameCase = (old: string, value: string) => (old === old.toUpperCase() ? value.toUpperCase() : value.toLowerCase());
const dateLike = (old: string, today: string, now: Date) =>
  /^\d{4}-\d{2}-\d{2}T/.test(old) ? `${now.toISOString().slice(0, 19)}Z` : /^\d{4}-\d{2}-\d{2}$/.test(old) ? today : old;
const URL_KEY = /url/i;
const SIZE_KEY = /^(bytes|byte_size|size|byteSize|size_bytes)$/;
const DATE_KEY = /^(retrieved_at|retrieved_utc|retrievedAt|retrieved_on|retrievedOn|downloaded_at|downloadedAt)$/;

/** Fields of one record (a manifest row or JSON object) that describe the file whose old hash it carries. */
function updatedValue(key: string, old: string, change: Change, oldUrl: string, today: string, now: Date): string | undefined {
  if (/^sha256$/i.test(key) && old.toLowerCase() === change.old_sha256) return sameCase(old, change.new_sha256);
  if (SIZE_KEY.test(key) && /^\d+$/.test(old)) return String(change.bytes.length);
  if (URL_KEY.test(key) && /^https?:\/\//.test(old) && normalizeFileName(old) === normalizeFileName(oldUrl)) return change.url;
  if (DATE_KEY.test(key)) return dateLike(old, today, now);
  return undefined;
}

// ---- JSON manifests edited as text -----------------------------------------------------------------------------

/** Start/end offsets of every JSON object in `text`, ignoring braces inside strings. */
function objectSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  const stack: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') { for (i += 1; i < text.length && text[i] !== '"'; i += 1) if (text[i] === "\\") i += 1; continue; }
    if (c === "{") stack.push(i);
    else if (c === "}") spans.push([stack.pop()!, i + 1]);
  }
  return spans;
}

function editJson(text: string, change: Change, oldUrl: string, today: string, now: Date): string | null {
  const shaAt = [...text.matchAll(/"([0-9a-fA-F]{64})"/g)].filter(m => m[1].toLowerCase() === change.old_sha256).map(m => m.index!);
  if (!shaAt.length) return null;
  const spans = objectSpans(text);
  const targets = [...new Set(shaAt.map(at => spans.filter(([s, e]) => s < at && at < e).sort((a, b) => (a[1] - a[0]) - (b[1] - b[0]))[0]).filter(Boolean))];
  let out = text;
  for (const [start, end] of targets.sort((a, b) => b[0] - a[0])) {
    const body = out.slice(start, end).replace(/"([A-Za-z_][A-Za-z0-9_]*)"(\s*:\s*)("([^"\\]*)"|\d+)/g, (whole, key: string, colon: string, raw: string, str: string | undefined) => {
      const next = updatedValue(key, str ?? raw, change, oldUrl, today, now);
      if (next === undefined) return whole;
      return `"${key}"${colon}${str === undefined ? next : JSON.stringify(next)}`;
    });
    out = out.slice(0, start) + body + out.slice(end);
  }
  return out === text ? null : out;
}

// ---- The run ---------------------------------------------------------------------------------------------------

export async function applySourceUpdates(input: {
  root: string;
  report: SourceCheckReport;
  datasets: readonly string[];
  fetcher: Fetcher;
  today: string;
  now?: Date;
}): Promise<AppliedFile[]> {
  const { root, today } = input;
  const now = input.now ?? new Date();
  const archiveTexts = new Map<string, string>();
  for (const id of LIVE_METHODOLOGY_IDS) {
    try { archiveTexts.set(id, await readFile(path.join(root, ARCHIVES, `${id}.csv`), "utf8")); } catch { /* a topic without archive rows */ }
  }
  // Which datasets archive each file, and under which official URL.
  const archivedBy = new Map<string, { datasets: Set<string>; url: string; sha: string }>();
  for (const [id, text] of archiveTexts) {
    editCsv(text, get => {
      const file = get("repository_source_path");
      if (!file) return;
      const entry = archivedBy.get(file) ?? { datasets: new Set<string>(), url: get("official_url_or_archive_url") ?? "", sha: (get("sha256") ?? "").toLowerCase() };
      entry.datasets.add(id);
      archivedBy.set(file, entry);
    });
  }
  const bySource = new Map<string, string>();
  for (const [id, text] of archiveTexts) editCsv(text, get => { if (get("source_id")) bySource.set(`${id}\u0000${get("source_id")}`, get("repository_source_path") ?? ""); });

  // Download and verify everything first, so a failure leaves the repository untouched.
  const changes = new Map<string, Change & { oldUrl: string }>();
  for (const dataset of input.report.datasets.filter(d => input.datasets.includes(d.dataset_id))) {
    for (const file of dataset.files.filter(f => f.status === "changed")) {
      const target = bySource.get(`${dataset.dataset_id}\u0000${file.source_id}`);
      if (!target) throw new Error(`${dataset.dataset_id}: ${file.source_id} is not in its source archive`);
      if (changes.has(target)) continue;
      const archived = archivedBy.get(target)!;
      const missing = [...archived.datasets].filter(id => !input.datasets.includes(id));
      if (missing.length) throw new Error(`${target} is also archived by ${missing.join(", ")}; name ${missing.length > 1 ? "them" : "it"} with --dataset too, and re-run ${missing.length > 1 ? "their" : "its"} recipe`);
      if (!file.current_url || !file.new_sha256) throw new Error(`${file.source_id}: the report has no current URL or hash`);
      const response = await input.fetcher(file.current_url, { headers: { "User-Agent": USER_AGENT } });
      if (response.status !== 200) throw new Error(`${file.current_url}: HTTP ${response.status}`);
      const bytes = await response.bytes();
      if (sha256(bytes) !== file.new_sha256) throw new Error(`${file.current_url}: the download's hash differs from the report's (the file changed again); run the check again`);
      changes.set(target, { repository_source_path: target, datasets: [...archived.datasets].sort(), old_sha256: archived.sha, new_sha256: file.new_sha256, url: file.current_url, bytes, oldUrl: archived.url });
    }
  }
  if (!changes.size) return [];

  for (const change of changes.values()) await writeFile(path.join(root, change.repository_source_path), change.bytes);

  for (const [id, text] of archiveTexts) {
    const out = editCsv(text, (get, set) => {
      const change = changes.get(get("repository_source_path") ?? "");
      if (!change) return;
      set("official_url_or_archive_url", change.url);
      set("byte_size", String(change.bytes.length));
      set("sha256", change.new_sha256);
      set("retrieved_at", today);
      set("retrieved_at_basis", "exact");
    });
    if (out !== null) await writeFile(path.join(root, ARCHIVES, `${id}.csv`), out);
  }

  const manifests = [...new Set(["json", "csv"].flatMap(ext => [`docs/Raw Data/**/*manifest*.${ext}`, `docs/Raw Data/**/*MANIFEST*.${ext}`].flatMap(pattern => globSync(pattern, { cwd: root }))))];
  for (const relative of manifests) {
    const file = path.join(root, relative);
    let text = await readFile(file, "utf8");
    let touched = false;
    for (const change of changes.values()) {
      const out = relative.endsWith(".json")
        ? editJson(text, change, change.oldUrl, today, now)
        : editCsv(text, (get, set) => {
          const shaColumn = ["sha256", "SHA256"].find(column => get(column) !== undefined);
          if (!shaColumn || get(shaColumn)!.toLowerCase() !== change.old_sha256) return;
          const header = readCsv(text).records[0].fields.map(f => f.value);
          for (const key of header) {
            const next = updatedValue(key, get(key) ?? "", change, change.oldUrl, today, now);
            if (next !== undefined) set(key, next);
          }
        });
      if (out !== null) { text = out; touched = true; }
    }
    if (touched) await writeFile(file, text);
  }

  const documentsPath = path.join(root, SOURCE_DOCUMENTS);
  const documents = await readFile(documentsPath, "utf8").catch(() => null);
  if (documents !== null) {
    const out = editCsv(documents, (get, set) => {
      const named = (get("source_url_or_file") ?? "").split(" + ").map(s => s.trim());
      if (named.some(file => changes.has(file))) set("last_reviewed_at", today);
    });
    if (out !== null) await writeFile(documentsPath, out);
  }

  return [...changes.values()].map(({ repository_source_path, datasets, old_sha256, new_sha256, url }) => ({ repository_source_path, datasets, old_sha256, new_sha256, url }));
}
