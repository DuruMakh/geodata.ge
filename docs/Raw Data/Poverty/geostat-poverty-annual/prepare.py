"""Reproduce and check the annual poverty and Gini research package from its preserved sources.

Uses Python's standard library only. Never downloads sources or serves product data.
The worksheet reader and CSV writer are reused from the unemployment package, as the wages package does.

    python3 prepare.py           # rebuild every generated file
    python3 prepare.py --check   # fail if a committed generated file differs from a rebuild
"""

import argparse
from collections import defaultdict
import csv
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import importlib.util
import json
from pathlib import Path
import sys


sys.dont_write_bytecode = True  # Loading the shared reader must not write caches into the other package.
ROOT = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location(
    'unemployment_prepare', ROOT.parents[1] / 'Unemployment' / 'geostat-labour-force-annual' / 'prepare.py')
_shared = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_shared)
clean, csv_bytes, read_sheet = _shared.clean, _shared.csv_bytes, _shared.read_sheet

# Where each archived file came from and when: the topic's source-archives rows, which the update tool rewrites when Geostat
# re-uploads a file (docs/data-methodology/source-updates.md, "Loading a change").
ARCHIVE = ROOT.parents[3] / 'data' / 'methodology' / 'source-archives' / 'poverty.csv'
PAGE = 'https://www.geostat.ge/en/modules/categories/192/living-conditions'
PAGE_CAPTURE = 'official/poverty-page-2026-10-10.html'
PUBLISHER = 'National Statistics Office of Georgia (Geostat)'
XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
# (source ID, title, local file, content type). Their addresses and retrieval dates are in ARCHIVE.
SOURCES = [
    ('geostat_poverty_absolute', 'Share of population under absolute poverty line', 'official/302-absolute-poverty.xlsx', XLSX),
    ('geostat_poverty_relative', 'Relative poverty indicators', 'official/301-relative-poverty.xlsx', XLSX),
    ('geostat_poverty_international', 'Proportion of the population living below the international poverty line (2021 PPP)', 'official/304-international-poverty-2021ppp.xlsx', XLSX),
    ('geostat_gini', 'Gini coefficients', 'official/303-gini-coefficients.xlsx', XLSX),
    ('geostat_poverty_source_page', 'Poverty and Gini Coefficients (English source page)', PAGE_CAPTURE, 'text/html; charset=UTF-8'),
    ('geostat_poverty_metadata_2026', 'Metadata: absolute and relative poverty indicators and Gini coefficients (25 May 2026)', 'official/poverty-metadata-2026.pdf', 'application/pdf'),
    ('geostat_hies_metadata_2026', 'Metadata: households incomes and expenditures survey (25 May 2026)', 'official/hies-metadata-2026.pdf', 'application/pdf'),
]
FIELDS = ['year', 'indicator_id', 'group_id', 'value', 'published_value', 'unit', 'basis', 'value_status', 'source_id',
          'source_sheet', 'source_cell', 'source_label', 'source_number_format']
PRECISION = {'#,##0.0': Decimal('0.1'), '0.0': Decimal('0.1'), '0.00': Decimal('0.01')}
ABSOLUTE_COLUMNS = {'B': ('settlement.urban', 'Urban'), 'C': ('settlement.rural', 'Rural'), 'D': ('age.0_17', '0 - 17'),
                    'E': ('age.18_64', '18 - 64'), 'F': ('age.65_plus', '65 +'), 'G': ('sex.female', 'Female'),
                    'H': ('sex.male', 'Male'), 'I': ('georgia', 'Georgia')}
RELATIVE_BLOCKS = {'Share of population under 60 percent of the median consumption': 'poverty.relative_60',
                   'Share of population under 40 percent of the median consumption': 'poverty.relative_40'}
RELATIVE_GROUPS = {'Urban': 'settlement.urban', 'Rural': 'settlement.rural', 'Georgia': 'georgia'}
INTERNATIONAL_ROWS = {'Poverty headcount ratio at $3.0 a day (2021 PPP) (Extreme poverty rate)': 'poverty.international_300',
                      'Poverty headcount ratio at $4.2 a day (2021 PPP)': 'poverty.international_420',
                      'Poverty headcount ratio at $8.3 a day (2021 PPP)': 'poverty.international_830'}
GINI_COLUMNS = {'B': ('gini.total_income', 'By total incomes1'), 'C': ('gini.cash_inflows', 'By total cash inflows2'),
                'D': ('gini.total_inflows', 'By total inflows3'), 'E': ('gini.consumption_expenditure', 'By total consumption expenditures4'),
                'F': ('gini.cash_expenditure', 'By total cash expenditures5'), 'G': ('gini.total_expenditure', 'By total expenditures6')}
# Each workbook's fixed first year; its last year is the last one its heading prints a figure for (the international lines
# end a year before the others in the 2025 edition).
FIRST_YEAR = {'geostat_poverty_absolute': 2004, 'geostat_poverty_relative': 2004, 'geostat_poverty_international': 2004,
              'geostat_gini': 2006}
PLACEHOLDERS = ('…', '...', '-')  # Geostat's marks for "not published"
GROUPS = {'poverty.absolute': [group for group, _ in ABSOLUTE_COLUMNS.values()],
          'poverty.relative_60': list(RELATIVE_GROUPS.values()), 'poverty.relative_40': list(RELATIVE_GROUPS.values())}
PAGE_LINE = 'Share of population under absolute poverty line, %'  # the page capture's table: Georgia's absolute poverty
GINI_HEADLINE_2025 = '0.34'  # Geostat's 2025 release: Gini by total incomes.


def published(value, number_format):
    return str(value.quantize(PRECISION[number_format], rounding=ROUND_HALF_UP))


def _cell(sheet, row, column):
    return sheet.get(row, {}).get(column)


def _text(sheet, row, column):
    cell = _cell(sheet, row, column)
    return None if cell is None else clean(str(cell['value']))


def _observation(rows, source_id, indicator_id, group_id, year, cell, label):
    if cell is None or cell['kind'] != 'n' or cell['format'] not in PRECISION:
        raise ValueError(f'Expected a formatted number for {indicator_id}:{group_id}:{year}')
    rows.append({
        'year': year, 'indicator_id': indicator_id, 'group_id': group_id, 'value': str(cell['value']),
        'published_value': published(cell['value'], cell['format']),
        'unit': 'index' if indicator_id.startswith('gini.') else 'percent', 'basis': 'actual',
        'value_status': 'survey_estimate', 'source_id': source_id, 'source_sheet': '1', 'source_cell': cell['cell'],
        'source_label': label, 'source_number_format': cell['format']})


def _blank(cell):
    """No figure: an empty cell, or one of Geostat's placeholders."""
    return cell is None or (cell['kind'] != 'n' and clean(str(cell['value'])) in ('',) + PLACEHOLDERS)


def _expect_years(years, source_id):
    """Every year from the workbook's first year to its last, in order; anything else is a layout change."""
    if not years or years != list(range(FIRST_YEAR[source_id], FIRST_YEAR[source_id] + len(years))):
        raise ValueError(f'Unexpected years in {source_id}: {years}')


def _expect_once(found, expected, source_id):
    """Every row label is printed exactly once: a renamed or repeated label stops the recipe, naming the label."""
    wrong = [label for label in expected if found.count(label) != 1]
    if wrong:
        raise ValueError(f'Row label not found exactly once in {source_id}: {wrong}')


def _years_down(sheet, columns, source_id):
    """[(year, row)] of a workbook with years down column A ("2015*" is read as 2015). The last year is the last one whose row
    prints a figure in `columns`: a year row Geostat adds before its figures (empty, or only placeholders) is not counted."""
    found = [(int(label.rstrip('*')), number) for number in sorted(sheet)
             if (label := _text(sheet, number, 'A')) is not None and label.rstrip('*').isdigit()]
    while found and all(_blank(_cell(sheet, found[-1][1], column)) for column in columns):
        found.pop()
    _expect_years([year for year, _ in found], source_id)
    return found


def _years_across(sheet, rows, source_id):
    """[(year, column)] of a workbook with years across row 2. The last year is the last one whose column prints a figure in
    `rows`: a year column Geostat adds before its figures (empty, or only placeholders) is not counted."""
    found = []
    for column, cell in sheet[2].items():
        if column == 'A':
            continue
        if cell['kind'] != 'n' or cell['value'] != int(cell['value']):
            raise ValueError(f'Unexpected year heading in {source_id}: {cell["cell"]}')
        found.append((int(cell['value']), column))
    while found and all(_blank(_cell(sheet, number, found[-1][1])) for number in rows):
        found.pop()
    _expect_years([year for year, _ in found], source_id)
    return found


def located():
    """(source ID, indicator ID, group ID, year, cell, label) of every served figure, located by its printed labels and the years
    its workbook's heading prints."""
    out = []
    source_id = 'geostat_poverty_absolute'
    sheet = read_sheet(ROOT / 'official/302-absolute-poverty.xlsx')
    headers = {**{c: _text(sheet, 2, c) for c in 'BCI'}, **{c: _text(sheet, 3, c) for c in 'DEFGH'}}
    if any(headers[column] != label for column, (_, label) in ABSOLUTE_COLUMNS.items()):
        raise ValueError(f'Unexpected absolute poverty headers: {headers}')
    for year, number in _years_down(sheet, ABSOLUTE_COLUMNS, source_id):
        label = _text(sheet, number, 'A')
        for column, (group_id, header) in ABSOLUTE_COLUMNS.items():
            out.append((source_id, 'poverty.absolute', group_id, year, _cell(sheet, number, column), f'{label} | {header}'))

    source_id = 'geostat_poverty_relative'
    sheet = read_sheet(ROOT / 'official/301-relative-poverty.xlsx')
    found, block = [], None
    for number in sorted(sheet)[2:]:
        label = _text(sheet, number, 'A')
        if label in RELATIVE_BLOCKS:
            block = label
            found.append((label, None, None))
        elif label in RELATIVE_GROUPS and block:
            found.append((block, label, number))
    _expect_once([(block, label) for block, label, _ in found],
                 [(block, label) for block in RELATIVE_BLOCKS for label in (None, *RELATIVE_GROUPS)], source_id)
    served = [(block, label, number) for block, label, number in found if label]
    for year, column in _years_across(sheet, [number for _, _, number in served], source_id):
        for block, label, number in served:
            out.append((source_id, RELATIVE_BLOCKS[block], RELATIVE_GROUPS[label], year, _cell(sheet, number, column), f'{block} | {label}'))

    source_id = 'geostat_poverty_international'
    sheet = read_sheet(ROOT / 'official/304-international-poverty-2021ppp.xlsx')
    served = [(_text(sheet, number, 'A'), number) for number in sorted(sheet) if _text(sheet, number, 'A') in INTERNATIONAL_ROWS]
    _expect_once([label for label, _ in served], list(INTERNATIONAL_ROWS), source_id)
    for year, column in _years_across(sheet, [number for _, number in served], source_id):
        for label, number in served:
            out.append((source_id, INTERNATIONAL_ROWS[label], 'georgia', year, _cell(sheet, number, column), label))

    source_id = 'geostat_gini'
    sheet = read_sheet(ROOT / 'official/303-gini-coefficients.xlsx')
    if any(_text(sheet, 2, column) != label for column, (_, label) in GINI_COLUMNS.items()):
        raise ValueError('Unexpected Gini headers')
    for year, number in _years_down(sheet, GINI_COLUMNS, source_id):
        for column, (indicator_id, header) in GINI_COLUMNS.items():
            out.append((source_id, indicator_id, 'georgia', year, _cell(sheet, number, column), header))
    return out


def covered_years():
    """{indicator ID: [years]}: each indicator from its workbook's first year to the last year the workbook prints."""
    found = defaultdict(set)
    for _, indicator_id, _, year, _, _ in located():
        found[indicator_id].add(year)
    return {indicator_id: sorted(years) for indicator_id, years in found.items()}


def extract():
    """Every primary observation, located by label text and re-read from its original cell."""
    rows = []
    for source_id, indicator_id, group_id, year, cell, label in located():
        _observation(rows, source_id, indicator_id, group_id, year, cell, label)
    return rows


def validate(rows):
    keys, by_key = set(), {}
    for row in rows:
        key = (row['indicator_id'], row['group_id'], row['year'])
        if key in keys:
            raise ValueError(f'Duplicate observation: {key}')
        keys.add(key)
        value = Decimal(row['value'])
        if published(value, row['source_number_format']) != row['published_value']:
            raise ValueError(f'Stored and published value disagree: {key}')
        upper = Decimal(1) if row['unit'] == 'index' else Decimal(100)
        if not Decimal(0) <= value <= upper:
            raise ValueError(f'Value outside its range: {key}')
        by_key[key] = value
    covered = covered_years()
    expected = {(indicator, group, year) for indicator, years in covered.items()
                for group in GROUPS.get(indicator, ['georgia']) for year in years}
    if keys != expected:
        raise ValueError(f'Coverage mismatch: {len(expected - keys)} missing, {len(keys - expected)} extra')
    v = lambda indicator, group, year: by_key[(indicator, group, year)]  # noqa: E731
    for indicator, years in covered.items():
        for year in years:
            if indicator.startswith('poverty.relative') or indicator == 'poverty.absolute':
                pairs = [('settlement.urban', 'settlement.rural')]
                if indicator == 'poverty.absolute':
                    pairs += [('sex.female', 'sex.male')]
                bounds = [[v(indicator, a, year), v(indicator, b, year)] for a, b in pairs]
                if indicator == 'poverty.absolute':
                    bounds.append([v(indicator, g, year) for g in ('age.0_17', 'age.18_64', 'age.65_plus')])
                for bound in bounds:
                    if not min(bound) <= v(indicator, 'georgia', year) <= max(bound):
                        raise ValueError(f'Georgia is not between its groups: {indicator}:{year}')
    for group in RELATIVE_GROUPS.values():
        for year in covered['poverty.relative_40']:  # one table with the 60 percent line, so the same years
            if v('poverty.relative_40', group, year) > v('poverty.relative_60', group, year):
                raise ValueError(f'Under 40 percent exceeds under 60 percent: {group}:{year}')
    for year in covered['poverty.international_300']:
        if not v('poverty.international_300', 'georgia', year) <= v('poverty.international_420', 'georgia', year) <= v('poverty.international_830', 'georgia', year):
            raise ValueError(f'international lines out of order: {year}')
    page = page_values()
    # A page captured after a release can show a year whose workbook is not archived yet; every other page year must agree.
    shown = {year: value for year, value in page.items() if year in covered['poverty.absolute']}
    if not shown or {year: published(v('poverty.absolute', 'georgia', year), '#,##0.0') for year in shown} != shown:
        raise ValueError('Absolute poverty does not match the Geostat page capture')
    if published(v('gini.total_income', 'georgia', 2025), '0.00') != GINI_HEADLINE_2025:
        raise ValueError('Gini by total incomes does not match the Geostat page release')


def page_values():
    """{year: printed value} of Georgia's absolute poverty in the page capture's table, under its heading of years."""
    parser = _shared.Tables()
    parser.feed((ROOT / PAGE_CAPTURE).read_text(encoding='utf-8-sig'))
    lines = [line for line in parser.rows if line and line[0] == PAGE_LINE]
    headings = [line for line in parser.rows if len(line) > 1 and all(cell.isdigit() for cell in line[1:])]
    if len(lines) != 1 or len(headings) != 1 or len(lines[0]) != len(headings[0]):
        raise ValueError('Unexpected table in the Geostat page capture')
    return dict(zip(map(int, headings[0][1:]), lines[0][1:]))


def _archive():
    """{local file: (official URL, retrieval date)} of every archived file, from the topic's source-archives rows."""
    with ARCHIVE.open(encoding='utf-8-sig', newline='') as handle:
        rows = list(csv.DictReader(handle))
    prefix = f'{ROOT.relative_to(ROOT.parents[3]).as_posix()}/'
    return {row['repository_source_path'].removeprefix(prefix): (row['official_url_or_archive_url'], row['retrieved_at']) for row in rows
            if row['repository_source_path'].startswith(prefix)}


def manifest():
    records = []
    archive = _archive()
    for source_id, title, local_file, content_type in SOURCES:
        data = (ROOT / local_file).read_bytes()
        url, retrieved_at = archive[local_file]
        records.append({'source_id': source_id, 'dataset_title': title, 'publisher': PUBLISHER, 'source_page_url': PAGE,
                        'retrieved_file_url': url, 'resolved_file_url': url, 'retrieved_at': retrieved_at,
                        'local_file': local_file, 'sha256': hashlib.sha256(data).hexdigest().upper(), 'bytes': len(data),
                        'content_type': content_type})
    return records


def assert_no_row_removed(rows):
    """Every observation the package published before is still published: Geostat may revise a value, but a published year
    or row never disappears without someone looking at why (a workbook that now ends earlier than before stops here)."""
    previous = ROOT / 'poverty-annual.csv'
    if not previous.exists():
        return
    with previous.open(encoding='utf-8-sig', newline='') as handle:
        before = {(line['indicator_id'], line['group_id'], int(line['year'])) for line in csv.DictReader(handle)}
    removed = sorted(before - {(row['indicator_id'], row['group_id'], row['year']) for row in rows})
    if removed:
        raise ValueError(f'Official rows removed (a workbook ends earlier than before?): {len(removed)}, first {removed[0]}')


def build(check=False):
    rows = sorted(extract(), key=lambda r: (r['indicator_id'], r['group_id'], r['year']))
    assert_no_row_removed(rows)
    validate(rows)
    sources = manifest()
    coverage = defaultdict(list)
    for row in rows:
        coverage[(row['indicator_id'], row['group_id'])].append(row['year'])
    coverage_rows = [{'indicator_id': i, 'group_id': g, 'first_year': min(y), 'last_year': max(y), 'observations': len(y)}
                     for (i, g), y in sorted(coverage.items())]
    counts = defaultdict(int)
    for row in rows:
        counts[row['source_id']] += 1
    report = {
        'status': 'passed', 'retrieved_at': max(source['retrieved_at'] for source in sources),
        'scope': 'Annual research only: absolute, relative and international poverty rates and Gini coefficients; '
                 'no household income or expenditure, regions, lari poverty lines or serving',
        'primary_observation_count': len(rows), 'observations_by_source': dict(sorted(counts.items())),
        'imputed_values': 0, 'reconciliation_failed_count': 0,
        'source_checks': [{'source_id': s['source_id'], 'sha256': s['sha256'], 'bytes': s['bytes'], 'passed': True} for s in sources],
    }
    outputs = {
        'source-manifest.csv': csv_bytes(sources, list(sources[0])),
        'source-manifest.json': (json.dumps(sources, indent=2, ensure_ascii=False) + '\n').encode('utf-8'),
        'poverty-annual.csv': csv_bytes(rows, FIELDS),
        'coverage.csv': csv_bytes(coverage_rows, list(coverage_rows[0])),
        'validation-report.json': (json.dumps(report, indent=2) + '\n').encode('utf-8'),
    }
    for name, content in outputs.items():
        target = ROOT / name
        if check:
            if not target.exists() or target.read_bytes() != content:
                raise ValueError(f'Generated file is stale: {name}')
        else:
            target.write_bytes(content)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    report = build(check=parser.parse_args().check)
    print(json.dumps({'status': report['status'], 'primary_observation_count': report['primary_observation_count']}))


if __name__ == '__main__':
    main()
