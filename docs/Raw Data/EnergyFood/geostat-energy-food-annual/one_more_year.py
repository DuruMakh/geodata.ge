"""Test helper: the archived energy and food workbooks the recipe reads, with one more year, as Geostat would publish it next.

Used by the web app's energy and food tests to prove the recipe serves a new year with no code edit. Standard library only.

The energy balance is a page and two files per year, so a new energy balance year is new files, not a new column: the last
year's aggregated balance and electricity workbooks are copied under the next year's names with every number times 1.1 (each
balance identity stays true, as a sum of parts scaled alike) and the year in the printed title changed; a page capture is
copied; one row is added to balance-years.csv; and the three files get source-archives rows, as the archive step leaves them.
The food balance sheets and the six farming workbooks do gain a column, through `_tools/extra_year.py` (a copy of the last
year's column under the next year's heading, so every sum check stays true). Their archive rows get the new size and hash.

    python3 -I one_more_year.py <repository root> [--drop-star] [--note]

--drop-star  Geostat has dropped the star from last year's heading (the farm output of the year before is final) while the new
             year keeps its star: the "2025*" of the farm output becomes "2025" next to "2026*".
--note       The new year's two balance workbooks carry the note "* Preliminary data." in their first sheets.

The efficiency workbook, which only cross-checks the balance totals, is rewritten to end with the last balance year before the
new one, as its next edition would (it may trail the newest balance year by one year, never by two). Python cannot write .xls,
so the copy is an .xlsx under the same name, holding the two ktoe rows the check reads, taken from the package's CSV.
"""

import csv
import hashlib
import importlib.util
import io
import re
import sys
from decimal import Decimal
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

sys.dont_write_bytecode = True
PACKAGE = Path('docs/Raw Data/EnergyFood/geostat-energy-food-annual')
ARCHIVE = Path('data/methodology/source-archives/energy-food.csv')
FACTOR = Decimal('1.1')
RETRIEVED_AT = '2027-01-15'
GROWN = ['official/food-balance-sheets.xlsx', 'official/farming-general.xlsx', 'official/farming-annual-crops.xlsx',
         'official/farming-permanent-crops.xlsx', 'official/farming-livestock-numbers.xlsx',
         'official/farming-livestock-products.xlsx', 'official/farming-prices.xlsx']

_spec = importlib.util.spec_from_file_location('extra_year', Path(__file__).resolve().parents[2] / '_tools' / 'extra_year.py')
extra_year = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(extra_year)


def read_csv(path):
    with open(path, encoding='utf-8-sig', newline='') as handle:
        return list(csv.DictReader(handle))


def write_csv(path, rows, fields, bom=True):
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fields, lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)
    Path(path).write_bytes((b'\xef\xbb\xbf' if bom else b'') + buffer.getvalue().encode('utf-8'))


def edit_workbook(data, edits):
    """The workbook with `edits` ({part: function of its text}) applied to the parts they name."""
    source = ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with ZipFile(out, 'w', ZIP_DEFLATED) as target:
        for info in source.infolist():
            content = source.read(info.filename)
            if info.filename in edits:
                content = edits[info.filename](content.decode('utf-8')).encode('utf-8')
            target.writestr(info, content)
    return out.getvalue()


def scale(xml):
    """Every plain number of a worksheet times 1.1: a stored decimal token stays a plain decimal."""
    def cell(match):
        attrs, body = match.group(1), match.group(2)
        if body is None or re.search(r'\bt="(?!n")', attrs):
            return match.group(0)
        value = re.search(r'<v>([^<]*)</v>', body)
        if not value:
            return match.group(0)
        original = Decimal(value.group(1))
        # Keep the decimals the source prints, as a published table does: a General cell holds the value it shows.
        places = Decimal(1).scaleb(min(original.as_tuple().exponent, 0))
        scaled = format((original * FACTOR).quantize(places), 'f')
        return f'<c{attrs}>{body.replace(value.group(0), f"<v>{scaled}</v>")}</c>'
    return re.sub(r'<c\b([^>]*?)(?:/>|>(.*?)</c>)', cell, xml, flags=re.S)


def with_note(xml):
    """A note in a row below the table, as Geostat prints "* Preliminary data." under a table."""
    last = max(int(number) for number in re.findall(r'<row\b[^>]*\br="(\d+)"', xml))
    note = f'<row r="{last + 2}"><c r="A{last + 2}" t="inlineStr"><is><t>* Preliminary data.</t></is></c></row>'
    return xml.replace('</sheetData>', f'{note}</sheetData>')


def next_balance_year(root, note):
    """The last balance year's two workbooks and page capture copied as the next year's; returns the new rows for the archive."""
    years = root / PACKAGE / 'balance-years.csv'
    rows = read_csv(years)
    last, year = rows[-1], int(rows[-1]['year']) + 1
    new = {'year': str(year)}
    for column in ('category_page_en', 'category_page_ka'):
        new[column] = re.sub(r'(categories/)(\d+)$', lambda m: f'{m.group(1)}{int(m.group(2)) + 1}', last[column])
    archived = read_csv(root / ARCHIVE)
    by_path = {row['repository_source_path']: row for row in archived}
    added = []
    for kind, sheets in (('aggregated', ('KTOE',)), ('electricity', ('GWH&amp;TJ', 'KTOE'))):
        old_file = last[f'{kind}_file']
        new_file = old_file.replace(str(year - 1), str(year))
        new[f'{kind}_file'] = new_file
        data = (root / PACKAGE / old_file).read_bytes()
        names = dict(extra_year._sheet_paths(ZipFile(io.BytesIO(data))))
        edits = {'xl/sharedStrings.xml': lambda text: re.sub(rf'(OF GEORGIA|AND HEAT), {year - 1}', rf'\1, {year}', text)}
        # The sheets the recipe reads: the numbers are scaled, and a note may be added.
        for name in ('KTOE', 'GWH&TJ'):
            part = names.get(name) or names.get(name.replace('&', '&amp;'))
            if part:
                edits[part] = (lambda text: with_note(scale(text))) if note else scale
        data = edit_workbook(data, edits)
        (root / PACKAGE / new_file).write_bytes(data)
        old = by_path[f'{PACKAGE.as_posix()}/{old_file}']
        added.append(archive_row(old, f'geostat_energy_balance_{year}_{kind}', year, new_file, data))
    page_file = f'official/energy-balance-page-{year}.html'
    page = (root / PACKAGE / f'official/energy-balance-page-{year - 1}.html').read_bytes()
    (root / PACKAGE / page_file).write_bytes(page)
    added.append(archive_row(by_path[f'{PACKAGE.as_posix()}/official/energy-balance-page-{year - 1}.html'],
                             f'geostat_energy_balance_page_{year}', year, page_file, page))
    fields = list(rows[0])
    write_csv(years, rows + [new], fields, bom=False)
    return archived, added


def efficiency_through(root, last):
    """An .xlsx standing in for the efficiency workbook's next edition: sheet "Energy efficiency", the years 2013 to `last` across
    row 1, and the ktoe rows of total primary energy supply and final energy consumption, the balance totals of those years."""
    rows = read_csv(root / PACKAGE / 'energy-food-annual.csv')
    total = lambda indicator: {int(row['year']): row['value'] for row in rows if row['indicator_id'] == indicator}
    supply, final, years = total('energy.supply.total'), total('energy.final.total'), range(2013, last + 1)
    letter = lambda index: extra_year._col_letters(index + 1)
    cell = lambda ref, value, text: f'<c r="{ref}" t="inlineStr"><is><t>{value}</t></is></c>' if text else f'<c r="{ref}"><v>{value}</v></c>'
    sheet_rows = [['Indicator', 'Unit', *years], ['Total primary energy supply', 'ktoe', *(supply[y] for y in years)],
                  ['Final energy consumption', 'ktoe', *(final[y] for y in years)]]
    body = ''.join(f'<row r="{n}">' + ''.join(cell(f'{letter(i)}{n}', v, i < 2) for i, v in enumerate(values)) + '</row>' for n, values in enumerate(sheet_rows, 1))
    main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    relationships = 'http://schemas.openxmlformats.org/package/2006/relationships'
    office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    parts = {
        '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
        '_rels/.rels': f'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="{relationships}"><Relationship Id="rId1" Type="{office}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        'xl/workbook.xml': f'<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="{main}" xmlns:r="{office}"><sheets><sheet name="Energy efficiency" sheetId="1" r:id="rId1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': f'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="{relationships}"><Relationship Id="rId1" Type="{office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': f'<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="{main}"><dimension ref="A1:{letter(len(years) + 1)}3"/><sheetData>{body}</sheetData></worksheet>',
    }
    out = io.BytesIO()
    with ZipFile(out, 'w', ZIP_DEFLATED) as archive:
        for name, content in parts.items():
            info = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))  # a fixed date: the fixture is the same bytes on every run
            info.compress_type = ZIP_DEFLATED
            archive.writestr(info, content)
    return out.getvalue()


def archive_row(old, source_id, year, local_file, data):
    """A source-archives row for a new file, copied from the row of the year before."""
    name = Path(local_file).name
    row = dict(old)
    if local_file.endswith('.html'):
        url = re.sub(r'(categories/)(\d+)(/.*)-\d{4}$', lambda m: f'{m.group(1)}{int(m.group(2)) + 1}{m.group(3)}-{year}', old['official_url_or_archive_url'])
    else:
        url = re.sub(r'/media/\d+/.*$', lambda _: f"/media/9{year}{len(local_file) % 10}/{old['official_filename'].replace(str(year - 1), str(year))}", old['official_url_or_archive_url'])
    row['official_url_or_archive_url'] = url
    row.update(source_id=source_id, year=str(year), repository_source_path=f'{PACKAGE.as_posix()}/{local_file}',
               public_download_path=f'downloads/methodology/energy-food/files/{name}' + ('.txt' if name.endswith('.html') else ''),
               official_filename=old['official_filename'].replace(str(year - 1), str(year)),
               display_title_ka=old['display_title_ka'].replace(str(year - 1), str(year)),
               byte_size=str(len(data)), sha256=hashlib.sha256(data).hexdigest(), retrieved_at=RETRIEVED_AT)
    return row


def main(argv):
    root = Path(argv[0]).resolve()
    drop_star, note = '--drop-star' in argv, '--note' in argv
    last_balance_year = int(read_csv(root / PACKAGE / 'balance-years.csv')[-1]['year'])
    archived, added = next_balance_year(root, note)
    by_path = {row['repository_source_path']: row for row in archived}
    efficiency = efficiency_through(root, last_balance_year)
    (root / PACKAGE / 'official/energy-efficiency.xls').write_bytes(efficiency)
    by_path[f'{PACKAGE.as_posix()}/official/energy-efficiency.xls'].update(byte_size=str(len(efficiency)), sha256=hashlib.sha256(efficiency).hexdigest())
    for relative in GROWN:
        data = extra_year.add_year_column((root / PACKAGE / relative).read_bytes())
        (root / PACKAGE / relative).write_bytes(data)
        row = by_path[f'{PACKAGE.as_posix()}/{relative}']
        row.update(byte_size=str(len(data)), sha256=hashlib.sha256(data).hexdigest())
    if drop_star:
        # The star leaves the year before the new one: the heading "<year>*" that is followed by "<year + 1>*".
        for relative in GROWN:
            data = (root / PACKAGE / relative).read_bytes()
            text = ZipFile(io.BytesIO(data)).read('xl/sharedStrings.xml').decode('utf-8')
            stars = sorted({int(year) for year in re.findall(r'<t[^>]*>(\d{4})\*</t>', text)})
            if len(stars) >= 2:
                data = edit_workbook(data, {'xl/sharedStrings.xml': lambda text, year=stars[-2]: text.replace(f'>{year}*<', f'>{year}<')})
                (root / PACKAGE / relative).write_bytes(data)
                row = by_path[f'{PACKAGE.as_posix()}/{relative}']
                row.update(byte_size=str(len(data)), sha256=hashlib.sha256(data).hexdigest())
    fields = list(archived[0])
    write_csv(root / ARCHIVE, archived + added, fields)


if __name__ == '__main__':
    main(sys.argv[1:])
