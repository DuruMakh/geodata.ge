import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import * as XLSX from "xlsx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { annualColumns, cellPattern, cellText, editWorkbookBytes, sheetXmlOf, type SheetEdit } from "./workbookXml";

/**
 * Scaffolding the Geostat economy recipe tests share: a temporary copy of the archived package, edits of one archived
 * workbook that keep the copy's manifest honest, and the figures a "one more year" fixture has to add elsewhere.
 */

/** A temporary root holding copies of `files` (files or folders, relative to `repositoryRoot`) and empty `directories`. */
export async function copyRoot(
  temporary: string[], repositoryRoot: string, prefix: string, files: readonly string[], directories: readonly string[] = [],
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temporary.push(dir);
  for (const relative of files) {
    await fs.mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
    await fs.cp(path.join(repositoryRoot, relative), path.join(dir, relative), { recursive: true });
  }
  for (const relative of directories) await fs.mkdir(path.join(dir, relative), { recursive: true });
  return dir;
}

/**
 * Makes `dir/apps/web` look like the web app to a package's `verify_independent.mjs`, which finds SheetJS through
 * `../../../../apps/web`: an empty package.json and a link to this checkout's `node_modules`.
 */
export async function linkWebModules(dir: string) {
  await fs.mkdir(path.join(dir, "apps/web"), { recursive: true });
  await fs.writeFile(path.join(dir, "apps/web/package.json"), "{}");
  await fs.symlink(path.resolve(process.cwd(), "node_modules"), path.join(dir, "apps/web/node_modules"), "dir");
}

let pythonReady = false;
/**
 * `npm test` runs the research packages' Python (business, housing, energy and food, trade). Checked once, before the
 * first python3 command, so a missing interpreter or module stops with what to install instead of a bare traceback.
 */
function requirePython() {
  if (pythonReady) return;
  const result = spawnSync("python3", ["-I", "-c", "import sys\nassert sys.version_info >= (3, 12), sys.version\nimport openpyxl\nimport xlrd"], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`The recipe tests need python3 3.12 or later with openpyxl and xlrd (pip install openpyxl==3.1.5 xlrd==2.0.2): ${result.error?.message ?? `${result.stdout}${result.stderr}`}`);
  }
  pythonReady = true;
}

/** Runs a command in `cwd` and throws, with its output, if it fails. */
export function run(command: string, args: string[], cwd: string) {
  if (command === "python3") requirePython();
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
}

/** `run` without blocking the event loop: the tests go on while a long command (a package rebuild) runs. */
export function runInBackground(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (command === "python3") requirePython();
    const child = spawn(command, args, { cwd });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("error", reject);
    child.on("close", status => (status === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} failed:\n${output}`))));
  });
}

/** The research package at `packageDir` (relative to `dir`) regenerated from its archived workbooks, as `python3 prepare.py` and `node verify_independent.mjs` do. */
export function rebuildPackage(dir: string, packageDir: string) {
  const directory = path.join(dir, packageDir);
  run("python3", ["-I", path.join(directory, "prepare.py")], dir);
  run("node", [path.join(directory, "verify_independent.mjs")], dir);
}

/** The rows of a canonical CSV under `dir`, each with its `indicator_id:year` key. */
export async function csvRows(dir: string, csvFile: string): Promise<(Record<string, string> & { key: string })[]> {
  const rows = parse(await fs.readFile(path.join(dir, csvFile)), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
  return rows.map(row => ({ ...row, key: `${row.indicator_id}:${row.year}` }));
}

/**
 * Edits the worksheet XML of one archived workbook in a copy and records its new size and hash in the copy's manifest.
 * `entries` names the manifest array that lists the files (`files` or `sources`); `sheets` are the numbered worksheets
 * to edit, the first by default (a per-role default may be given, a call's own list wins).
 */
export function workbookEditor<Role extends string = string>(
  manifestPath: string, entries: "files" | "sources" = "files", defaultSheets: (role: Role) => readonly number[] = () => [1],
) {
  return async function editWorkbook(dir: string, role: Role, edit: SheetEdit, sheets: readonly number[] = defaultSheets(role)) {
    const manifestFile = path.join(dir, manifestPath);
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
    const entry = manifest[entries].find((candidate: { role: string }) => candidate.role === role);
    const bytes = editWorkbookBytes(await fs.readFile(path.join(dir, entry.file)), edit, sheets);
    await fs.writeFile(path.join(dir, entry.file), bytes);
    Object.assign(entry, { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length });
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
  };
}

/**
 * Appends the GDP of the year `workbook` has just gained (its row `gdpRow`, in millions of GEL) to a CSV copy, the way
 * the recipe that owns that CSV would have; `line` builds the row from the year and the amount in GEL.
 */
export async function appendGdpYear(
  dir: string, workbook: string, gdpRow: number, csvPath: string, line: (year: number, gdpGel: string) => string, sheetName?: string,
) {
  const bytes = await fs.readFile(path.join(dir, workbook));
  const book = XLSX.read(bytes, { type: "buffer" });
  const last = annualColumns(book.Sheets[sheetName ?? book.SheetNames[0]!]!).at(-1)!;
  const gdp = new Decimal(cellText(sheetXmlOf(bytes), `${XLSX.utils.encode_col(last.column)}${gdpRow}`)).mul(1000000).toFixed();
  await fs.appendFile(path.join(dir, csvPath), line(last.year, gdp));
}

/**
 * The latest year named by a quarter column (`I 27`, `IV 26*`) in the workbook's header row. The files carry quarters of
 * the year after the last annual figure; a recipe must leave them out of the yearly series.
 */
export async function latestQuarterYear(workbook: string): Promise<number> {
  const book = XLSX.read(await fs.readFile(workbook), { type: "buffer" });
  const sheet = book.Sheets[book.SheetNames[0]!]!;
  const years = Object.entries(sheet).filter(([key]) => /^[A-Z]+2$/.test(key))
    .map(([, cell]) => /^[IV]+\s+(\d\d)\*?$/.exec(String((cell as XLSX.CellObject).v).trim())?.[1])
    .filter((value): value is string => value !== undefined).map(value => 2000 + Number(value));
  return Math.max(...years);
}

/** The workbook with one stored number replaced: `cell` of the sheet named `sheetName` (a revision Geostat makes to a past value). */
export function reviseCell(bytes: Buffer, sheetName: string, cell: string, value: string): Buffer {
  const entries = unzipSync(bytes);
  const workbook = strFromU8(entries["xl/workbook.xml"]), relations = strFromU8(entries["xl/_rels/workbook.xml.rels"]);
  const id = new RegExp(`<sheet [^>]*name="${sheetName}"[^>]*r:id="([^"]+)"`).exec(workbook)![1];
  const target = new RegExp(`<Relationship [^>]*Id="${id}"[^>]*Target="([^"]+)"|<Relationship [^>]*Target="([^"]+)"[^>]*Id="${id}"`).exec(relations)!;
  const file = `xl/${(target[1] ?? target[2]).replace(/^\/?(xl\/)?/, "")}`;
  entries[file] = strToU8(strFromU8(entries[file]).replace(cellPattern(cell), match => match.replace(/<v>[^<]*<\/v>/, `<v>${value}</v>`)));
  return Buffer.from(zipSync(entries));
}

/** Records a file's new size and hash in its source-archives row, as the update tool leaves it after loading the file. */
export async function updateArchiveRow(archiveCsv: string, repositorySourcePath: string, bytes: Buffer) {
  const text = (await fs.readFile(archiveCsv, "utf8")).split("\n").map(line => {
    if (!line.includes(repositorySourcePath)) return line;
    const cells = line.split(",");
    const index = cells.findIndex(cell => /^[0-9a-f]{64}$/.test(cell));
    return [...cells.slice(0, index - 1), String(bytes.length), createHash("sha256").update(bytes).digest("hex"), ...cells.slice(index + 1)].join(",");
  }).join("\n");
  await fs.writeFile(archiveCsv, text);
}
