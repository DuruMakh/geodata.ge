// Independent Excel-cell comparison for the Geostat housing and construction research package.
// Reads the preserved workbooks with SheetJS (the web app's own dependency), not xlrd or the Python XML reader, and
// recomputes every served value from its cell: the stored value, the rounding to the cell's number format,
// the year (heading above the column, or the sheet name), the printed column heading and the printed row label with
// the number or area position of the row. The label tables below are written separately from prepare.py, and so are the years:
// each table's last full year is read from its workbook (a year with fewer than four quarters, a "2026 January-September" column
// pair or sheet is a part year and is not served), and the number of observations is the number of keys those years imply.
// Writes independent-validation.json.
import { createRequire } from 'node:module';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(root, '../../../../apps/web/package.json'));
const XLSX = require('xlsx');

/** The workbook of a zip's folder whose name starts with the code: Geostat puts the years it covers into the name. */
function member(folder, code) {
  const found = readdirSync(join(root, folder)).filter(name => name.startsWith(code) && name.endsWith('.xls'));
  if (found.length !== 1) throw new Error(`Expected one ${code}*.xls in ${folder}, found ${found.length}: run prepare.py, which removes a copy left from an earlier edition`);
  return `${folder}/${found[0]}`;
}
const FILES = {
  geostat_housing_permits_regions: 'official/0503EN020101_Permissions.xls',
  geostat_housing_completed_regions: 'official/0503EN020103_Completed-objects.xls',
  geostat_housing_permits_types: member('official/Permissions_ENG', '0503EN020102c'),
  geostat_housing_completed_types: member('official/Completed_ENG', '0503EN020104b'),
  geostat_housing_price_index: 'official/RPPI-compared-to-2020-average.xlsx',
  geostat_housing_tbilisi_prices: 'official/Residential-property-prices-in-Tbilisi-by-district.xlsx',
};
const books = Object.fromEntries(Object.entries(FILES).map(([id, file]) =>
  [id, XLSX.read(readFileSync(join(root, file)), { type: 'buffer', cellNF: true })]));
const FIRST_YEAR = 2006, INDEX_FIRST_YEAR = 2020, DISTRICT_FIRST_YEAR = 2021;

// Written from the approved spec and the task brief, not from prepare.py.
const REGION_LABELS = {
  'Georgia- total': 'total', Tbilisi: 'region_tbilisi', 'Tbilisi city': 'region_tbilisi', 'Adjara AR': 'region_adjara', Guria: 'region_guria',
  Imereti: 'region_imereti', Kakheti: 'region_kakheti', 'Mtskheta-Mtianeti': 'region_mtskheta_mtianeti',
  'Racha-Lechkhumi and Kvemo Svaneti': 'region_racha_lechkhumi_kvemo_svaneti', 'Racha-lechkhumi and Kvemo Svaneti': 'region_racha_lechkhumi_kvemo_svaneti',
  'Samegrelo-Zemo Svaneti': 'region_samegrelo_zemo_svaneti', 'Samtskhe-Javakheti': 'region_samtskhe_javakheti',
  'Kvemo Kartli': 'region_kvemo_kartli', 'Shida Kartli': 'region_shida_kartli',
};
const REGION_IDS = [...new Set(Object.values(REGION_LABELS))].filter(id => id !== 'total');
// Header text of a type column: lower case, text before the first line break, spaces and hyphens removed.
const TYPE_LABELS = {
  residentialbuildings: 'residential', tradebuildings: 'trade', administrativebuildings: 'administrative', hotels: 'hotels',
  cafesandrestaurents: 'cafes', cafesandrestourants: 'cafes', industrialbuildingsandwarehouses: 'industrial', farmbuildings: 'farm',
  refuellingstations: 'fuel', carparkings: 'parking', educationalinstitutions: 'education', preschoolestablishments: 'preschool',
  preschoolsestablishments: 'preschool', healthestablishments: 'health', sportsbuildingsandgrounds: 'sports',
  culturalestablishments: 'culture', "chemist,sshop": 'pharmacy', "chemist,sshops": 'pharmacy',
  "children'sholidaycamp": 'holiday_camps', "children'sholidaycamps": 'holiday_camps', other: 'other',
};
const TYPE_IDS = [...new Set(Object.values(TYPE_LABELS))];
// The types a by-type sheet printed in the years of the past: the first year's set, and the years in which it changed (types gained,
// types lost); every other year prints the set of the year before. Permits: holiday camps in 2022 and 2023 only, pre-schools lack a
// column in 2008. Completed: no holiday camps ever; pre-schools lack a column in 2006, 2009, 2011, 2012 and 2021. These pin the sheets
// of 2006 to TYPE_PINNED_THROUGH; Geostat drops a type column in a year with no buildings of that type, so a later sheet is accepted
// with the columns it prints (each heading must be a known type, and the types must add up to the total, which the package checks).
const FIRST_TYPES = { permits: TYPE_IDS.filter(t => t !== 'holiday_camps'), completed: TYPE_IDS.filter(t => !['holiday_camps', 'preschool'].includes(t)) };
const TYPE_CHANGES = {
  permits: { 2008: [[], ['preschool']], 2009: [['preschool'], []], 2022: [['holiday_camps'], []], 2024: [[], ['holiday_camps']] },
  completed: { 2007: [['preschool'], []], 2009: [[], ['preschool']], 2010: [['preschool'], []], 2011: [[], ['preschool']], 2013: [['preschool'], []], 2021: [[], ['preschool']], 2022: [['preschool'], []] },
};
const TYPE_PINNED_THROUGH = 2025;
function typesIn(measure, year) {
  if (year > TYPE_PINNED_THROUGH) return typesPrinted(`geostat_housing_${measure}_types`, year);
  let types = new Set(FIRST_TYPES[measure]);
  for (let y = FIRST_YEAR + 1; y <= year; y += 1) {
    const [gained, lost] = TYPE_CHANGES[measure][y] ?? [[], []];
    types = new Set([...types, ...gained].filter(t => !lost.includes(t)));
  }
  return types;
}
/** The types the sheet of `year` prints: the headings of its heading row (the row that holds the residential column). */
function typesPrinted(source, year) {
  const book = books[source];
  const name = book.SheetNames.find(n => cleanText(n) === String(year));
  const cells = Object.keys(book.Sheets[name]).filter(a => /^[A-Z]+\d+$/.test(a));
  const header = cells.find(a => book.Sheets[name][a].t === 's' && TYPE_LABELS[typeKey(book.Sheets[name][a].v)] === 'residential');
  const types = cells.filter(a => split(a).row === split(header).row && book.Sheets[name][a].t === 's').map(a => {
    const type = TYPE_LABELS[typeKey(book.Sheets[name][a].v)];
    if (type === undefined) throw new Error(`${source} ${name}: unknown heading ${book.Sheets[name][a].v}`);
    return type;
  });
  return new Set(types);
}
const NO_RESIDENTIAL = { 'completed:region_samegrelo_zemo_svaneti': [2006], 'completed:region_kakheti': [2006], 'completed:region_racha_lechkhumi_kvemo_svaneti': [2010, 2011] };
const DISTRICT_LABELS = {
  Gldani: 'district_gldani', Didube: 'district_didube', Vake: 'district_vake', Isani: 'district_isani', Krtsanisi: 'district_krtsanisi',
  Mtatsminda: 'district_mtatsminda', Nadzaladevi: 'district_nadzaladevi', Saburtalo: 'district_saburtalo', Samgori: 'district_samgori',
  Chughureti: 'district_chughureti',
};
const INDEX_LABELS = { Total: 'total', Flats: 'flats', 'Detached houses': 'houses' };
const UNIT_OF = {
  permits_count: 'count', permits_area: 'square_metres', completed_count: 'count', completed_area: 'square_metres',
  price_index: 'index_2020', price_flat: 'gel_per_square_metre', price_house: 'gel_per_square_metre',
};
const PLACES = { count: 0, square_metres: 0, index_2020: 1, gel_per_square_metre: 0 };
const SOURCE_OF = {
  permits_count: ['geostat_housing_permits_regions', 'geostat_housing_permits_types'], permits_area: ['geostat_housing_permits_regions', 'geostat_housing_permits_types'],
  completed_count: ['geostat_housing_completed_regions', 'geostat_housing_completed_types'], completed_area: ['geostat_housing_completed_regions', 'geostat_housing_completed_types'],
  price_index: ['geostat_housing_price_index'], price_flat: ['geostat_housing_tbilisi_prices'], price_house: ['geostat_housing_tbilisi_prices'],
};

const range = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => first + i);
const cleanText = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const PART_YEAR = /^\d{4} (January|February|March|April|May|June|July|August|September|October|November|December) ?- ?(January|February|March|April|May|June|July|August|September|October|November|December)$/;
const split = address => { const [, column, row] = /^([A-Z]+)(\d+)$/.exec(address); return { column, row: Number(row), index: XLSX.utils.decode_col(column) }; };
const at = (sheet, index, row) => sheet[`${XLSX.utils.encode_col(index)}${row}`];

/** The last full year of a regional workbook: the year headings of its heading row must run from 2006 without a gap; a part-year heading is not one. */
function regionalLastYear(source) {
  const sheet = books[source].Sheets[books[source].SheetNames[0]];
  const heading = Object.keys(sheet).map(a => /^A(\d+)$/.exec(a)).filter(Boolean).find(m => cleanText(sheet[m[0]].v) === 'Region')[1];
  const headings = Object.keys(sheet).filter(a => /^[A-Z]+\d+$/.test(a) && split(a).row === Number(heading) && a !== `A${heading}`);
  const years = headings.filter(a => sheet[a].t === 'n').map(a => sheet[a].v).sort((a, b) => a - b);
  if (years.join() !== range(FIRST_YEAR, years.at(-1)).join()) throw new Error(`${source}: years ${years.join()}`);
  const partYears = headings.filter(a => sheet[a].t === 's').map(a => cleanText(sheet[a].v));
  if (partYears.some(text => !PART_YEAR.test(text) || Number(text.slice(0, 4)) <= years.at(-1))) throw new Error(`${source}: unexpected headings ${partYears.join('|')}`);
  return years.at(-1);
}
/** The last year of a by-type workbook: one sheet per year from 2006; a sheet named by a year and months is a part year. */
function typesLastYear(source) {
  const names = books[source].SheetNames.map(cleanText).filter(name => !PART_YEAR.test(name));
  if (names.join() !== range(FIRST_YEAR, Number(names.at(-1))).join()) throw new Error(`${source}: sheets ${names.join()}`);
  return Number(names.at(-1));
}
/** The last year whose four quarters I to IV are all printed in a price sheet (years run from `first` without a gap). */
function pricesLastYear(source, sheetName, first) {
  const sheet = books[source].Sheets[sheetName];
  const cells = Object.keys(sheet).filter(a => /^[A-Z]+\d+$/.test(a)).map(split);
  const yearRow = cells.find(c => sheet[`${c.column}${c.row}`].t === 'n' && sheet[`${c.column}${c.row}`].v === first).row;
  const heads = cells.filter(c => c.row === yearRow && sheet[`${c.column}${c.row}`].t === 'n').sort((a, b) => a.index - b.index);
  const lastColumn = Math.max(...cells.map(c => c.index));
  const full = [];
  heads.forEach((head, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index : lastColumn + 1;
    const labels = range(head.index, end - 1).map(c => cleanText(at(sheet, c, yearRow + 1)?.v));
    if (labels.join() === 'I,II,III,IV') full.push(sheet[`${head.column}${head.row}`].v);
    else if (!(i === heads.length - 1 && labels.join() === ['I', 'II', 'III'].slice(0, labels.length).join())) throw new Error(`${source} ${sheetName}: quarters ${labels.join()}`);
  });
  if (full.join() !== range(first, full.at(-1)).join()) throw new Error(`${source} ${sheetName}: full years ${full.join()}`);
  return full.at(-1);
}
const LAST = {};
for (const measure of ['permits', 'completed']) {
  LAST[measure] = regionalLastYear(`geostat_housing_${measure}_regions`);
  if (typesLastYear(`geostat_housing_${measure}_types`) !== LAST[measure]) throw new Error(`${measure}: the regional and by-type workbooks end in different years`);
}
LAST.price_index = pricesLastYear('geostat_housing_price_index', 'RPPI', INDEX_FIRST_YEAR);
const flatsLast = pricesLastYear('geostat_housing_tbilisi_prices', 'Flats', DISTRICT_FIRST_YEAR);
if (flatsLast !== pricesLastYear('geostat_housing_tbilisi_prices', 'Detached houses', DISTRICT_FIRST_YEAR)) throw new Error('The district price sheets end in different years');
LAST.price_flat = LAST.price_house = flatsLast;
/** The last served year of a measure (permits_count and permits_area end with the permits workbooks). */
const lastYearOf = measure => LAST[measure.split('_')[0]] ?? LAST[measure];

/** Every served (indicator, year), from the years the workbooks print. */
function expectedKeys() {
  const keys = new Set();
  const add = (id, years) => { for (const y of years) keys.add(`${id}:${y}`); };
  for (const measure of ['permits', 'completed']) {
    for (const kind of ['count', 'area']) {
      const base = `housing.${measure}_${kind}`;
      for (const group of ['total', ...REGION_IDS]) add(`${base}.${group}`, range(FIRST_YEAR, LAST[measure]));
      for (const region of REGION_IDS) add(`${base}.${region}_residential`, range(FIRST_YEAR, LAST[measure]).filter(y => !(NO_RESIDENTIAL[`${measure}:${region}`] ?? []).includes(y)));
      for (const type of TYPE_IDS) add(`${base}.type_${type}`, range(FIRST_YEAR, LAST[measure]).filter(y => typesIn(measure, y).has(type)));
    }
  }
  for (const group of Object.values(INDEX_LABELS)) add(`housing.price_index.${group}`, range(INDEX_FIRST_YEAR, LAST.price_index));
  for (const measure of ['price_flat', 'price_house']) for (const group of Object.values(DISTRICT_LABELS)) add(`housing.${measure}.${group}`, range(DISTRICT_FIRST_YEAR, LAST[measure]));
  return keys;
}

function parseCsv(text) {
  const [header, ...lines] = text.replace(/^﻿/, '').trim().split('\n');
  const fields = header.split(',');
  return lines.map(line => {
    const values = []; let current = ''; let quoted = false;
    for (const char of line) {
      if (char === '"') quoted = !quoted;
      else if (char === ',' && !quoted) { values.push(current); current = ''; }
      else current += char;
    }
    values.push(current);
    return Object.fromEntries(fields.map((field, i) => [field, values[i]]));
  });
}

const clean = cleanText;
const typeKey = value => String(value ?? '').split('\n')[0].toLowerCase().replace(/[\s-]+/g, '');

/** A decimal token rounded half away from zero to 15 significant digits, the precision Excel displays. */
function displayed(token) {
  const negative = token.startsWith('-');
  const [whole, fraction = ''] = token.replace('-', '').split('.');
  const digits = whole + fraction;
  const first = digits.search(/[1-9]/);
  if (first < 0 || digits.length - first <= 15) return token;
  const kept = digits.slice(0, first + 15);
  let rounded = (BigInt(kept) + (Number(digits[first + 15]) >= 5 ? 1n : 0n)).toString().padStart(kept.length, '0');
  const point = whole.length + rounded.length - kept.length;
  rounded = rounded.padEnd(point, '0');
  return (negative ? '-' : '') + (rounded.slice(0, point) || '0') + (rounded.length > point ? `.${rounded.slice(point)}` : '');
}

/** Exact decimal rounding, half away from zero, of a stored value as Excel displays it. */
function roundHalfUp(token, places) {
  token = displayed(token);
  const negative = token.startsWith('-');
  const [whole, fraction = ''] = token.replace('-', '').split('.');
  const padded = (fraction + '0'.repeat(places + 1)).slice(0, places + 1);
  let scaled = BigInt(whole + padded.slice(0, places));
  if (Number(padded[places]) >= 5) scaled += 1n;
  const digits = scaled.toString().padStart(places + 1, '0');
  const text = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
  return (negative && Number(text) !== 0 ? '-' : '') + text;
}

/** Decimals a cell's number format shows: '#,##0.0' and '0.0' one; '#,##0', '0' and '0_);\(0\);\-' none; 'General' none. */
function formatPlaces(cell) {
  const format = cell.z ?? 'General';
  if (format === 'General') return 0;
  const match = /^(?:#,##)?0(?:\.(0+))?(?:_\);\\\(0\\\);\\-)?$/.exec(format);
  return match ? (match[1] ?? '').length : null;
}

/** The label of the row's group: the nearest column-A text at or above it, and whether the row is that label's number or area row. */
function rowRole(sheet, row) {
  let labelRow = row;
  while (labelRow > 0 && !clean(at(sheet, 0, labelRow)?.v)) labelRow -= 1;
  const cells = Object.keys(sheet).filter(a => /^[A-Z]+\d+$/.test(a) && split(a).row === labelRow && split(a).index > 0);
  const offset = cells.length ? 0 : 1; // Completed 2010 prints two labels on a row of their own, the pair below them.
  const place = row - labelRow - offset;
  return { label: clean(at(sheet, 0, labelRow)?.v), kind: place === 0 ? 'count' : place === 1 ? 'area' : null };
}

function verify(rows) {
  const failures = [];
  const seen = new Set();
  let valuesMatched = 0, roundingMatched = 0, contextMatched = 0;
  for (const row of rows) {
    const where = `${row.indicator_id}:${row.year}`;
    const before = failures.length;
    if (seen.has(where)) failures.push(`${where}: duplicate`);
    seen.add(where);
    const [, measure, group] = row.indicator_id.split('.');
    const yearValue = Number(row.year);
    const unit = UNIT_OF[measure];
    if (!SOURCE_OF[measure]?.includes(row.source_id)) { failures.push(`${where}: source ${row.source_id}`); continue; }
    const sheet = books[row.source_id].Sheets[row.source_sheet];
    const cell = sheet?.[row.source_cell];
    if (!cell || cell.t !== 'n') { failures.push(`${where}: ${row.source_sheet}!${row.source_cell} is not a numeric cell`); continue; }
    const { column, row: number, index } = split(row.source_cell);
    if (yearValue > lastYearOf(measure)) failures.push(`${where}: year after the last full year of its table`);
    const kind = measure.endsWith('_area') ? 'area' : measure.endsWith('_count') ? 'count' : null;

    if (/_regions$/.test(row.source_id)) {
      // Year heading (merged over the pair, on its first column), number / area label, and the region's own row.
      const headingRow = Object.keys(sheet).map(a => /^A(\d+)$/.exec(a)).filter(Boolean).find(m => clean(sheet[m[0]].v) === 'Region')?.[1];
      const label = clean(at(sheet, index, Number(headingRow) + 1)?.v).toLowerCase();
      const yearCell = at(sheet, index - (label === 'space, m2' ? 1 : 0), Number(headingRow));
      if (!['number', 'space, m2'].includes(label) || (label === 'number') !== (kind === 'count')) failures.push(`${where}: column ${column} is labelled ${label}`);
      if (yearCell?.t !== 'n' || yearCell.v !== yearValue) failures.push(`${where}: column ${column} is under ${yearCell?.v}`);
      if (REGION_LABELS[clean(at(sheet, 0, number)?.v)] !== group) failures.push(`${where}: row ${number} is ${clean(at(sheet, 0, number)?.v)}`);
    } else if (/_types$/.test(row.source_id)) {
      if (clean(row.source_sheet) !== String(yearValue)) failures.push(`${where}: sheet ${row.source_sheet} is not ${yearValue}`);
      const typeColumn = group.startsWith('type_') ? group.slice(5) : group.endsWith('_residential') ? 'residential' : null;
      let header = null;
      for (let n = number - 1; n > 0 && header === null; n -= 1) {
        const above = at(sheet, index, n);
        if (above?.t === 's' && !['…', '...'].includes(clean(above.v))) header = typeKey(above.v);
      }
      if (typeColumn === null || TYPE_LABELS[header ?? ''] !== typeColumn) failures.push(`${where}: column ${column} is headed ${header}`);
      const role = rowRole(sheet, number);
      const expectedLabel = group.startsWith('type_') ? 'total' : group.replace(/_residential$/, '');
      if (REGION_LABELS[role.label] !== expectedLabel) failures.push(`${where}: row ${number} is ${role.label}`);
      if (role.kind !== kind) failures.push(`${where}: row ${number} is not the ${kind} row`);
    } else {
      // Price sheets: the nearest quarter heading above must be IV, and the year heading above that is the year.
      let quarterRow = null;
      for (let n = number - 1; n > 0 && quarterRow === null; n -= 1) {
        const above = at(sheet, index, n);
        if (above?.t === 's' && ['I', 'II', 'III', 'IV'].includes(clean(above.v))) { quarterRow = n; if (clean(above.v) !== 'IV') failures.push(`${where}: column ${column} is quarter ${clean(above.v)}`); }
      }
      let year = null;
      for (let c = index; c >= 0 && year === null; c -= 1) { const head = at(sheet, c, quarterRow - 1); if (head?.t === 'n') year = head.v; }
      if (year !== yearValue) failures.push(`${where}: column ${column} is under ${year}`);
      const label = clean(at(sheet, 0, number)?.v);
      if (measure === 'price_index') {
        if (row.source_sheet !== 'RPPI' || INDEX_LABELS[label] !== group) failures.push(`${where}: row ${number} is ${label}`);
      } else {
        if (row.source_sheet !== (measure === 'price_flat' ? 'Flats' : 'Detached houses')) failures.push(`${where}: read from ${row.source_sheet}`);
        if (DISTRICT_LABELS[label] !== group) failures.push(`${where}: row ${number} is ${label}`);
      }
    }
    if (row.unit !== unit) failures.push(`${where}: unit ${row.unit}`);
    if (row.basis !== 'actual' || row.value_status !== 'official') failures.push(`${where}: not actual and official`);
    if (cell.v === Number(row.value) && String(cell.v) === row.value) valuesMatched += 1; else failures.push(`${where}: value ${row.value} != ${cell.v}`);
    const places = formatPlaces(cell);
    // A General cell that stores a fraction (a few 2023 and 2024 areas) is published in whole square metres.
    if (places === null || (places !== PLACES[unit])) failures.push(`${where}: number format ${cell.z} does not show ${PLACES[unit]} decimals`);
    if (cell.z === 'General' && !Number.isInteger(cell.v) && unit !== 'square_metres') failures.push(`${where}: a fraction in a ${unit} cell`);
    if (roundHalfUp(row.value, PLACES[unit]) === row.published_value) roundingMatched += 1;
    else failures.push(`${where}: published ${row.published_value} is not ${row.value} rounded`);
    if (failures.length === before) contextMatched += 1;
  }
  const expected = expectedKeys();
  const missing = [...expected].filter(key => !seen.has(key));
  const extra = [...seen].filter(key => !expected.has(key));
  for (const key of missing.slice(0, 20)) failures.push(`${key}: missing`);
  for (const key of extra.slice(0, 20)) failures.push(`${key}: not in the spec's years`);
  if (rows.length !== expected.size) failures.push(`expected ${expected.size} observations, found ${rows.length}`);
  return { failures, valuesMatched, roundingMatched, contextMatched };
}

const observations = parseCsv(readFileSync(join(root, 'housing-annual.csv'), 'utf8'));
const result = verify(observations);
const detects = rows => verify(rows).failures.length > 0;
const find = (indicator, yearValue) => observations.findIndex(row => row.indicator_id === indicator && row.year === String(yearValue));
const edit = (index, change) => observations.map((row, i) => (i === index ? { ...row, ...change } : row));
const shiftRow = (row, by) => row.source_cell.replace(/\d+$/, n => String(Number(n) + by));
const shiftColumn = (row, by) => row.source_cell.replace(/^[A-Z]+/, letters => XLSX.utils.encode_col(XLSX.utils.decode_col(letters) + by));
const total = find('housing.permits_count.total', LAST.permits), guria = find('housing.permits_count.region_guria', LAST.permits);
const area = find('housing.permits_area.type_residential', LAST.permits), count = find('housing.permits_count.type_residential', LAST.permits), residential = find('housing.completed_count.type_residential', 2015);
const regional = find('housing.completed_count.region_tbilisi', 2020), preschool = find('housing.permits_count.type_preschool', 2010);
const flats = find('housing.price_flat.district_vake', LAST.price_flat), index = find('housing.price_index.total', LAST.price_index);
const kakheti = find('housing.completed_count.region_kakheti_residential', 2007);
const negative = {
  altered_value_detected: detects(edit(total, { value: '11579', published_value: '11579' })),
  omitted_row_detected: detects(observations.slice(1)),
  shifted_year_detected: detects(edit(total, { year: String(LAST.permits - 1) })),
  neighbouring_column_detected: detects(edit(residential, { source_cell: shiftColumn(observations[residential], 1) })),
  type_column_swapped_detected: detects(edit(preschool, { source_cell: shiftColumn(observations[preschool], 1) })),
  area_row_read_as_count_detected: detects(edit(count, { source_cell: shiftRow(observations[count], 1) })),
  wrong_region_row_detected: detects(edit(guria, { source_cell: shiftRow(observations[guria], 2) })),
  number_row_read_as_area_detected: detects(edit(area, { source_cell: shiftRow(observations[area], -1) })),
  wrong_year_sheet_detected: detects(edit(residential, { source_sheet: '2014' })),
  regional_year_column_detected: detects(edit(regional, { source_cell: shiftColumn(observations[regional], 2) })),
  swapped_sheets_detected: detects(edit(flats, { source_sheet: 'Detached houses' })),
  third_quarter_detected: detects(edit(flats, { source_cell: shiftColumn(observations[flats], -1) })),
  index_row_swapped_detected: detects(edit(index, { source_cell: shiftRow(observations[index], 1) })),
  unrounded_published_value_detected: detects(edit(flats, { published_value: '5873.77' })),
  rounding_wrong_way_detected: detects(edit(index, { published_value: (Number(observations[index].published_value) + 0.1).toFixed(1) })),
  no_data_cell_served_detected: detects([...observations, { ...observations[kakheti], year: '2006' }]),
};

const report = {
  status: result.failures.length === 0 && Object.values(negative).every(Boolean) ? 'passed' : 'failed',
  reader: `SheetJS ${XLSX.version}`,
  workbooks: Object.keys(books).length,
  observations: observations.length,
  stored_values_matched: result.valuesMatched,
  published_values_matched_rounding: result.roundingMatched,
  rows_with_matching_year_heading_and_label_context: result.contextMatched,
  negative_controls: negative,
  failures: result.failures.slice(0, 50),
};
const output = `${JSON.stringify(report, null, 2)}\n`;
writeFileSync(join(root, 'independent-validation.json'), output);
process.stdout.write(output);
if (report.status !== 'passed') process.exit(1);
