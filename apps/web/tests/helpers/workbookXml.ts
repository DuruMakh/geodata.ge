import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import Decimal from "decimal.js";
import * as XLSX from "xlsx";

/**
 * Edits of an archived Geostat workbook at the XML level, for tests of a recipe on a file with one more year.
 * SheetJS would rewrite every number with a shorter decimal than the original carries, so the figures a recipe reads as
 * text must be edited as text.
 */

const SHEET_XML = "xl/worksheets/sheet1.xml";

export type AnnualColumn = { column: number; year: number };
export type SheetEdit = (xml: string, annual: AnnualColumn[], lastColumn: number) => string;

export const cellPattern = (address: string) => new RegExp(`<c r="${address}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`);
export const cellText = (xml: string, address: string) => /<v>([^<]+)<\/v>/.exec(cellPattern(address).exec(xml)![0])![1];
export const setCell = (xml: string, address: string, cell: string) => xml.replace(cellPattern(address), () => cell);

/** The annual columns of the sheet: the columns whose row-2 header is a year, with or without an asterisk. */
export function annualColumns(sheet: XLSX.WorkSheet): AnnualColumn[] {
  const range = XLSX.utils.decode_range(sheet["!ref"]!);
  const columns: AnnualColumn[] = [];
  for (let column = range.s.c; column <= range.e.c; column++) {
    const match = /^(\d{4})\*?$/.exec(String(sheet[XLSX.utils.encode_cell({ r: 1, c: column })]?.v ?? "").trim());
    if (match) columns.push({ column, year: Number(match[1]) });
  }
  return columns;
}

/** The workbook with the XML of its worksheet(s) replaced by `edit`'s result: the first sheet, or the numbered `sheets`. */
export function editWorkbookBytes(bytes: Buffer, edit: SheetEdit, sheets: readonly number[] = [1]): Buffer {
  const book = XLSX.read(bytes, { type: "buffer" });
  const entries = unzipSync(bytes);
  for (const number of sheets) {
    const worksheet = book.Sheets[book.SheetNames[number - 1]];
    const name = `xl/worksheets/sheet${number}.xml`;
    entries[name] = strToU8(edit(strFromU8(entries[name]), annualColumns(worksheet), XLSX.utils.decode_range(worksheet["!ref"]!).e.c));
  }
  return Buffer.from(zipSync(entries));
}

/**
 * Adds the next year as a new last column. Every number below the header is the last annual column's figure times 1.1,
 * so totals still sum and the constant-price volumes stay consistent with the growth index, which is 110 for a growth
 * file (`growthIndex`). The header carries an asterisk when the year is preliminary.
 */
export function appendYear({ growthIndex = false, preliminary = false }: { growthIndex?: boolean; preliminary?: boolean } = {}): SheetEdit {
  return (xml, annual, lastColumn) => {
    const last = annual.at(-1)!;
    const from = XLSX.utils.encode_col(last.column), to = XLSX.utils.encode_col(lastColumn + 1);
    const out = xml.replace(/<row\b[^>]*\br="(\d+)"[^>]*>[\s\S]*?<\/row>/g, (row, number) => {
      const r = Number(number);
      if (r < 2) return row;
      const source = cellPattern(`${from}${r}`).exec(row)?.[0];
      if (!source) return row;
      const style = /^<c r="[A-Z]+\d+"( s="\d+")?/.exec(source)![1] ?? "";
      let cell: string;
      if (r === 2) cell = preliminary ? `<c r="${to}2"${style} t="inlineStr"><is><t>${last.year + 1}*</t></is></c>` : `<c r="${to}2"${style}><v>${last.year + 1}</v></c>`;
      else if (/ t="/.test(source) || source.endsWith("/>")) cell = source.replace(`r="${from}${r}"`, `r="${to}${r}"`);
      else cell = `<c r="${to}${r}"${style}><v>${growthIndex ? "110" : new Decimal(cellText(row, `${from}${r}`)).mul("1.1").toFixed()}</v></c>`;
      return row.replace(/<\/row>$/, `${cell}</row>`);
    });
    return out.replace(/<dimension ref="A1:[A-Z]+(\d+)"\/>/, (_, rows) => `<dimension ref="A1:${to}${rows}"/>`);
  };
}

/** The text of the workbook's one worksheet XML. */
export const sheetXmlOf = (bytes: Buffer) => strFromU8(unzipSync(bytes)[SHEET_XML]);
