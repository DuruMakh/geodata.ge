"""Test helper: the archived housing workbooks the recipe reads, with one more year, as Geostat would publish it next.

Used by test_validation.py and the web app's housing tests to prove the recipe serves a new year with no code edit.
Needs xlrd (the legacy .xls files are read with it, as prepare.py does).

The legacy .xls files cannot be written without another library, so each workbook that gains a year is written as an
.xlsx under its own file name; prepare.py and SheetJS tell the format from the first bytes, not from the name.

Regional workbooks (permits, completed objects): a year column pair for the year after the last full year, inserted
before the "2026 January-September" pair, which stays after it as the part year "<next year> January-March". Every
number is the last year's times 1.1, rounded to a whole number; Georgia's total is then the sum of the regions.
By-type workbooks: a sheet for the new year, every number the last sheet's times 1.1 rounded, each Total column the
regional workbook's figure of the new year and the "Other" column of Georgia's row the remainder, so the types add up.
Both zips are rebuilt with the new member. Price workbooks (index, Tbilisi districts): the fourth quarter of the year
that has printed three, each value the third quarter's times 1.1 (the year becomes a full year).

    python3 -I one_more_year.py <repository root>    # rewrites the workbooks, the zips and their source-archives rows in place
"""

import csv
import hashlib
import html
import importlib.util
import io
import re
import sys
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

import xlrd

sys.dont_write_bytecode = True
PACKAGE = Path('docs/Raw Data/Housing/geostat-housing-annual')
ARCHIVE = Path('data/methodology/source-archives/housing.csv')
FACTOR = Decimal('1.1')
REGIONAL_FILES = ['official/0503EN020101_Permissions.xls', 'official/0503EN020103_Completed-objects.xls']
TYPE_FILES = {'official/Permissions_ENG.zip': ('0503EN020102c', 'official/Permissions_ENG'),
              'official/Completed_ENG.zip': ('0503EN020104b', 'official/Completed_ENG')}
PRICE_FILES = {'official/RPPI-compared-to-2020-average.xlsx': Decimal('0.0001'),
               'official/Residential-property-prices-in-Tbilisi-by-district.xlsx': Decimal('0.01')}

_here = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location('housing_prepare_constants', _here / 'prepare.py')
_prepare = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_prepare)  # Row and type labels are the recipe's own constants; the files are read from the root given.
_shared = _prepare._shared


# ---- A workbook as {sheet name: {row: {column letters: {'k': 'n' or 's', 'v': Decimal or str, 'f': number format}}}} ----------

def _number(letters):
    value = 0
    for letter in letters:
        value = value * 26 + ord(letter) - 64
    return value


def _letters(number):
    out = ''
    while number:
        number, rest = divmod(number - 1, 26)
        out = chr(65 + rest) + out
    return out


def read_book(data, name):
    """The sheets of an .xls or .xlsx workbook (given as bytes), cell by cell, numbers as exact decimals."""
    if data[:2] == b'PK':
        path = Path(f'/tmp/_housing_fixture_{hashlib.sha256(data).hexdigest()}.xlsx')
        path.write_bytes(data)
        try:
            with ZipFile(path) as archive:
                import xml.etree.ElementTree as ET
                names = [s.get('name') for s in ET.fromstring(archive.read('xl/workbook.xml')).findall('x:sheets/x:sheet', _shared.NS)]
            return {sheet: {n: {c: {'k': 'n' if cell['kind'] == 'n' else 's', 'v': cell['value'], 'f': cell['format']} for c, cell in cells.items()}
                            for n, cells in _shared.read_sheet(path, sheet).items()} for sheet in names}
        finally:
            path.unlink()
    book = xlrd.open_workbook(file_contents=data, formatting_info=True)
    out = {}
    for worksheet in book.sheets():
        rows = {}
        for r in range(worksheet.nrows):
            for c in range(worksheet.ncols):
                cell = worksheet.cell(r, c)
                if cell.ctype == xlrd.XL_CELL_NUMBER:
                    rows.setdefault(r + 1, {})[_letters(c + 1)] = {
                        'k': 'n', 'v': Decimal(repr(cell.value)), 'f': book.format_map[book.xf_list[cell.xf_index].format_key].format_str}
                elif cell.ctype == xlrd.XL_CELL_TEXT:
                    rows.setdefault(r + 1, {})[_letters(c + 1)] = {'k': 's', 'v': cell.value, 'f': ''}
        out[worksheet.name] = rows
    return out


def write_book(book):
    """An .xlsx holding the sheets, with inline strings and one cell style per number format."""
    formats = sorted({cell['f'] for rows in book.values() for cells in rows.values() for cell in cells.values() if cell['k'] == 'n' and cell['f'] != 'General'})
    style = {name: index + 1 for index, name in enumerate(formats)}
    styles = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
              + (f'<numFmts count="{len(formats)}">' + ''.join(f'<numFmt numFmtId="{164 + i}" formatCode="{html.escape(name, quote=True)}"/>' for i, name in enumerate(formats)) + '</numFmts>' if formats else '')
              + '<fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders>'
              '<cellStyleXfs count="1"><xf/></cellStyleXfs>'
              f'<cellXfs count="{len(formats) + 1}"><xf numFmtId="0"/>' + ''.join(f'<xf numFmtId="{164 + i}" applyNumberFormat="1"/>' for i in range(len(formats))) + '</cellXfs>'
              '</styleSheet>')
    parts = {'[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
             '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
             '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
             '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
             + ''.join(f'<Override PartName="/xl/worksheets/sheet{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(len(book)))
             + '</Types>',
             '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
             '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
             'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
             'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
             + ''.join(f'<sheet name="{html.escape(name, quote=True)}" sheetId="{i + 1}" r:id="rId{i + 1}"/>' for i, name in enumerate(book)) + '</sheets></workbook>',
             'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
             + ''.join(f'<Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i + 1}.xml"/>' for i in range(len(book)))
             + f'<Relationship Id="rId{len(book) + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
             'xl/styles.xml': styles}
    for index, rows in enumerate(book.values()):
        body = ''
        for number in sorted(rows):
            cells = ''
            for column in sorted(rows[number], key=_number):
                cell, ref = rows[number][column], f'{column}{number}'
                if cell['k'] == 'n':
                    cells += f'<c r="{ref}" s="{style.get(cell["f"], 0)}"><v>{format(cell["v"], "f")}</v></c>'
                else:
                    cells += f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{html.escape(cell["v"], quote=False)}</t></is></c>'
            body += f'<row r="{number}">{cells}</row>'
        parts[f'xl/worksheets/sheet{index + 1}.xml'] = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                                                        f'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{body}</sheetData></worksheet>')
    out = io.BytesIO()
    with ZipFile(out, 'w', ZIP_DEFLATED) as archive:
        for name, content in parts.items():
            archive.writestr(name, content)
    return out.getvalue()


def _text(cell):
    return '' if cell is None else _shared.clean(str(cell['v']))


def _scaled(cell, places=Decimal(1)):
    return {**cell, 'v': (cell['v'] * FACTOR).quantize(places, rounding=ROUND_HALF_UP)}


# ---- The regional workbooks ----------------------------------------------------------------------------------------------

def add_regional_year(data):
    """(new workbook bytes, {group: (count, area)} of the new year, the new year)."""
    book = read_book(data, 'regional')
    (name,) = book
    rows = book[name]
    head = next(n for n, cells in rows.items() if _text(cells.get('A')) == 'Region')
    years = {_number(c): int(cell['v']) for c, cell in rows[head].items() if cell['k'] == 'n'}
    part = next(_number(c) for c, cell in rows[head].items() if cell['k'] == 's' and c != 'A' and _prepare.PART_YEAR.fullmatch(_text(cell)))
    last_column, last_year = max(years.items())
    for number, cells in rows.items():  # the part-year pair moves two columns right to make room
        rows[number] = {_letters(_number(c) + (2 if _number(c) >= part else 0)): cell for c, cell in cells.items()}
    count, area = _letters(part), _letters(part + 1)
    rows[head][count] = {'k': 'n', 'v': Decimal(last_year + 1), 'f': rows[head][_letters(last_column)]['f']}
    rows[head + 1][count], rows[head + 1][area] = dict(rows[head + 1][_letters(last_column)]), dict(rows[head + 1][_letters(last_column + 1)])
    rows[head][_letters(part + 2)] = {**rows[head][_letters(part + 2)], 'v': re.sub(r'^\d{4}', str(last_year + 2), rows[head][_letters(part + 2)]['v'])}
    rows[head][_letters(part + 2)]['v'] = rows[head][_letters(part + 2)]['v'].replace('September', 'March')
    labels = {}
    number = head + 2
    while _text(rows.get(number, {}).get('A')):
        for index, column in enumerate((count, area)):
            rows[number][column] = _scaled(rows[number][_letters(last_column + index)])
        labels[number] = _prepare.ROW_LABELS[_text(rows[number]['A'])]
        number += 1
    total = next(n for n, group in labels.items() if group == 'total')
    for column in (count, area):  # Georgia is the sum of its regions
        rows[total][column]['v'] = sum((rows[n][column]['v'] for n, group in labels.items() if group != 'total'), Decimal(0))
    return write_book(book), {group: (rows[n][count]['v'], rows[n][area]['v']) for n, group in labels.items()}, last_year + 1


# ---- The by-type workbooks -----------------------------------------------------------------------------------------------

def add_type_year(data, regional):
    """The by-type workbook with a sheet for the year after its last, balanced to the regional figures of that year."""
    book = read_book(data, 'types')
    last = max(int(_shared.clean(name)) for name in book if re.fullmatch(r'\d{4}', _shared.clean(name)))
    source = next(name for name in book if _shared.clean(name) == str(last))
    rows = {n: {c: dict(cell) for c, cell in cells.items()} for n, cells in book[source].items()}
    header = next(n for n, cells in rows.items() if any(_prepare.type_of(str(cell['v'])) == 'residential' for cell in cells.values()))
    column_of = {_prepare.type_of(str(cell['v'])): c for c, cell in rows[header].items()}
    total_column = next(c for n, cells in rows.items() if n < header for c, cell in cells.items() if _text(cell).casefold() == 'total')
    for cells in rows.values():
        for column, cell in cells.items():
            if cell['k'] == 's':
                cell['v'] = cell['v'].replace(str(last), str(last + 1))
    pairs, number = {}, header + 1
    while number <= max(rows):
        label = _text(rows.get(number, {}).get('A'))
        if label.startswith('Note'):
            break
        if label:
            first = number if len(rows[number]) > 1 else number + 1
            pairs[_prepare.ROW_LABELS[label]] = (first, first + 1)
            number = first + 1
        number += 1
    for n, cells in rows.items():
        if n > header:
            for column, cell in cells.items():
                if cell['k'] == 'n' and column != 'A':
                    cells[column] = _scaled(cell)
    for group, pair in pairs.items():
        for index in range(2):
            rows[pair[index]][total_column] = {**rows[pair[index]][total_column], 'v': regional[group][index]}
    for index in range(2):  # Georgia's types add up to its total: the "other" column takes the remainder
        row = rows[pairs['total'][index]]
        others = [c for type_id, c in column_of.items() if type_id != 'other' and c in row and row[c]['k'] == 'n']
        row[column_of['other']]['v'] = row[total_column]['v'] - sum((row[c]['v'] for c in others), Decimal(0))
    book[str(last + 1)] = rows
    return write_book(book)


def _replace_member(zip_bytes, code, member):
    out = io.BytesIO()
    with ZipFile(io.BytesIO(zip_bytes)) as source, ZipFile(out, 'w', ZIP_DEFLATED) as target:
        for info in source.infolist():
            data = source.read(info)
            target.writestr(info.filename, member if info.filename.rsplit('/', 1)[-1].startswith(code) else data)
    return out.getvalue()


# ---- The price workbooks -------------------------------------------------------------------------------------------------

def add_fourth_quarter(data, places):
    """Every sheet whose last year prints three quarters gets the fourth: the third quarter's values times 1.1."""
    book = read_book(data, 'prices')
    for rows in book.values():
        year_row = next(n for n, cells in rows.items() if sum(1 for cell in cells.values() if cell['k'] == 'n' and 1990 < cell['v'] < 2100) >= 3)
        quarter_row = year_row + 1
        years = {_number(c): int(cell['v']) for c, cell in rows[year_row].items() if cell['k'] == 'n' and 1990 < cell['v'] < 2100}
        start = max(years)
        columns = [c for c in sorted(rows[quarter_row], key=_number) if _number(c) >= start]
        if [_text(rows[quarter_row][c]) for c in columns] != ['I', 'II', 'III']:
            continue
        new, third = _letters(_number(columns[-1]) + 1), columns[-1]
        label = rows[quarter_row][third]['v']
        rows[quarter_row][new] = {'k': 's', 'v': 'IV' + (' ' if label.endswith(' ') else ''), 'f': ''}
        number = quarter_row + 1
        while _text(rows.get(number, {}).get('A')):
            rows[number][new] = _scaled(rows[number][third], places)
            number += 1
    return write_book(book)


# ---- The repository ------------------------------------------------------------------------------------------------------

def update_archive_rows(root, changed):
    """Sets the sha and size in the source-archives rows of the files in `changed` ({repository path: new bytes})."""
    archive = Path(root) / ARCHIVE
    rows = list(csv.reader(io.StringIO(archive.read_text(encoding='utf-8-sig'), newline='')))
    header = rows[0]
    for row in rows[1:]:
        data = changed.get(row[header.index('repository_source_path')])
        if data is not None:
            row[header.index('sha256')], row[header.index('byte_size')] = hashlib.sha256(data).hexdigest(), str(len(data))
    out = io.StringIO()
    csv.writer(out, lineterminator='\n').writerows(rows)
    archive.write_bytes(b'\xef\xbb\xbf' + out.getvalue().encode('utf-8'))


def extend_root(root):
    """Rewrites the workbooks and zips under `root` (a repository layout) and the sha and size in their source-archives rows."""
    changed, package = {}, Path(root) / PACKAGE

    def write(relative, data):
        (package / relative).write_bytes(data)
        changed[(PACKAGE / relative).as_posix()] = data

    regional = {}
    for relative, measure in zip(REGIONAL_FILES, ('permits', 'completed')):
        data, regional[measure], _ = add_regional_year((package / relative).read_bytes())
        write(relative, data)
    for zip_relative, (code, folder) in TYPE_FILES.items():
        measure = 'permits' if 'Permissions' in zip_relative else 'completed'
        member = next(p for p in (package / folder).glob(f'{code}*.xls'))
        data = add_type_year(member.read_bytes(), regional[measure])
        write(member.relative_to(package).as_posix(), data)
        write(zip_relative, _replace_member((package / zip_relative).read_bytes(), code, data))
    for relative, places in PRICE_FILES.items():
        write(relative, add_fourth_quarter((package / relative).read_bytes(), places))
    update_archive_rows(root, changed)


if __name__ == '__main__':
    extend_root(sys.argv[1])
