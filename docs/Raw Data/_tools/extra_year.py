"""Test helper: a copy of an archived .xlsx workbook with one more year, as Geostat would publish it next.

Used by the research packages' tests to prove a recipe serves a new year without code changes (automatic data
updates, phase 4: docs/superpowers/specs/2026-12-10-society-recipes-update-design.md). Standard library only.

On each selected sheet it finds the year heading: a row whose cells right of column A hold at least three years
(years across, the usual Geostat layout), or else a column holding at least three years in consecutive rows (years
down). It inserts one column right of the last year column (or one row below the last year row), shifting later cells,
merged ranges and the sheet dimension. The new heading is the last year + 1, written the way the old one was (number,
shared string or inline string, its other text kept, as in "2025*"). Every other new cell is a copy of the cell of the
last year in the same row (or column), so totals still add up and every value can be re-read from its cell.

    from extra_year import add_year_column
    bigger = add_year_column(Path('official/Main.xlsx').read_bytes())          # every sheet
    bigger = add_year_column(data, sheet='Table 2')                             # one sheet, by name

    python3 -I extra_year.py <in.xlsx> <out.xlsx> [--sheet NAME]
"""

import argparse
import html
import io
import re
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

sys.dont_write_bytecode = True

YEAR = re.compile(r'(?<!\d)(19[5-9]\d|20\d\d)(?!\d)')
CELL = re.compile(r'<c\b([^>]*?)(?:/>|>(.*?)</c>)', re.S)
ROW = re.compile(r'<row\b([^>]*?)(?:/>|>(.*?)</row>)', re.S)
REF = re.compile(r'^([A-Z]+)(\d+)$')


def _col_number(letters):
    n = 0
    for ch in letters:
        n = n * 26 + ord(ch) - 64
    return n


def _col_letters(n):
    out = ''
    while n:
        n, rem = divmod(n - 1, 26)
        out = chr(65 + rem) + out
    return out


def _attr(attrs, name):
    m = re.search(rf'\b{name}="([^"]*)"', attrs)
    return m.group(1) if m else None


def _shared_strings(zf):
    if 'xl/sharedStrings.xml' not in zf.namelist():
        return None, []
    xml = zf.read('xl/sharedStrings.xml').decode('utf-8')
    items = re.findall(r'<si>(.*?)</si>', xml, re.S)
    return xml, [html.unescape(''.join(re.findall(r'<t[^>]*>(.*?)</t>', item, re.S))) for item in items]


def _cell_text(attrs, body, strings):
    kind = _attr(attrs, 't')
    body = body or ''
    if kind == 's':
        m = re.search(r'<v>(\d+)</v>', body)
        return strings[int(m.group(1))] if m else ''
    if kind == 'inlineStr':
        return html.unescape(''.join(re.findall(r'<t[^>]*>(.*?)</t>', body, re.S)))
    m = re.search(r'<v>(.*?)</v>', body, re.S)
    return html.unescape(m.group(1)) if m else ''


def _year_of(text):
    """The year a heading cell names: '2025', '2025*', '2025 1)'; None for anything else (a quarter, a range)."""
    text = text.strip()
    m = re.fullmatch(r'(19[5-9]\d|20\d\d)(?:\.0)?\s*(?:\*+|\d\)|\(\d\))?', text)
    return int(m.group(1)) if m else None


def _sheet_paths(zf):
    workbook = zf.read('xl/workbook.xml').decode('utf-8')
    rels = zf.read('xl/_rels/workbook.xml.rels').decode('utf-8')
    targets = {_attr(a, 'Id'): _attr(a, 'Target') for a in re.findall(r'<Relationship\b([^>]*)/?>', rels)}
    out = []
    for attrs in re.findall(r'<sheet\b([^>]*)/?>', workbook):
        target = targets[_attr(attrs, 'r:id')].lstrip('/')
        out.append((html.unescape(_attr(attrs, 'name')), target if target.startswith('xl/') else f'xl/{target}'))
    return out


def _parse_cells(xml, strings):
    """{(column number, row number): (attrs, body, text)} for every cell of the sheet."""
    cells = {}
    for m in CELL.finditer(xml):
        ref = REF.match(_attr(m.group(1), 'r') or '')
        if ref:
            col, row = _col_number(ref.group(1)), int(ref.group(2))
            cells[(col, row)] = (m.group(1), m.group(2), _cell_text(m.group(1), m.group(2), strings))
    return cells


def _is_year_run(years):
    """Ascending, with at least three consecutive years somewhere (a count such as 2088 is not a heading)."""
    return years == sorted(years) and any(years[i + 1] - years[i] == 1 and years[i + 2] - years[i + 1] == 1 for i in range(len(years) - 2))


def _find_heading(cells):
    """('across', row, last-year column, year) or ('down', column, last-year row, year), or None."""
    by_row, by_col = {}, {}
    for (col, row), (_, _, text) in cells.items():
        year = _year_of(text)
        if year is not None:
            if col > 1:
                by_row.setdefault(row, []).append((col, year))
            by_col.setdefault(col, []).append((row, year))
    for row in sorted(by_row):
        found = sorted(by_row[row])
        if len(found) >= 3 and _is_year_run([y for _, y in found]):
            col, year = found[-1]
            return ('across', row, col, year)
    for col in sorted(by_col):
        found = sorted(by_col[col])
        if len(found) >= 3 and _is_year_run([y for _, y in found]):
            row, year = found[-1]
            return ('down', col, row, year)
    return None


def _shift_ref(ref, axis, after):
    m = REF.match(ref)
    col, row = _col_number(m.group(1)), int(m.group(2))
    if axis == 'across' and col > after:
        col += 1
    if axis == 'down' and row > after:
        row += 1
    return f'{_col_letters(col)}{row}'


def _new_heading(attrs, body, text, year, strings, new_strings):
    """The heading cell's xml with year + 1 in place of year, in the cell's own representation."""
    new_text = YEAR.sub(str(year + 1), text, count=1)
    kind = _attr(attrs, 't')
    if kind == 's':
        strings.append(new_text)
        new_strings.append(new_text)
        return attrs, re.sub(r'<v>\d+</v>', f'<v>{len(strings) - 1}</v>', body)
    if kind in ('inlineStr', 'str'):
        return attrs, YEAR.sub(str(year + 1), body, count=1)
    return attrs, re.sub(r'<v>[^<]*</v>', f'<v>{year + 1}</v>', body)


def _cell_xml(attrs, body, ref):
    attrs = re.sub(r'\br="[^"]*"', f'r="{ref}"', attrs)
    body = re.sub(r'<f\b[^>]*?(?:/>|>.*?</f>)', '', body or '', flags=re.S)  # a copied formula would point elsewhere
    return f'<c{attrs}/>' if not body else f'<c{attrs}>{body}</c>'


def _extend_sheet(xml, strings, new_strings):
    cells = _parse_cells(xml, strings)
    heading = _find_heading(cells)
    if heading is None:
        return xml, None
    axis, line, last, year = heading

    def row_xml(match):
        attrs, body = match.group(1), match.group(2) or ''
        row = int(_attr(attrs, 'r'))
        out_cells = []
        for cm in CELL.finditer(body):
            ref = _attr(cm.group(1), 'r')
            col = _col_number(REF.match(ref).group(1))
            out_cells.append((col, _cell_xml(cm.group(1), cm.group(2), _shift_ref(ref, axis, last))))
            if axis == 'across' and col == last:
                a, b = (cm.group(1), cm.group(2))
                if row == line:
                    a, b = _new_heading(a, b, cells[(col, row)][2], year, strings, new_strings)
                out_cells.append((col + 1, _cell_xml(a, b, f'{_col_letters(col + 1)}{row}')))
        out_cells.sort(key=lambda item: item[0])
        new_row = row + 1 if axis == 'down' and row > last else row
        attrs = re.sub(r'\br="\d+"', f'r="{new_row}"', attrs)
        if axis == 'across':
            attrs = re.sub(r'\bspans="(\d+):(\d+)"', lambda s: f'spans="{s.group(1)}:{int(s.group(2)) + 1}"', attrs)
        text = f'<row{attrs}>{"".join(x for _, x in out_cells)}</row>'
        if axis == 'down' and row == last:
            copied = []
            for cm in CELL.finditer(body):
                ref = _attr(cm.group(1), 'r')
                col = _col_number(REF.match(ref).group(1))
                a, b = cm.group(1), cm.group(2)
                if col == line:
                    a, b = _new_heading(a, b, cells[(col, row)][2], year, strings, new_strings)
                copied.append(_cell_xml(a, b, f'{_col_letters(col)}{row + 1}'))
            text += f'<row{re.sub(r"\br=\"\d+\"", f"r=\"{row + 1}\"", match.group(1))}>{"".join(copied)}</row>'
        return text

    head, sep, rest = xml.partition('<sheetData>')
    data, sep2, tail = rest.partition('</sheetData>')
    data = ROW.sub(row_xml, data)
    tail = re.sub(r'<mergeCell ref="([^"]+)"', lambda m: f'<mergeCell ref="{_widen(m.group(1), axis, last)}"', tail)
    head = re.sub(r'<dimension ref="([^"]+)"', lambda m: f'<dimension ref="{_widen(m.group(1), axis, last)}"', head)
    return head + sep + data + sep2 + tail, (axis, year + 1)


def _widen(rng, axis, last):
    """A range moved for the inserted line: parts after it shift; a range reaching the last year line grows by one."""
    def move(ref, grow):
        m = REF.match(ref)
        col, row = _col_number(m.group(1)), int(m.group(2))
        pos = col if axis == 'across' else row
        if pos > last or (grow and pos == last):
            pos += 1
        return f'{_col_letters(pos)}{row}' if axis == 'across' else f'{m.group(1)}{pos}'
    if ':' not in rng:
        return move(rng, False)
    start, end = rng.split(':')
    m = REF.match(start)
    spans_before = (_col_number(m.group(1)) if axis == 'across' else int(m.group(2))) < last
    return f'{move(start, False)}:{move(end, spans_before)}'


def add_year_column(xlsx: bytes, sheet: str | None = None) -> bytes:
    """A copy of the workbook with one more year on every selected sheet that has a year heading."""
    source = ZipFile(io.BytesIO(xlsx))
    strings_xml, strings = _shared_strings(source)
    new_strings = []
    replaced = {}
    targets = [(name, part) for name, part in _sheet_paths(source) if sheet is None or name == sheet]
    if sheet is not None and not targets:
        raise ValueError(f'no sheet named {sheet!r}')
    extended = 0
    for _, part in targets:
        xml, done = _extend_sheet(source.read(part).decode('utf-8'), strings, new_strings)
        if done:
            replaced[part] = xml.encode('utf-8')
            extended += 1
    if not extended:
        raise ValueError('no year heading found')
    if new_strings:
        added = ''.join(f'<si><t xml:space="preserve">{html.escape(s, quote=False)}</t></si>' for s in new_strings)
        xml = strings_xml.replace('</sst>', f'{added}</sst>')
        xml = re.sub(r'\buniqueCount="\d+"', f'uniqueCount="{len(strings)}"', xml)
        xml = re.sub(r'\bcount="(\d+)"', lambda m: f'count="{int(m.group(1)) + len(new_strings)}"', xml, count=1)
        replaced['xl/sharedStrings.xml'] = xml.encode('utf-8')
    out = io.BytesIO()
    with ZipFile(out, 'w', ZIP_DEFLATED) as target:
        for info in source.infolist():
            target.writestr(info, replaced.get(info.filename, source.read(info.filename)))
    return out.getvalue()


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('source')
    parser.add_argument('target')
    parser.add_argument('--sheet')
    args = parser.parse_args(argv)
    Path(args.target).write_bytes(add_year_column(Path(args.source).read_bytes(), args.sheet))


if __name__ == '__main__':
    main(sys.argv[1:])
