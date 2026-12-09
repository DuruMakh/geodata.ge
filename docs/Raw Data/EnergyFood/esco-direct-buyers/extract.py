"""Reads ESCO's direct buyers of electricity, 2019-2025, from the archived yearly balance PDFs.

    python3 -I extract.py

Each Georgian balance (`official/energobalans_YYYY_geo.pdf`) has a section "პირდაპირი მომხმარებლები": its own line is the
total of all direct buyers, and each following line that starts with "-" is one buyer, twelve months then the year, in
million kWh. The words and their positions are read with poppler's `pdftotext -bbox`; every name is mapped to a reviewed id through
`company-map.csv`. Standard library only. Writes `esco-direct-buyers-annual.csv` and `validation-report.json`.
"""

import csv
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent
YEARS = list(range(2019, 2026))
TOTAL_ID = 'electricity_buyer.total'
SECTION = 'პირდაპირი მომხმარებლები'
CSV_NAME = 'esco-direct-buyers-annual.csv'
HEADERS = ['year', 'entity_id', 'value', 'value_status', 'unit', 'source_id', 'document', 'page', 'line']
NUMBER = re.compile(r'-?\d[\d,]*\.\d+')
QUOTES = re.compile('["„“”«»\']')


def normalize(name):
    """A name for lookup: quotation marks dropped, spaces collapsed."""
    return ' '.join(QUOTES.sub('', name).split())


def load_map(path):
    """`company-map.csv` as {normalized ESCO name: (id, kind)}. Two names that differ by more than spacing may share an
    id only with `evidence` (a public source confirming one company was renamed)."""
    with open(path, encoding='utf-8-sig', newline='') as handle:
        rows = list(csv.DictReader(handle))
    names, by_id = {}, {}
    for row in rows:
        key = normalize(row['esco_name'])
        if key in names:
            raise ValueError(f'Name listed twice in company-map.csv: {key}')
        if row['kind'] not in ('company', 'station') or not re.fullmatch(r'electricity_buyer\.[a-z0-9_]+', row['id']):
            raise ValueError(f'Bad company-map.csv row: {row}')
        names[key] = (row['id'], row['kind'])
        by_id.setdefault(row['id'], []).append(row)
    for entity_id, group in by_id.items():
        spellings = {normalize(row['esco_name']).replace(' ', '') for row in group}
        if len(spellings) > 1 and any(not row['evidence'].strip() for row in group):
            raise ValueError(f'{entity_id} joins different names without evidence')
        if len({row['kind'] for row in group}) > 1:
            raise ValueError(f'{entity_id} has two kinds')
    return names


WORD = re.compile(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)</word>')


def unescape(text):
    return text.replace('&quot;', '"').replace('&apos;', "'").replace('&lt;', '<').replace('&gt;', '>').replace('&amp;', '&')


def lines_of(path):
    """Each page's text lines from `pdftotext -bbox` words: (page, words left to right as (xMax, text)), plus the page's
    right edge, the largest xMax of any figure on it, which is where the right-aligned yearly column ends."""
    html = subprocess.run(['pdftotext', '-bbox', str(path), '-'], check=True, capture_output=True, text=True).stdout
    for page_number, page in enumerate(html.split('<page ')[1:], start=1):
        # The yearly column is set in another font and sits a point or two off its row, so a line gathers every word
        # within 4 points of its first word's top (rows are about 8.5 points apart).
        words = sorted((float(y_min), float(x_min), float(x_max), unescape(text)) for x_min, y_min, x_max, text in WORD.findall(page))
        rows = []
        for word in words:
            if rows and word[0] - rows[-1][0][0] < 4:
                rows[-1].append(word)
            else:
                rows.append([word])
        edge = max((x_max for _, _, x_max, text in words if NUMBER.fullmatch(text)), default=0.0)
        for row in rows:
            yield page_number, edge, [(x_max, text) for _, _, x_max, text in sorted(row, key=lambda word: word[1])]


def is_page_furniture(text):
    """Footers, the repeated title, the days row and the month header that a page break inserts into the section."""
    return ('©' in text or 'balansi' in text or 'ელექტროენერგიის ბალანსი' in text or 'დასახელება' in text
            or not re.search('[ა-ჰA-Za-z]', text) or 'მლნ.კვტსთ' in text)


def read_section(path):
    """The section's total and its buyer lines as (name as printed, yearly value, page, status). The yearly value is the
    figure in the right-hand column; ESCO leaves that column blank for a few buyers that bought in one or two months only,
    and their year is then the sum of the months printed (status `summed_months`)."""
    total, rows = None, []
    for page_number, edge, words in lines_of(path):
        text = ' '.join(word for _, word in words)
        if total is None:
            if text.startswith(SECTION):
                figures = [word for _, word in words if NUMBER.fullmatch(word)]
                if len(figures) != 13:
                    raise ValueError(f'{path.name}: section line has {len(figures)} figures')
                total = (figures[-1], page_number)
            continue
        if text.startswith('-'):
            figures = [(x_max, word) for x_max, word in words if NUMBER.fullmatch(word)]
            name = ' '.join(word for _, word in words[1:] if not NUMBER.fullmatch(word))
            if not figures or not name:
                raise ValueError(f'{path.name}: buyer line without a name or figures: {text}')
            last_x, last = figures[-1]
            if abs(last_x - edge) < 2:
                rows.append((name, last, page_number, 'printed'))
            else:
                months = sum(float(word.replace(',', '')) for _, word in figures)
                rows.append((name, f'{months:.1f}', page_number, 'summed_months'))
        elif not is_page_furniture(text):
            return total, rows
    raise ValueError(f'{path.name}: direct buyers section not found or not closed')


def analyse(names):
    """Every year's total and buyers as CSV rows, sorted by year and id. An unmapped name or two rows for one id fail."""
    out = []
    for year in YEARS:
        document = f'energobalans_{year}_geo.pdf'
        (total, total_page), rows = read_section(ROOT / 'official' / document)
        source_id = f'esco_balance_{year}_ka'
        base = {'unit': 'gwh', 'source_id': source_id, 'document': document}
        year_rows = [{'year': year, 'entity_id': TOTAL_ID, 'value': total.replace(',', ''), 'value_status': 'printed', **base, 'page': total_page, 'line': SECTION}]
        for name, value, page, status in rows:
            key = normalize(name)
            if key not in names:
                raise ValueError(f'{year}: "{key}" is not in company-map.csv')
            year_rows.append({'year': year, 'entity_id': names[key][0], 'value': value.replace(',', ''), 'value_status': status, **base, 'page': page, 'line': name})
        ids = [row['entity_id'] for row in year_rows]
        if len(ids) != len(set(ids)):
            raise ValueError(f'{year}: one id appears twice')
        buyers = [float(row['value']) for row in year_rows[1:]]
        if abs(sum(buyers) - float(total)) > 0.05 * len(buyers):
            raise ValueError(f'{year}: buyers add up to {sum(buyers):.1f}, ESCO prints {total}')
        out.extend(sorted(year_rows, key=lambda row: row['entity_id']))
    return [{key: row[key] for key in HEADERS} for row in out]


def check_manifest():
    manifest = json.loads((ROOT / 'source-manifest.json').read_text(encoding='utf-8'))
    for source in manifest:
        data = (ROOT / source['local_file']).read_bytes()
        if len(data) != source['bytes'] or hashlib.sha256(data).hexdigest() != source['sha256']:
            raise ValueError(f'Source capture mismatch: {source["local_file"]}')


def main():
    check_manifest()
    rows = analyse(load_map(ROOT / 'company-map.csv'))
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=HEADERS, lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)
    data = ('﻿' + buffer.getvalue()).encode('utf-8')
    (ROOT / CSV_NAME).write_bytes(data)
    report = {'passed': True, 'failures': [], 'rows': len(rows), 'years': YEARS, 'csv_sha256': hashlib.sha256(data).hexdigest()}
    (ROOT / 'validation-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'rows': len(rows)}))


if __name__ == '__main__':
    main()
