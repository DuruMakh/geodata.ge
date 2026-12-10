"""Test helper: the archived business workbooks the recipe reads, with one more year, as Geostat would publish it next.

Used by test_validation.py and the web app's business tests to prove the recipe serves a new year with no code edit.
Standard library only.

Survey workbooks (turnover, persons employed, investment, profit and loss): every annual table (a run of at least three
rows with a year in column A) gets one more row below its last year, the year plus one. Every number in it is the last
year's times 1.1; on the activity and size sheets the last part is then set so that the parts add up to the total exactly,
as the printed 2006-2024 rows do within rounding. Quarters printed below the annual table stay where they are.

Business demography (Main-results): the by-regions sheet gets a block for the year after the last one, and a sheet
"By kind of ec.activity -YYYY" for it, both copies of the last year's, so counts and rates stay consistent.

    python3 -I one_more_year.py <repository root>    # rewrites the five workbooks and their source-archives rows in place
"""

import csv
import hashlib
import html
import io
import re
import sys
from decimal import Decimal
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

sys.dont_write_bytecode = True

PACKAGE = Path('docs/Raw Data/Business/geostat-business-annual')
ARCHIVE = Path('data/methodology/source-archives/business.csv')
SURVEY_FILES = ['official/0502EN0101_Turnover.xlsx', 'official/0502EN0103_Number-of-persons-employed.xlsx',
                'official/0502EN0111_Investments-in-fixed-assets.xlsx', 'official/0502EN0114_Profit-and-loss.xlsx']
DEMOGRAPHY_FILE = 'official/Main-results.xlsx'
FACTOR = Decimal('1.1')
ROW = re.compile(r'<row\b([^>]*?)(?:/>|>(.*?)</row>)', re.S)
CELL = re.compile(r'<c\b([^>]*?)(?:/>|>(.*?)</c>)', re.S)


def _attr(attrs, name):
    found = re.search(rf'\b{name}="([^"]*)"', attrs)
    return found.group(1) if found else None


def _column(letters):
    number = 0
    for char in letters:
        number = number * 26 + ord(char) - 64
    return number


def _number(attrs, body):
    """The numeric value of a plain number cell, else None."""
    if _attr(attrs, 't') not in (None, 'n'):
        return None
    found = re.search(r'<v>([^<]+)</v>', body or '')
    return Decimal(found.group(1)) if found else None


def _shift(xml, after, by=1):
    """The sheet XML with every row and cell below row `after` moved down by `by`, and the references that name them."""
    def move(match):
        number = int(match.group(2))
        return f'{match.group(1)}{number + by if number > after else number}'
    xml = re.sub(r'(<row\b[^>]*?\br=")(\d+)', move, xml)
    xml = re.sub(r'(<c\b[^>]*?\br="[A-Z]+)(\d+)', move, xml)
    xml = re.sub(r'(<mergeCell ref=")([^"]+)', lambda m: m.group(1) + re.sub(r'([A-Z]+)(\d+)', lambda c: f'{c.group(1)}{int(c.group(2)) + by if int(c.group(2)) > after else int(c.group(2))}', m.group(2)), xml)
    xml = re.sub(r'(<dimension ref="[A-Z]+\d+:[A-Z]+)(\d+)', lambda m: f'{m.group(1)}{int(m.group(2)) + by}', xml)
    return xml


def _rows(xml):
    return {int(_attr(m.group(1), 'r')): m for m in ROW.finditer(xml)}


def _annual_blocks(xml):
    """[(first row, last row)] of each run of at least three rows holding a whole year in column A."""
    years = {}
    for number, row in _rows(xml).items():
        for cell in CELL.finditer(row.group(2) or ''):
            if re.fullmatch(r'A\d+', _attr(cell.group(1), 'r') or ''):
                value = _number(cell.group(1), cell.group(2))
                if value is not None and value == int(value) and 1990 <= value <= 2100:
                    years[number] = int(value)
    blocks, run = [], []
    for number in sorted(years):
        if run and (number != run[-1] + 1 or years[number] != years[run[-1]] + 1):
            blocks.append(run)
            run = []
        run.append(number)
    blocks.append(run)
    return [(run[0], run[-1]) for run in blocks if len(run) >= 3]


def _extend_survey_sheet(xml, balance):
    for _, last in reversed(_annual_blocks(xml)):
        source = _rows(xml)[last]
        cells, numbers = [], []
        for cell in CELL.finditer(source.group(2)):
            attrs, body = cell.group(1), cell.group(2)
            column = re.fullmatch(r'([A-Z]+)\d+', _attr(attrs, 'r')).group(1)
            value = _number(attrs, body)
            if column == 'A':
                new = str(int(value) + 1)
            elif value is not None:
                new = str(value * FACTOR)
                numbers.append(len(cells))
            else:
                new = None
            cells.append([attrs, body, new, column])
        if balance and len(numbers) > 2:  # a total and its parts: the last part takes up what rounding left over
            total, parts = Decimal(cells[numbers[0]][2]), [Decimal(cells[i][2]) for i in numbers[1:-1]]
            cells[numbers[-1]][2] = str(total - sum(parts))
        out = []
        for attrs, body, new, column in cells:
            attrs = re.sub(r'\br="[A-Z]+\d+"', f'r="{column}{last + 1}"', attrs)
            out.append(f'<c{attrs}><v>{new}</v></c>' if new is not None else (f'<c{attrs}>{body}</c>' if body else f'<c{attrs}/>'))
        row_attrs = re.sub(r'\br="\d+"', f'r="{last + 1}"', source.group(1))
        xml = _shift(xml, last)
        xml = _insert_after(xml, last, f'<row{row_attrs}>{"".join(out)}</row>')
    return xml


def _insert_after(xml, number, row):
    end = _rows(xml)[number].end()
    return xml[:end] + row + xml[end:]


def _sheets(archive):
    workbook = archive.read('xl/workbook.xml').decode('utf-8')
    rels = archive.read('xl/_rels/workbook.xml.rels').decode('utf-8')
    targets = {_attr(a, 'Id'): _attr(a, 'Target') for a in re.findall(r'<Relationship\b([^>]*?)/?>', rels)}
    found = []
    for attrs in re.findall(r'<sheet\b([^>]*?)/>', workbook):
        target = targets[_attr(attrs, 'r:id')].lstrip('/')
        found.append((html.unescape(_attr(attrs, 'name')), target if target.startswith('xl/') else f'xl/{target}'))
    return found


def _write(entries):
    out = io.BytesIO()
    with ZipFile(out, 'w', ZIP_DEFLATED) as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    return out.getvalue()


def add_survey_year(data):
    """A survey workbook with one more annual row in every annual table."""
    with ZipFile(io.BytesIO(data)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
        for name, path in _sheets(archive):
            if not name.casefold().startswith(('by kind', 'by enterprise size', 'by region')):
                continue  # The other sheets are not read.
            xml = entries[path].decode('utf-8')
            if '<f>' in xml or '<f ' in xml:
                raise ValueError(f'{name} holds formulas')
            entries[path] = _extend_survey_sheet(xml, name.casefold().startswith(('by kind', 'by enterprise size'))).encode('utf-8')
    return _write(entries)


def add_demography_year(data):
    """Main-results with a by-regions block and an activity sheet for the year after the last one, copies of the last year's."""
    with ZipFile(io.BytesIO(data)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
        sheets = _sheets(archive)
        strings = [html.unescape(''.join(re.findall(r'<t[^>]*>(.*?)</t>', item, re.S)))
                   for item in re.findall(r'<si>(.*?)</si>', entries['xl/sharedStrings.xml'].decode('utf-8'), re.S)]
    activity = {int(m.group(1)): path for name, path in sheets if (m := re.fullmatch(r'By kind of ec\.activity\s*-\s*(\d{4})', name))}
    year = max(activity)
    # By regions: the block of the last year (its year row down to the row before the next year row) is copied above itself.
    path = next(path for name, path in sheets if name == 'By regions')
    xml = entries[path].decode('utf-8')
    rows = _rows(xml)
    valued = {n: [c for c in CELL.finditer(row.group(2) or '') if '<v>' in (c.group(2) or '')] for n, row in rows.items()}
    year_rows = [n for n, cells in valued.items() if len(cells) == 1 and re.search(r'r="C\d+"', cells[0].group(1))]
    start = next(n for n in year_rows if re.search(rf'<v>{year}</v>', valued[n][0].group(2)))
    footnote = min(n for n in rows if n > start and _label(rows[n], strings).startswith('*'))
    end = min([n for n in year_rows if n > start] + [footnote])
    height = end - start
    block = [rows[n] for n in range(start, end)]
    xml = _shift(xml, start - 1, height)
    copies = []
    for offset, row in enumerate(block):
        number = start + offset
        text = re.sub(r'(<c\b[^>]*?\br="[A-Z]+)\d+', lambda m: f'{m.group(1)}{number}', row.group(0))
        text = re.sub(r'(<row\b[^>]*?\br=")\d+', lambda m: f'{m.group(1)}{number}', text)
        if offset == 0:
            text = re.sub(r'<v>\d+</v>', f'<v>{year + 1}</v>', text) if 't="s"' not in text else re.sub(
                r'(<c\b[^>]*?) t="s"([^>]*>)<v>\d+</v>', rf'\1 t="n"\2<v>{year + 1}</v>', text)
        copies.append(text)
    first = _rows(xml)[start + height]
    xml = xml[:first.start()] + ''.join(copies) + xml[first.start():]
    entries[path] = xml.encode('utf-8')
    # The activity sheet of the last year, copied as a new sheet with its title changed.
    sheet_xml = entries[activity[year]].decode('utf-8')
    sheet_xml = re.sub(r'<pageSetup\b[^>]*/>', '', sheet_xml)
    title = next(m for m in CELL.finditer(sheet_xml) if re.search(r'r="B[123]"', m.group(1)) and 't="s"' in m.group(1)
                 and strings[int(re.search(r'<v>(\d+)</v>', m.group(2)).group(1))].endswith(f'{year} year'))
    text = strings[int(re.search(r'<v>(\d+)</v>', title.group(2)).group(1))].replace(f'{year} year', f'{year + 1} year')
    replaced = re.sub(r' t="s"', ' t="inlineStr"', title.group(1))
    sheet_xml = sheet_xml.replace(title.group(0), f'<c{replaced}><is><t>{html.escape(text)}</t></is></c>')
    numbers = [int(re.fullmatch(r'xl/worksheets/sheet(\d+)\.xml', n).group(1)) for n in entries if re.fullmatch(r'xl/worksheets/sheet\d+\.xml', n)]
    new_path = f'xl/worksheets/sheet{max(numbers) + 1}.xml'
    entries[new_path] = sheet_xml.encode('utf-8')
    entries['[Content_Types].xml'] = entries['[Content_Types].xml'].replace(
        b'</Types>', f'<Override PartName="/{new_path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'.encode())
    entries['xl/_rels/workbook.xml.rels'] = entries['xl/_rels/workbook.xml.rels'].replace(
        b'</Relationships>', f'<Relationship Id="rIdNext{year + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/{new_path.split("/")[-1]}"/></Relationships>'.encode())
    ids = [int(i) for i in re.findall(r'sheetId="(\d+)"', entries['xl/workbook.xml'].decode('utf-8'))]
    entries['xl/workbook.xml'] = entries['xl/workbook.xml'].replace(
        b'</sheets>', f'<sheet name="By kind of ec.activity -{year + 1}" sheetId="{max(ids) + 1}" r:id="rIdNext{year + 1}"/></sheets>'.encode())
    return _write(entries)


def _label(row, strings):
    cell = next((c for c in CELL.finditer(row.group(2) or '') if re.search(r'r="B\d+"', c.group(1))), None)
    if cell is None:
        return ''
    found = re.search(r'<v>(\d+)</v>', cell.group(2) or '')
    return strings[int(found.group(1))] if found and 't="s"' in cell.group(1) else ''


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
    """Rewrites the five workbooks under `root` (a repository layout) and the sha and size in their source-archives rows."""
    changed = {}
    for relative in [*SURVEY_FILES, DEMOGRAPHY_FILE]:
        path = Path(root) / PACKAGE / relative
        data = add_demography_year(path.read_bytes()) if relative == DEMOGRAPHY_FILE else add_survey_year(path.read_bytes())
        path.write_bytes(data)
        changed[(PACKAGE / relative).as_posix()] = data
    update_archive_rows(root, changed)


if __name__ == '__main__':
    extend_root(sys.argv[1])
