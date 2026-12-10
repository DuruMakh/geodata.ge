"""Test helper: the archived goods workbooks with one more year, as Geostat would publish it next.

Used by test_prepare.py and the web app's trade tests to prove the recipe serves a new year with no code edit.
Standard library only.

- The national overview (FTrade) already prints the current year as a starred part-year column ("2026*", January to
  the latest month). Its monthly cells are filled with the last whole year's, and its annual cells with that year's
  totals, so the starred column becomes a whole year that still adds up: Geostat's January edition. With --final the
  star is dropped too, as in a later edition that confirms the year. The shared extra-year helper does not fit this
  sheet: it would copy the part-year column, which is the last heading it finds.
- Every other goods annual sheet that reaches the last year ("...-2025-years", and the regional SITC tables) gets one
  more year column from docs/Raw Data/_tools/extra_year.py, a copy of the last year's, and a sheet named after the
  last year is renamed after the new one ("1995-2025-years" -> "1995-2026-years"). Services are left as they are.

Each changed file's size and hash are then written where an archived file's are recorded: its source-archives row
(data/methodology/source-archives/trade.csv), or, for a file archived by hand with no row, the package's manifests.

    python3 -I one_more_year.py <repository root> [--final]
"""

import argparse
import csv
import hashlib
import importlib.util
import io
import json
import re
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

sys.dont_write_bytecode = True

_spec = importlib.util.spec_from_file_location('extra_year', Path(__file__).resolve().parents[3] / '_tools' / 'extra_year.py')
_shared = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_shared)

PACKAGE = Path('docs/Raw Data/Trade/geostat-external-trade/2026-10-07')
ARCHIVE = Path('data/methodology/source-archives/trade.csv')
OVERVIEW = 'official/FTrade_1995-2026.xlsx'


def _rewrite(xlsx: bytes, parts: dict) -> bytes:
    source = ZipFile(io.BytesIO(xlsx))
    out = io.BytesIO()
    with ZipFile(out, 'w', ZIP_DEFLATED) as target:
        for info in source.infolist():
            target.writestr(info, parts.get(info.filename, source.read(info.filename)))
    return out.getvalue()


def complete_starred_year(xlsx: bytes, final: bool = False) -> bytes:
    """The overview with its starred part-year column filled from the last whole year (and its star dropped if final)."""
    source = ZipFile(io.BytesIO(xlsx))
    _, strings = _shared._shared_strings(source)
    (_, part), = _shared._sheet_paths(source)
    xml = source.read(part).decode('utf-8')
    cells = _shared._parse_cells(xml, strings)
    heading = next(row for (col, row), (_, _, text) in cells.items() if text.strip().endswith('*') and _shared._year_of(text))
    starred = next(col for (col, row), (_, _, text) in cells.items() if row == heading and text.strip().endswith('*'))
    last = starred - 1
    year = _shared._year_of(cells[(last, heading)][2])
    if _shared._year_of(cells[(starred, heading)][2]) != year + 1:
        raise ValueError('the starred column does not follow the last whole year')
    letters, source_letters = _shared._col_letters(starred), _shared._col_letters(last)

    def fill(match):
        attrs, body = match.group(1), match.group(2) or ''
        row = int(_shared._attr(attrs, 'r'))
        if row == heading:
            if not final:
                return match.group(0)
            cell = f'<c r="{letters}{row}" s="{_shared._attr(cells[(last, row)][0], "s")}"><v>{year + 1}</v></c>'
        else:
            copied = re.search(rf'<c r="{source_letters}{row}"[^>]*?>(<v>[^<]*</v>)</c>', body)
            if not copied or _shared._attr(cells[(last, row)][0], 't') not in (None, 'n'):
                return match.group(0)
            style = _shared._attr(cells.get((starred, row), cells[(last, row)])[0], 's')
            cell = f'<c r="{letters}{row}" s="{style}">{copied.group(1)}</c>'
        body = re.sub(rf'<c r="{letters}{row}"[^>]*?(?:/>|>.*?</c>)', '', body, flags=re.S)
        ordered = sorted([m.group(0) for m in _shared.CELL.finditer(body)] + [cell],
                         key=lambda c: _shared._col_number(_shared.REF.match(_shared._attr(c[2:], 'r')).group(1)))
        return f'<row{attrs}>{"".join(ordered)}</row>'

    return _rewrite(xlsx, {part: _shared.ROW.sub(fill, xml).encode('utf-8')})


def add_year(xlsx: bytes, sheet: str) -> bytes:
    """The workbook with one more year on `sheet` (the shared helper), the sheet renamed if its name ends in the last year."""
    data = _shared.add_year_column(xlsx, sheet=sheet)
    years = list(re.finditer(r'\d{4}', sheet))
    if not years:
        return data
    renamed = sheet[:years[-1].start()] + str(int(years[-1].group()) + 1) + sheet[years[-1].end():]
    source = ZipFile(io.BytesIO(data))
    workbook = source.read('xl/workbook.xml').decode('utf-8')
    workbook = workbook.replace(f'name="{sheet}"', f'name="{renamed}"').replace(f"'{sheet}'!", f"'{renamed}'!")
    return _rewrite(data, {'xl/workbook.xml': workbook.encode('utf-8')})


def _record_new_bytes(root: Path, changed: dict):
    """Writes size and hash of each changed file ({package-relative path: bytes}) where its archive record lives."""
    archive = root / ARCHIVE
    rows = list(csv.reader(io.StringIO(archive.read_text(encoding='utf-8-sig'), newline='')))
    header = rows[0]
    archived = set()
    for row in rows[1:]:
        path = row[header.index('repository_source_path')]
        local = path.removeprefix(PACKAGE.as_posix() + '/')
        if local in changed:
            data = changed[local]
            row[header.index('sha256')], row[header.index('byte_size')] = hashlib.sha256(data).hexdigest(), str(len(data))
            archived.add(local)
    out = io.StringIO()
    csv.writer(out, lineterminator='\n').writerows(rows)
    archive.write_bytes(b'\xef\xbb\xbf' + out.getvalue().encode('utf-8'))
    package = root / PACKAGE
    for name in ('full-source-manifest', 'source-manifest'):
        records = json.loads((package / f'{name}.json').read_text(encoding='utf-8'))
        for record in records:
            data = changed.get(record['local_file'])
            if data is not None and record['local_file'] not in archived:
                record['sha256'], record['bytes'] = hashlib.sha256(data).hexdigest(), len(data)
        (package / f'{name}.json').write_bytes((json.dumps(records, indent=2, ensure_ascii=False) + '\n').replace('\n', '\r\n').encode('utf-8'))
        with (package / f'{name}.csv').open(encoding='utf-8-sig', newline='') as stream:
            fields = csv.DictReader(stream).fieldnames
        text = io.StringIO(newline='')
        writer = csv.DictWriter(text, fieldnames=fields, lineterminator='\r\n', extrasaction='ignore')
        writer.writeheader()
        writer.writerows(records)
        (package / f'{name}.csv').write_bytes(b'\xef\xbb\xbf' + text.getvalue().encode('utf-8'))


def extend_root(root, final: bool = False) -> dict:
    """Rewrites the goods workbooks under `root` (a repository layout) and their archive records; returns what changed."""
    root = Path(root)
    package = root / PACKAGE
    tables = json.loads((package / 'source-layouts.json').read_text(encoding='utf-8'))
    manifest = {r['source_id']: r['local_file'] for r in json.loads((package / 'full-source-manifest.json').read_text(encoding='utf-8'))}
    last = max(int(y) for t in tables if t['family'] != 'services' for y in t['year_columns'])
    changed = {}
    for table in tables:
        local = manifest[table['source_id']]
        if table['family'] == 'services' or max(int(y) for y in table['year_columns']) != last:
            continue
        data = changed.get(local, (package / local).read_bytes())
        if local == OVERVIEW:
            if local not in changed:
                changed[local] = complete_starred_year(data, final)
            continue
        changed[local] = add_year(data, table['source_sheet'])
    for local, data in changed.items():
        (package / local).write_bytes(data)
    _record_new_bytes(root, changed)
    return changed


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('root')
    parser.add_argument('--final', action='store_true')
    arguments = parser.parse_args()
    extend_root(arguments.root, arguments.final)
