/**
 * What the GDP-by-sector and GDP-by-expenditure recipes read the same way from Geostat's annual workbooks: the year
 * headers (an asterisk marks a preliminary year), the "Last update" release date and the notes that go with them.
 */

// First years do not move: they are the "first year unchanged" check. Growth starts a year later because the first
// annual index needs the previous year's volume.
export const FIRST_YEAR = 2010;
export const FIRST_GROWTH_YEAR = 2011;

export const annualFactHeaders = ["series_id", "year", "measure", "value", "unit", "valuation", "price_basis", "calculation", "status", "source_id", "source_locator", "last_reviewed_at"];

export const years = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => first + i);

const sameList = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((value, index) => value === b[index]);

export type AnnualHeader = { column: number; header: string; status: "preliminary" | "published" };

/**
 * The annual columns, preliminary years and release date of one workbook. `headerRow` is the sheet's row 2, `notes` its
 * text cells; `label` names the topic in errors. Stops when the years do not run from `firstYear` to the last one, the
 * preliminary years are not the newest, a preliminary year has no "Revised data" note, or the file does not carry
 * exactly one "Last update" date.
 */
export function readAnnualWorkbook(role: string, label: string, headerRow: readonly unknown[], notes: readonly string[], firstYear: number) {
  const trimmed = notes.map(note => note.trim());
  const updates = trimmed.flatMap(note => { const m = /^Last update: (\d{2})\.(\d{2})\.(\d{4})$/.exec(note); return m ? [`${m[3]}-${m[2]}-${m[1]}`] : []; });
  if (updates.length !== 1) throw new Error(`Source preliminary note/release mismatch: ${role}`);
  const annual = new Map<number, AnnualHeader>();
  headerRow.forEach((header, column) => {
    const match = /^(\d{4})(\*)?$/.exec(String(header ?? "").trim());
    if (!match) return;
    const year = Number(match[1]);
    if (annual.has(year)) throw new Error(`Duplicate annual header: ${role} ${year}`);
    annual.set(year, { column, header: String(header).trim(), status: match[2] ? "preliminary" : "published" });
  });
  const annualYears = [...annual.keys()];
  if (!annualYears.length || !sameList(annualYears, years(firstYear, annualYears.at(-1)!))) throw new Error(`Annual coverage mismatch: ${role}`);
  const preliminaryYears = [...annual].filter(([, entry]) => entry.status === "preliminary").map(([year]) => year);
  if (preliminaryYears.length && !sameList(preliminaryYears, years(preliminaryYears[0]!, annualYears.at(-1)!)))
    throw new Error(`${label} preliminary years must be the newest annual years`);
  if (preliminaryYears.length && !trimmed.some(note => /^\* Revised data will be published on .+\.$/.test(note)))
    throw new Error(`Source preliminary note/release mismatch: ${role}`);
  return { annual, annualYears, preliminaryYears, releasedAt: updates[0]!, notes: trimmed.filter(note => /^(\* Revised data|Last update:)/.test(note)) };
}

/** The workbooks of one topic are one release: they end in the same year, mark the same years preliminary and carry one date. */
export function assertOneRelease(label: string, files: readonly { annualYears: number[]; preliminaryYears: number[]; releasedAt: string }[]) {
  for (const file of files) {
    if (file.annualYears.at(-1) !== files[0]!.annualYears.at(-1)) throw new Error(`${label} sources must end together`);
    if (!sameList(file.preliminaryYears, files[0]!.preliminaryYears)) throw new Error(`${label} sources disagree on preliminary years`);
    if (file.releasedAt !== files[0]!.releasedAt) throw new Error(`${label} sources disagree on the Geostat release date`);
  }
}
