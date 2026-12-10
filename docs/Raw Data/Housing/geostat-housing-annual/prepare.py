"""Reproduce and check the annual Geostat housing and construction research package.

Reads the preserved files in official/ with xlrd (the .xls files) and the shared worksheet reader (the .xlsx files); needs
xlrd 2.0.x. Never downloads sources or serves product data. Each source's URL and retrieval date come from its row in
data/methodology/source-archives/housing.csv (matched by the file's repository path, or for a workbook inside a zip by its
source ID: the zip is what Geostat published, so the workbook's row follows the zip's member, its name, size and hash included); the
years served come from the files, never from this program: each table runs to its last complete year, and the part years Geostat prints beside it (a
"2026 January-September" column pair, a sheet or a price year with fewer than four quarters) are not served. The .xlsx reader and CSV writer are reused from the unemployment
package, as the business, money and household packages do. Every column is found by its printed heading and every row by the
printed region, district or index name, never by position.

    python3 prepare.py           # rebuild every generated file
    python3 prepare.py --check   # fail if a committed generated file differs from a rebuild
"""

import argparse
import csv
from collections import defaultdict
from decimal import Context, Decimal, ROUND_HALF_UP
import functools
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import re
import sys

import xlrd


sys.dont_write_bytecode = True  # Loading the shared reader must not write caches into the other package.
ROOT = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location(
    'unemployment_prepare', ROOT.parents[1] / 'Unemployment' / 'geostat-labour-force-annual' / 'prepare.py')
_shared = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_shared)
clean, csv_bytes, read_sheet = _shared.clean, _shared.csv_bytes, _shared.read_sheet

REPO = ROOT.parents[3]
PACKAGE = ROOT.relative_to(REPO).as_posix()
ARCHIVE = REPO / 'data' / 'methodology' / 'source-archives' / 'housing.csv'
PUBLISHER = 'National Statistics Office of Georgia (Geostat)'
HOME_PAGE = 'https://www.geostat.ge/en/'
PERMITS_PAGE = 'https://www.geostat.ge/en/modules/categories/621/information-about-permissions-granted-for-construction-and-completed-objects'
PRICES_PAGE = 'https://www.geostat.ge/en/modules/categories/698/residential-property-price-index'
COST_PAGE = 'https://www.geostat.ge/en/modules/categories/655/construction-cost-index'
# (source_id, title, page, local file). The URL, size, hash and retrieval date of each file are its source-archives row's. A
# workbook inside a zip is the zip's member that starts with its code (0503EN020102c ...), because Geostat puts the years it covers
# into the name and renames it each year: MEMBERS gives the folder of the unzipped members and the code of each.
SOURCES = [
    ('geostat_housing_permits_regions', 'Permissions granted for construction by regions (0503EN020101)', PERMITS_PAGE,
     'official/0503EN020101_Permissions.xls'),
    ('geostat_housing_permits_zip', 'Permissions by type and municipality, English (zip)', PERMITS_PAGE, 'official/Permissions_ENG.zip'),
    ('geostat_housing_completed_regions', 'Completed construction objects by regions (0503EN020103)', PERMITS_PAGE,
     'official/0503EN020103_Completed-objects.xls'),
    ('geostat_housing_completed_zip', 'Completed objects by type, English (zip)', PERMITS_PAGE, 'official/Completed_ENG.zip'),
    ('geostat_housing_permits_municipalities', 'Permissions: completed municipalities (0503EN020102a)', PERMITS_PAGE, None),
    ('geostat_housing_permits_quarterly', 'Permissions by type, quarterly (0503EN020102b)', PERMITS_PAGE, None),
    ('geostat_housing_permits_types', 'Permissions granted for construction by type, annual (0503EN020102c)', PERMITS_PAGE, None),
    ('geostat_housing_completed_quarterly', 'Completed objects by type, quarterly (0503EN020104a)', PERMITS_PAGE, None),
    ('geostat_housing_completed_types', 'Completed construction objects by type, annual (0503EN020104b)', PERMITS_PAGE, None),
    ('geostat_housing_price_index_quarterly', 'Residential property price index, compared to the previous quarter', PRICES_PAGE,
     'official/RPPI-compared-to-previous-quarter.xlsx'),
    ('geostat_housing_price_index_annual', 'Residential property price index, compared to the same quarter of the previous year',
     PRICES_PAGE, 'official/RPPI-compared-to-the-same-quarter-of-previous-year.xlsx'),
    ('geostat_housing_price_index', 'Residential property price index, compared to the 2020 average', PRICES_PAGE,
     'official/RPPI-compared-to-2020-average.xlsx'),
    ('geostat_housing_tbilisi_prices', 'Residential property prices in Tbilisi by district', PRICES_PAGE,
     'official/Residential-property-prices-in-Tbilisi-by-district.xlsx'),
    ('geostat_housing_cci_monthly', 'Construction cost index, previous month = 100', COST_PAGE, 'official/CCI-previous-month=100.xlsx'),
    ('geostat_housing_cci_2022', 'Construction cost index, 2022 February = 100', COST_PAGE, 'official/CCI-2022-February=100.xlsx'),
    ('geostat_housing_cci_annual', 'Construction cost index, same month of the previous year = 100', COST_PAGE,
     'official/CCI-same-month-of-the-previous-year=100.xlsx'),
    ('geostat_housing_construction', 'Construction by region (Construction.xlsx)', HOME_PAGE, 'official/Construction.xlsx'),
    ('geostat_housing_infrastructure', 'Infrastructure of dwellings by region (Infrastructure-.xlsx)', HOME_PAGE, 'official/Infrastructure-.xlsx'),
    ('geostat_housing_permits_page', 'Geostat page: permissions and completed objects (category 621)', PERMITS_PAGE,
     'official/geostat-category-621-2026-10-16.html'),
    ('geostat_housing_prices_page', 'Geostat page: residential property price index (category 698)', PRICES_PAGE,
     'official/geostat-category-698-2026-10-16.html'),
    ('geostat_housing_cost_page', 'Geostat page: construction cost index (category 655)', COST_PAGE,
     'official/geostat-category-655-2026-10-16.html'),
]
PAGE_CAPTURES = ('geostat_housing_permits_page', 'geostat_housing_prices_page', 'geostat_housing_cost_page')
MEMBERS = {'geostat_housing_permits_municipalities': ('geostat_housing_permits_zip', 'official/Permissions_ENG', '0503EN020102a'),
           'geostat_housing_permits_quarterly': ('geostat_housing_permits_zip', 'official/Permissions_ENG', '0503EN020102b'),
           'geostat_housing_permits_types': ('geostat_housing_permits_zip', 'official/Permissions_ENG', '0503EN020102c'),
           'geostat_housing_completed_quarterly': ('geostat_housing_completed_zip', 'official/Completed_ENG', '0503EN020104a'),
           'geostat_housing_completed_types': ('geostat_housing_completed_zip', 'official/Completed_ENG', '0503EN020104b')}


UNZIP = ('cd "docs/Raw Data/Housing/geostat-housing-annual/official" && unzip -oj Permissions_ENG.zip -d Permissions_ENG '
         '&& unzip -oj Completed_ENG.zip -d Completed_ENG')
FILE = {source[0]: source[3] for source in SOURCES if source[3]}


@functools.lru_cache(maxsize=None)
def zip_member(source_id):
    """(name, bytes) of the one workbook in the source's zip whose name starts with its code, whatever years the name carries."""
    from zipfile import ZipFile
    zip_source, _, code = MEMBERS[source_id]
    with ZipFile(ROOT / FILE[zip_source]) as archive:
        inside = [name for name in archive.namelist() if name.rsplit('/', 1)[-1].startswith(code) and not name.endswith('/')]
        if len(inside) != 1:
            raise ValueError(f'Expected one {code}* in {FILE[zip_source]}, found {inside}')
        return inside[0].rsplit('/', 1)[-1], archive.read(inside[0])


FILE.update({source_id: f'{folder}/{zip_member(source_id)[0]}' for source_id, (_, folder, _) in MEMBERS.items()})

FIELDS = ['year', 'indicator_id', 'value', 'published_value', 'unit', 'basis', 'value_status', 'source_id', 'source_sheet', 'source_cell']

PERMITS_REGIONS, COMPLETED_REGIONS = 'geostat_housing_permits_regions', 'geostat_housing_completed_regions'
PERMITS_TYPES, COMPLETED_TYPES = 'geostat_housing_permits_types', 'geostat_housing_completed_types'
PRICE_INDEX, TBILISI_PRICES = 'geostat_housing_price_index', 'geostat_housing_tbilisi_prices'
REGIONAL = {'permits': PERMITS_REGIONS, 'completed': COMPLETED_REGIONS}
BY_TYPE = {'permits': PERMITS_TYPES, 'completed': COMPLETED_TYPES}
SERVED = [PERMITS_REGIONS, COMPLETED_REGIONS, PERMITS_TYPES, COMPLETED_TYPES, PRICE_INDEX, TBILISI_PRICES]

FIRST_YEAR = 2006  # The last year of every table is read from the files; the first year is checked.
INDEX_FIRST_YEAR, DISTRICT_FIRST_YEAR = 2020, 2021
UNITS = {'permits_count': 'count', 'permits_area': 'square_metres', 'completed_count': 'count', 'completed_area': 'square_metres',
         'price_index': 'index_2020', 'price_flat': 'gel_per_square_metre', 'price_house': 'gel_per_square_metre'}
# Decimals of the published value. Counts and areas are whole numbers; the index shows one decimal and a district price none.
UNIT_PLACES = {'count': 0, 'square_metres': 0, 'index_2020': 1, 'gel_per_square_metre': 0}
FORMAT_PLACES = {'#,##0': 0, '0': 0, '0_);\\(0\\);\\-': 0, '#,##0.0': 1, '0.0': 1}
NO_DATA = ('…', '...')
MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December'
PART_YEAR = re.compile(rf'(\d{{4}})\s+(?:{MONTHS})\s*-\s*(?:{MONTHS})')  # A year of which only the first months are published.

REGIONS = {
    'Tbilisi': 'region_tbilisi', 'Tbilisi city': 'region_tbilisi', 'Adjara AR': 'region_adjara', 'Guria': 'region_guria',
    'Imereti': 'region_imereti', 'Kakheti': 'region_kakheti', 'Mtskheta-Mtianeti': 'region_mtskheta_mtianeti',
    'Racha-Lechkhumi and Kvemo Svaneti': 'region_racha_lechkhumi_kvemo_svaneti',
    'Racha-lechkhumi and Kvemo Svaneti': 'region_racha_lechkhumi_kvemo_svaneti',
    'Samegrelo-Zemo Svaneti': 'region_samegrelo_zemo_svaneti', 'Samtskhe-Javakheti': 'region_samtskhe_javakheti',
    'Kvemo Kartli': 'region_kvemo_kartli', 'Shida Kartli': 'region_shida_kartli'}
REGION_IDS = ['region_tbilisi', 'region_adjara', 'region_guria', 'region_imereti', 'region_kakheti', 'region_mtskheta_mtianeti',
              'region_racha_lechkhumi_kvemo_svaneti', 'region_samegrelo_zemo_svaneti', 'region_samtskhe_javakheti',
              'region_kvemo_kartli', 'region_shida_kartli']
ROW_LABELS = {'Georgia- total': 'total', **REGIONS}  # Row labels of the regional and by-type tables, matched by their exact text.

# Header text of a by-type column, any spelling Geostat printed: compared in lower case, on the text before the first line
# break, with spaces, hyphens and one trailing "s" removed. An unmatched header stops the run.
TYPE_HEADERS = {
    'residential': ['Residential buildings'], 'trade': ['Trade buildings'], 'administrative': ['Administrative buildings'],
    'hotels': ['Hotels'], 'cafes': ['Cafes and restaurents', 'Cafes and restourants'], 'industrial': ['Industrial buildings and warehouses'],
    'farm': ['Farm buildings'], 'fuel': ['Refuelling stations'], 'parking': ['Car parkings'], 'education': ['Educational institutions'],
    'preschool': ['Pre-school establish-ments', 'Pre-schools establish-ments'], 'health': ['Health establishments'],
    'sports': ['Sports buildings and grounds'], 'culture': ['Cultural establish-ments'], 'pharmacy': ['Chemist,s shop'],
    'holiday_camps': ["Children's holiday camps"], 'other': ['Other']}
TYPE_IDS = list(TYPE_HEADERS)
# The type columns of the by-type sheets of the past. Every year has the columns of the year before, except in the years listed
# here (types gained, types lost); the sheets of 2006 to TYPE_PINNED_THROUGH must print exactly these. Geostat drops a type column
# in a year with no buildings of that type, so a sheet after TYPE_PINNED_THROUGH is accepted with the columns it prints (a column's
# heading must still be a known type) and the types must add up to the total, which a column missing with values in it does not.
# Permits: holiday camps are a column in 2022 and 2023 only, pre-schools lack one in 2008. Completed: no holiday-camps column ever;
# pre-schools lack one in 2006, 2009, 2011, 2012 and 2021.
FIRST_TYPE_COLUMNS = {'permits': set(TYPE_IDS) - {'holiday_camps'}, 'completed': set(TYPE_IDS) - {'holiday_camps', 'preschool'}}
TYPE_CHANGES = {
    'permits': {2008: ({}, {'preschool'}), 2009: ({'preschool'}, {}), 2022: ({'holiday_camps'}, {}), 2024: ({}, {'holiday_camps'})},
    'completed': {2007: ({'preschool'}, {}), 2009: ({}, {'preschool'}), 2010: ({'preschool'}, {}), 2011: ({}, {'preschool'}),
                  2013: ({'preschool'}, {}), 2021: ({}, {'preschool'}), 2022: ({'preschool'}, {})}}
TYPE_PINNED_THROUGH = 2025


def type_columns_pinned(measure, year):
    """The type columns the sheet of `year` must print, for a year through TYPE_PINNED_THROUGH: those of the year before, with the
    recorded changes of that year. None for a later year."""
    if year > TYPE_PINNED_THROUGH:
        return None
    columns = set(FIRST_TYPE_COLUMNS[measure])
    for later in range(FIRST_YEAR + 1, year + 1):
        gained, lost = TYPE_CHANGES[measure].get(later, ({}, {}))
        columns = (columns | set(gained)) - set(lost)
    return columns


def type_columns(measure, year):
    """The type columns served for `year`: the pinned ones, or for a later year those its sheet prints."""
    pinned = type_columns_pinned(measure, year)
    return pinned if pinned is not None else set(type_sheet(BY_TYPE[measure], year)['columns'])


# Completed objects: the residential cell of a region is "…" (no data) in these years, number and area alike, although the
# region's total is printed. No value is served for them.
NO_RESIDENTIAL = {('completed', 'region_samegrelo_zemo_svaneti'): {2006}, ('completed', 'region_kakheti'): {2006},
                  ('completed', 'region_racha_lechkhumi_kvemo_svaneti'): {2010, 2011}}

DISTRICTS = {'Gldani': 'district_gldani', 'Didube': 'district_didube', 'Vake': 'district_vake', 'Isani': 'district_isani',
             'Krtsanisi': 'district_krtsanisi', 'Mtatsminda': 'district_mtatsminda', 'Nadzaladevi': 'district_nadzaladevi',
             'Saburtalo': 'district_saburtalo', 'Samgori': 'district_samgori', 'Chughureti': 'district_chughureti'}
INDEX_ROWS = {'Total': 'total', 'Flats': 'flats', 'Detached houses': 'houses'}
DISTRICT_SHEETS = {'Flats': 'price_flat', 'Detached houses': 'price_house'}
QUARTERS = ['I', 'II', 'III', 'IV']

# Years in which the 11 regions do not add up to Georgia's total of square metres in the regional workbooks (parts minus total).
KNOWN_DIFFERENCES = {('permits_area', 'region'): {2024: '-1'}, ('completed_area', 'region'): {2024: '1'}}
TOLERANCE = {'count': Decimal(0), 'square_metres': Decimal(1)}  # Parts and the printed total differ by at most this.

# Values Geostat prints, as published: the first year of each series, which Geostat has not revised (the first year stays pinned, as
# the first-year check); the later years are revised in each edition and carry no anchor.
ANCHORS = {('housing.permits_count.total', 2006): '2725', ('housing.permits_area.total', 2006): '3201067',
           ('housing.completed_count.total', 2006): '663', ('housing.completed_area.total', 2006): '221849',
           ('housing.permits_area.region_tbilisi', 2006): '1181615', ('housing.permits_count.region_guria', 2006): '127',
           ('housing.price_index.total', 2020): '107.2'}
# The workbook's stored value, which the cell format shows as 2698.
VALUE_ANCHORS = {('housing.price_flat.district_gldani', 2022): '2698.18'}
DISPLAY = Context(prec=15, rounding=ROUND_HALF_UP)  # Excel shows a stored double to 15 significant digits.


def published(value, places):
    """Round half-up from the value as Excel displays it (15 significant digits), so 8.4499999999999993 publishes as 8.5."""
    return str(DISPLAY.create_decimal(value).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP))


def text(cell):
    return '' if cell is None else clean(str(cell['value']))


def column_number(column):
    number = 0
    for letter in column:
        number = number * 26 + ord(letter) - 64
    return number


def column_letters(number):
    return xlrd.colname(number - 1)


def token(cell):
    """The shortest number text that reads back as the stored double, without a trailing .0: the same text xlrd and SheetJS give."""
    if cell is None or cell['kind'] != 'n':
        raise ValueError(f'Expected a number, found {None if cell is None else cell["value"]!r} in {None if cell is None else cell["cell"]}')
    shown = format(Decimal(repr(float(cell['value']))), 'f')
    return shown[:-2] if shown.endswith('.0') else shown


def cell_number(cell):
    return Decimal(token(cell))


def places_of(cell, unit):
    """Decimals the published value shows. The cell's number format must show the unit's decimals; a General cell that stores
    a fraction of a square metre (a few areas of 2023 and 2024) is published in whole square metres."""
    number_format = cell['format']
    if number_format in FORMAT_PLACES:
        places = FORMAT_PLACES[number_format]
    elif number_format == 'General':
        places = 0
        if cell_number(cell) != cell_number(cell).to_integral_value() and unit != 'square_metres':
            raise ValueError(f'{cell["cell"]} stores a fraction but is not an area')
    else:
        raise ValueError(f'Unexpected number format {number_format!r} in {cell["cell"]}')
    if places != UNIT_PLACES[unit]:
        raise ValueError(f'{cell["cell"]} shows {places} decimals, not the {UNIT_PLACES[unit]} of {unit}')
    return places


@functools.lru_cache(maxsize=None)
def _workbook(source_id):
    return xlrd.open_workbook(ROOT / FILE[source_id], formatting_info=True)


def is_xls(source_id):
    """Whether the file is the legacy format, told from its first bytes (an .xlsx is a zip), not from its name."""
    with open(ROOT / FILE[source_id], 'rb') as handle:
        return handle.read(2) != b'PK'


@functools.lru_cache(maxsize=None)
def sheet_names(source_id):
    if is_xls(source_id):
        return tuple(_workbook(source_id).sheet_names())
    from zipfile import ZipFile
    import xml.etree.ElementTree as ET
    with ZipFile(ROOT / FILE[source_id]) as archive:
        workbook = ET.fromstring(archive.read('xl/workbook.xml'))
        return tuple(s.get('name') for s in workbook.findall('x:sheets/x:sheet', _shared.NS))


@functools.lru_cache(maxsize=None)
def sheet(source_id, name):
    """{row number: {column letters: {'value', 'cell', 'kind', 'format'}}} for every non-empty cell, from either file type."""
    if not is_xls(source_id):
        return {number: {column: dict(cell) for column, cell in cells.items()}
                for number, cells in read_sheet(ROOT / FILE[source_id], name).items()}
    book = _workbook(source_id)
    worksheet = book.sheet_by_name(name)
    rows = {}
    for r in range(worksheet.nrows):
        for c in range(worksheet.ncols):
            cell = worksheet.cell(r, c)
            if cell.ctype == xlrd.XL_CELL_NUMBER:
                value, kind = Decimal(repr(cell.value)), 'n'
                number_format = book.format_map[book.xf_list[cell.xf_index].format_key].format_str
            elif cell.ctype == xlrd.XL_CELL_TEXT:
                value, kind, number_format = cell.value, 's', ''
            elif cell.ctype in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK):
                continue
            else:
                raise ValueError(f'Unexpected cell type {cell.ctype} in {name}!{xlrd.cellname(r, c)}')
            rows.setdefault(r + 1, {})[column_letters(c + 1)] = {
                'value': value, 'cell': xlrd.cellname(r, c), 'kind': kind, 'format': number_format}
    return rows


def observation(indicator_id, year, cell, source_id, source_sheet):
    unit = UNITS[indicator_id.split('.')[1]]
    if cell is None or text(cell) in NO_DATA:
        raise ValueError(f'No value for {indicator_id} {year} in {source_sheet}')
    return {'year': year, 'indicator_id': indicator_id, 'value': token(cell), 'published_value': published(token(cell), places_of(cell, unit)),
            'unit': unit, 'basis': 'actual', 'value_status': 'official', 'source_id': source_id, 'source_sheet': source_sheet,
            'source_cell': cell['cell']}


# Regional workbooks (0503EN020101 and 0503EN020103): one sheet, a year heading over each number / area pair.

@functools.lru_cache(maxsize=None)
def regional_table(source_id):
    """({year: (count column, area column)}, {group: row}, sheet) for the years the file prints in full. A column pair headed
    by a year and a span of months ("2026 January-September") is a part year: it must be the year after the last full year,
    and is left out."""
    (name,) = sheet_names(source_id)
    rows = sheet(source_id, name)
    heading = [n for n, cells in rows.items() if text(cells.get('A')) == 'Region']
    if len(heading) != 1:
        raise ValueError(f'Expected one year heading row in {name}, found {heading}')
    years, part_years = {}, []
    for column, cell in rows[heading[0]].items():
        if column == 'A':
            continue
        labels = rows.get(heading[0] + 1, {})
        if cell['kind'] == 'n':
            year, count, area = int(cell['value']), column, column_letters(column_number(column) + 1)
            if (text(labels.get(count)).casefold(), text(labels.get(area)).casefold()) != ('number', 'space, m2'):
                raise ValueError(f'Columns under {year} in {name} are not number and space, m2')
            if year in years:
                raise ValueError(f'{year} is printed twice in {name}')
            years[year] = (count, area)
        elif found := PART_YEAR.fullmatch(text(cell)):
            part_years.append(int(found.group(1)))
        else:
            raise ValueError(f'Unexpected heading {text(cell)!r} in {name}')
    if not years or sorted(years) != list(range(FIRST_YEAR, max(years) + 1)) or any(year != max(years) + 1 for year in part_years) or len(part_years) > 1:
        raise ValueError(f'Unexpected years in {name}: {sorted(years)}, part years {part_years}')
    groups, number = {}, heading[0] + 2
    while text(rows.get(number, {}).get('A')):
        group = ROW_LABELS.get(text(rows[number]['A']))
        if group is None or group in groups:
            raise ValueError(f'Unexpected row {number} in {name}: {text(rows[number]["A"])!r}')
        groups[group] = number
        number += 1
    if set(groups) != {'total', *REGION_IDS}:
        raise ValueError(f'Unexpected rows in {name}: {sorted(groups)}')
    return years, groups, name


def regional_observations(measure):
    source_id = REGIONAL[measure]
    years, groups, name = regional_table(source_id)
    rows = sheet(source_id, name)
    return [observation(f'housing.{measure}_{kind}.{group}', year, rows[number].get(columns[index]), source_id, name)
            for year, columns in years.items() for group, number in groups.items() for index, kind in enumerate(('count', 'area'))]


# By-type workbooks (0503EN020102c and 0503EN020104b): one sheet per year; every region is a number row and an area row.

def type_of(label):
    def key(value):
        value = re.sub(r'[\s\-]+', '', value.split('\n')[0].casefold())
        return value[:-1] if value.endswith('s') else value
    found = [type_id for type_id, labels in TYPE_HEADERS.items() if key(label) in {key(known) for known in labels}]
    return found[0] if found else None


@functools.lru_cache(maxsize=None)
def type_sheet(source_id, year):
    """The year's sheet: {'name', 'columns': {type: column}, 'total': column, 'rows': {group: (number row, area row)}}."""
    names = [name for name in sheet_names(source_id) if clean(name) == str(year)]
    if len(names) != 1:
        raise ValueError(f'Expected one {year} sheet in {source_id}, found {names}')
    name, rows = names[0], sheet(source_id, names[0])
    header = [n for n, cells in rows.items() if any(type_of(str(cell['value'])) == 'residential' for cell in cells.values())]
    if len(header) != 1:
        raise ValueError(f'Expected one heading row in {name}, found {header}')
    columns, total = {}, [column for n, cells in rows.items() if n < header[0] for column, cell in cells.items()
                          if clean(str(cell['value'])).casefold() == 'total']
    for column, cell in rows[header[0]].items():
        type_id = type_of(str(cell['value']))
        if type_id is None or type_id in columns:
            raise ValueError(f'Unexpected heading {cell["value"]!r} in {source_id} sheet {name}')
        columns[type_id] = column
    if len(total) != 1:
        raise ValueError(f'Expected one Total column in {name}, found {total}')
    labelled = 'B' not in columns.values() and total[0] != 'B'  # Otherwise column B holds data and prints no number / area label.
    groups, number = {}, header[0] + 1
    while number <= max(rows):
        label = text(rows.get(number, {}).get('A'))
        if label.startswith('Note'):
            break
        if label:
            # Geostat prints a few labels on a row of their own, with the number and area rows below (completed 2010).
            first = number if len(rows[number]) > 1 else number + 1
            group = ROW_LABELS.get(label)
            if group is None or group in groups or any(text(rows.get(n, {}).get('A')) for n in (first + 1, *range(number + 1, first + 1))):
                raise ValueError(f'Unexpected row {number} in {name}: {label!r}')
            if labelled and (text(rows[first].get('B')).casefold(), text(rows.get(first + 1, {}).get('B')).casefold()) != ('number', 'area m2'):
                raise ValueError(f'Rows {first} and {first + 1} of {name} are not a number and an area row')
            groups[group] = (first, first + 1)
            number = first + 1
        number += 1
    if set(groups) != {'total', *REGION_IDS}:
        raise ValueError(f'Unexpected rows in {name}: {sorted(groups)}')
    return {'name': name, 'columns': columns, 'total': total[0], 'rows': groups}


@functools.lru_cache(maxsize=None)
def type_sheet_years(source_id):
    """The years of the by-type workbook's sheets, one sheet each. A sheet named by a year and a span of months is a part year
    and is not served; any other sheet name stops the run."""
    years = []
    for name in sheet_names(source_id):
        if re.fullmatch(r'\d{4}', clean(name)):
            years.append(int(clean(name)))
        elif not PART_YEAR.fullmatch(clean(name)):
            raise ValueError(f'Unexpected sheet {name!r} in {source_id}')
    if not years or sorted(years) != list(range(FIRST_YEAR, max(years) + 1)):
        raise ValueError(f'The sheets of {source_id} are not one per year from {FIRST_YEAR}: {sorted(years)}')
    return sorted(years)


@functools.lru_cache(maxsize=None)
def last_year(measure):
    """The last full year of permits or completed objects: the regional workbook and the by-type workbook must end in it together."""
    regional, by_type = sorted(regional_table(REGIONAL[measure])[0]), type_sheet_years(BY_TYPE[measure])
    if regional != by_type:
        raise ValueError(f'The {measure} workbooks print different years: by region {regional}, by type {by_type}')
    return regional[-1]


def type_observations(measure):
    source_id, rows = BY_TYPE[measure], []
    for year in range(FIRST_YEAR, last_year(measure) + 1):
        table = type_sheet(source_id, year)
        cells = sheet(source_id, table['name'])
        pinned = type_columns_pinned(measure, year)
        if pinned is not None and set(table['columns']) != pinned:
            raise ValueError(f'Unexpected type columns in {table["name"]}: {sorted(set(table["columns"]) ^ pinned)}')
        for index, kind in enumerate(('count', 'area')):
            for type_id, column in table['columns'].items():
                rows.append(observation(f'housing.{measure}_{kind}.type_{type_id}', year,
                                        cells[table['rows']['total'][index]].get(column), source_id, table['name']))
            for region in REGION_IDS:
                cell = cells[table['rows'][region][index]].get(table['columns']['residential'])
                if year in NO_RESIDENTIAL.get((measure, region), ()):
                    if cell is None or text(cell) not in NO_DATA:
                        raise ValueError(f'Expected no data for {region} {year} in {table["name"]}')
                    continue
                rows.append(observation(f'housing.{measure}_{kind}.{region}_residential', year, cell, source_id, table['name']))
    return rows


# Price workbooks: a year heading over its four quarters I to IV; only the IV column is served.

def fourth_quarter_columns(rows, year_row, quarter_row, first_year):
    """{year: column of its IV heading} for the years printed with all four quarters, from `first_year` on without a gap. The
    last year may print fewer quarters (I, then I and II, ...): a part year, which is not served."""
    heads = sorted((column_number(column), int(cell['value'])) for column, cell in rows[year_row].items() if cell['kind'] == 'n')
    ends = [number for number, _ in heads[1:]] + [max(column_number(c) for c in rows[quarter_row]) + 1]
    found = {}
    for position, ((start, year), end) in enumerate(zip(heads, ends)):
        quarters = [(column_letters(n), text(rows[quarter_row].get(column_letters(n)))) for n in range(start, end)]
        labels = [label for _, label in quarters]
        if labels == QUARTERS:
            found[year] = quarters[3][0]
        elif not (position == len(heads) - 1 and labels == QUARTERS[:len(labels)]):
            raise ValueError(f'The quarters under {year} are {labels}')
    if not found or sorted(found) != list(range(first_year, max(found) + 1)):
        raise ValueError(f'The years with four quarters are {sorted(found)}, not a run from {first_year}')
    return found


def labelled_rows(rows, first, known, sheet_name):
    """{group: row} for the rows from first down to the first blank row, each named in column A."""
    groups, number = {}, first
    while text(rows.get(number, {}).get('A')):
        group = known.get(text(rows[number]['A']))
        if group is None or group in groups:
            raise ValueError(f'Unexpected row {number} in {sheet_name}: {text(rows[number]["A"])!r}')
        groups[group] = number
        number += 1
    if set(groups) != set(known.values()):
        raise ValueError(f'Unexpected rows in {sheet_name}: {sorted(groups)}')
    return groups


def price_tables():
    """[(measure, sheet name, source, {group: row}, {year: IV column})] for the price index and the district prices, read once."""
    (name,) = sheet_names(PRICE_INDEX)
    cells = sheet(PRICE_INDEX, name)
    year_row = next(n for n, row in cells.items() if any(c['kind'] == 'n' and c['value'] == INDEX_FIRST_YEAR for c in row.values()))
    tables = [('price_index', name, PRICE_INDEX, labelled_rows(cells, year_row + 2, INDEX_ROWS, name),
               fourth_quarter_columns(cells, year_row, year_row + 1, INDEX_FIRST_YEAR))]
    for name, measure in DISTRICT_SHEETS.items():
        cells = sheet(TBILISI_PRICES, name)
        year_row = next(n for n, row in cells.items() if text(row.get('A')) == 'District')
        tables.append((measure, name, TBILISI_PRICES, labelled_rows(cells, year_row + 2, DISTRICTS, name),
                       fourth_quarter_columns(cells, year_row, year_row + 1, DISTRICT_FIRST_YEAR)))
    if len({max(columns) for measure, *_, columns in tables if measure != 'price_index'}) != 1:
        raise ValueError('The district price sheets end in different years')
    return tables


@functools.lru_cache(maxsize=None)
def price_last_years():
    """{measure: last year with four quarters}, read from the files."""
    return {measure: max(columns) for measure, *_, columns in price_tables()}


def price_observations():
    rows = []
    for measure, name, source_id, groups, columns in price_tables():
        cells = sheet(source_id, name)
        for group, number in groups.items():
            rows += [observation(f'housing.{measure}.{group}', year, cells[number].get(columns[year]), source_id, name)
                     for year in sorted(columns)]
    return rows


def extract():
    """Every served observation, transcribed from its original cell."""
    rows = []
    for measure in ('permits', 'completed'):
        rows += regional_observations(measure) + type_observations(measure)
    return rows + price_observations()


def last_years():
    """{measure: last served year}, read from the files: permits and completed objects end with their workbooks, prices with their last full year."""
    return {**{f'{measure}_{kind}': last_year(measure) for measure in ('permits', 'completed') for kind in ('count', 'area')},
            **price_last_years()}


def expected_keys():
    keys = set()
    for measure in ('permits', 'completed'):
        years = range(FIRST_YEAR, last_year(measure) + 1)
        for kind in ('count', 'area'):
            for group in ['total', *REGION_IDS]:
                keys |= {(f'housing.{measure}_{kind}.{group}', year) for year in years}
            for region in REGION_IDS:
                keys |= {(f'housing.{measure}_{kind}.{region}_residential', year) for year in years
                         if year not in NO_RESIDENTIAL.get((measure, region), ())}
            for type_id in TYPE_IDS:
                keys |= {(f'housing.{measure}_{kind}.type_{type_id}', year) for year in years
                         if type_id in type_columns(measure, year)}
    for group in INDEX_ROWS.values():
        keys |= {(f'housing.price_index.{group}', year) for year in range(INDEX_FIRST_YEAR, price_last_years()['price_index'] + 1)}
    for measure in DISTRICT_SHEETS.values():
        for group in DISTRICTS.values():
            keys |= {(f'housing.{measure}.{group}', year) for year in range(DISTRICT_FIRST_YEAR, price_last_years()[measure] + 1)}
    return keys


def source_cell(row):
    column, number = re.fullmatch(r'([A-Z]+)(\d+)', row['source_cell']).groups()
    return sheet(row['source_id'], row['source_sheet']).get(int(number), {}).get(column)


def quarter_of(row):
    """The quarter heading above a price cell, found by walking up its column to the nearest I to IV label."""
    column, number = re.fullmatch(r'([A-Z]+)(\d+)', row['source_cell']).groups()
    cells = sheet(row['source_id'], row['source_sheet'])
    for n in range(int(number) - 1, 0, -1):
        label = text(cells.get(n, {}).get(column))
        if label in QUARTERS:
            return label
    return None


def type_totals_agree():
    """Each by-type sheet's Total column prints the regional workbook's number or area of Georgia and of every region (counts
    exactly, areas within a square metre). Returns the number of cells compared."""
    checked = 0
    for measure in ('permits', 'completed'):
        years, groups, name = regional_table(REGIONAL[measure])
        regional = sheet(REGIONAL[measure], name)
        for year in range(FIRST_YEAR, last_year(measure) + 1):
            table = type_sheet(BY_TYPE[measure], year)
            cells = sheet(BY_TYPE[measure], table['name'])
            for group, pair in table['rows'].items():
                for index, kind in enumerate(('count', 'area')):
                    difference = abs(cell_number(cells[pair[index]].get(table['total'])) -
                                     cell_number(regional[groups[group]].get(years[year][index])))
                    if difference > TOLERANCE['count' if kind == 'count' else 'square_metres']:
                        raise ValueError(f'The {measure} {kind} of {group} in {year} differs between the by-type and regional sheets')
                    checked += 1
    return checked


def validate(rows):
    keys, values, shown = set(), {}, {}
    for row in rows:
        key = (row['indicator_id'], row['year'])
        if key in keys:
            raise ValueError(f'Duplicate observation: {key}')
        keys.add(key)
        if row['unit'] != UNITS[row['indicator_id'].split('.')[1]] or (row['basis'], row['value_status']) != ('actual', 'official'):
            raise ValueError(f'Unexpected unit or status: {key}')
        cell = source_cell(row)
        if cell is None or published(Decimal(row['value']), places_of(cell, row['unit'])) != row['published_value']:
            raise ValueError(f'Stored and published value disagree: {key}')
        values[key] = Decimal(row['value'])
        shown[key] = row['published_value']
    if keys != expected_keys():
        raise ValueError(f'Coverage mismatch: {len(expected_keys() - keys)} missing, {len(keys - expected_keys())} extra')
    last = last_years()
    if any(year > last[indicator_id.split('.')[1]] for indicator_id, year in keys):
        raise ValueError('A year after the last full year of its table is served')

    def adds_up(measure, unit, kind, groups, years):
        known = KNOWN_DIFFERENCES.get((f'{measure}_{unit}', kind), {})
        for year in years:
            total = values[(f'housing.{measure}_{unit}.total', year)]
            parts = sum(values.get((f'housing.{measure}_{unit}.{group}', year), Decimal(0)) for group in groups)
            tolerance = TOLERANCE['count' if unit == 'count' else 'square_metres']
            failed = str(parts - total) != known[year] if year in known else abs(parts - total) > tolerance
            if failed:
                allowed = f'{known[year]} is recorded' if year in known else f'at most {tolerance} is allowed'
                raise ValueError(f'The {measure} {unit} {kind}s do not add up to the total in {year}: parts minus total is {parts - total}, '
                                 f'{allowed}. A difference above the tolerance is a failure to investigate in the files, not one to record.')

    for measure in ('permits', 'completed'):
        years = range(FIRST_YEAR, last_year(measure) + 1)
        for unit in ('count', 'area'):
            adds_up(measure, unit, 'region', REGION_IDS, years)
            adds_up(measure, unit, 'type', [f'type_{type_id}' for type_id in TYPE_IDS], years)
            for region in REGION_IDS:
                for year in years:
                    residential = values.get((f'housing.{measure}_{unit}.{region}_residential', year), Decimal(0))
                    if residential > values[(f'housing.{measure}_{unit}.{region}', year)]:
                        raise ValueError(f'The residential {unit} of {region} exceeds its total in {year}')
    for (indicator_id, year), expected in ANCHORS.items():
        if shown[(indicator_id, year)] != expected:
            raise ValueError(f'The anchor value does not match Geostat: {indicator_id} {year}')
    for (indicator_id, year), expected in VALUE_ANCHORS.items():
        if str(values[(indicator_id, year)]) != expected:
            raise ValueError(f'The anchor value does not match Geostat: {indicator_id} {year}')
    for row in rows:
        if token(source_cell(row)) != row['value']:
            raise ValueError(f'The value does not match its source cell: {row["indicator_id"]} {row["year"]} {row["source_cell"]}')
        if row['indicator_id'].split('.')[1].startswith('price_') and quarter_of(row) != 'IV':
            raise ValueError(f'The price is not from the fourth quarter: {row["indicator_id"]} {row["year"]} {row["source_cell"]}')
    return {'by_type_totals_compared': type_totals_agree()}


def sync_members(write):
    """Each workbook unzipped into official/ must be its zip's member, byte for byte: the zip is what the archive row describes,
    the workbook is what is read. Another copy with the same code is left from an earlier edition (unzipping over the folder keeps
    it): it is returned, for `build` to remove once the data has validated, or with `write` false reported."""
    stale_copies = []
    for source_id, (_, folder, code) in MEMBERS.items():
        name, data = zip_member(source_id)
        target = ROOT / FILE[source_id]
        if not target.exists():
            raise ValueError(f'{FILE[source_id]} is not unzipped from its zip; run: {UNZIP}')
        if target.read_bytes() != data:
            raise ValueError(f'{FILE[source_id]} is not the member of its zip with the code {code}; run: {UNZIP}')
        for stale in sorted(path for path in (ROOT / folder).glob(f'{code}*') if path.name != name):
            if not write:
                raise ValueError(f'{stale.relative_to(ROOT).as_posix()} is a copy from an earlier edition of its zip; run prepare.py to remove it')
            stale_copies.append(stale)
    return stale_copies


def member_title(title, name):
    """The Georgian title with the year range the member's name carries (Geostat renames it each year); unchanged if either has none."""
    span = re.search(r'\d{4}-\d{4}', name)
    return re.sub(r'\d{4}-\d{4}', span.group(), title) if span else title


def archive_text(served):
    """(the source-archives CSV as this recipe leaves it, {source ID: its row}): the year coverage of each served file and of the
    zip it comes from rewritten from what was read, and the row of each workbook inside a zip rewritten from the zip's row and the
    member itself (path, official file name, title's year range, size, hash, retrieval date and URL). Only a changed record's lines
    are replaced; every other line is kept as it is."""
    text = ARCHIVE.read_text(encoding='utf-8-sig')
    reader, rows, spans, start = csv.reader(io.StringIO(text, newline='')), [], [], 0
    for row in reader:
        rows.append(row)
        spans.append((start, reader.line_num))
        start = reader.line_num
    header = rows[0]
    records = {row[header.index('source_id')]: dict(zip(header, row)) for row in rows[1:]}
    before = {source_id: dict(record) for source_id, record in records.items()}
    coverage_of = {**served, **{MEMBERS[source_id][0]: years for source_id, years in served.items() if source_id in MEMBERS}}
    for source_id, years in coverage_of.items():
        records[source_id]['year'] = f'{min(years)}-{max(years)}'
    for source_id in MEMBERS:
        if source_id not in records or MEMBERS[source_id][0] not in records:
            raise ValueError(f'{source_id} or its zip has no source-archives row')
        name, data = zip_member(source_id)
        zipped, record = records[MEMBERS[source_id][0]], records[source_id]
        record.update({'repository_source_path': f'{PACKAGE}/{FILE[source_id]}', 'official_filename': name,
                       'display_title_ka': member_title(record['display_title_ka'], name), 'byte_size': str(len(data)),
                       'sha256': hashlib.sha256(data).hexdigest(), 'retrieved_at': zipped['retrieved_at'],
                       'official_url_or_archive_url': zipped['official_url_or_archive_url']})
    lines = re.split(r'(?<=\n)', text)
    for index, row in enumerate(rows[1:], start=1):
        record = records[row[header.index('source_id')]]
        if record != before[record['source_id']]:
            out = io.StringIO()
            csv.writer(out, lineterminator='\n').writerow([record[name] for name in header])
            lines[spans[index][0]] = out.getvalue()
            for line in range(spans[index][0] + 1, spans[index][1]):
                lines[line] = ''
    return ''.join(lines), records


def manifest(records):
    """One record per archived file: its URL and retrieval date from its source-archives row, its hash and size from the file
    itself, which must be the file the row describes (the row of a workbook inside a zip was written from the member itself)."""
    manifest_records = []
    for source_id, title, page, _ in SOURCES:
        local_file = FILE[source_id]
        row = records.get(source_id)
        if row is None or row['repository_source_path'] != f'{PACKAGE}/{local_file}':
            raise ValueError(f'{local_file} has no source-archives row for {source_id}')
        data = (ROOT / local_file).read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if digest != row['sha256'] or len(data) != int(row['byte_size']):
            raise ValueError(f'{local_file} is not the file its source-archives row describes')
        url, capture = row['official_url_or_archive_url'], source_id in PAGE_CAPTURES
        manifest_records.append({'source_id': source_id, 'dataset_title': title, 'publisher': PUBLISHER, 'source_page_url': page,
                                 'retrieved_file_url': url, 'resolved_file_url': page if capture else url.replace('https://geostat.ge/', 'https://www.geostat.ge/', 1),
                                 'retrieved_at': row['retrieved_at'], 'local_file': local_file, 'sha256': digest.upper(), 'bytes': len(data),
                                 'content_type': row['media_type'] + ('; charset=UTF-8' if capture else '')})
    return manifest_records


def build(check=False):
    stale_copies = sync_members(write=not check)
    rows = sorted(extract(), key=lambda r: (r['indicator_id'], r['year']))
    agreement = validate(rows)
    by_indicator, by_source, by_measure, served = defaultdict(list), defaultdict(int), defaultdict(int), defaultdict(list)
    for row in rows:
        served[row['source_id']].append(row['year'])
        by_indicator[row['indicator_id']].append(row['year'])
        by_source[row['source_id']] += 1
        by_measure[row['indicator_id'].split('.')[1]] += 1
    archive, archived = archive_text(served)
    sources = manifest(archived)
    coverage_rows = [{'indicator_id': i, 'first_year': min(y), 'last_year': max(y), 'observations': len(y),
                      'unavailable_years': ';'.join(str(year) for year in range(min(y), max(y) + 1) if year not in y)}
                     for i, y in sorted(by_indicator.items())]
    report = {
        'status': 'passed', 'retrieved_at': max(source['retrieved_at'] for source in sources),
        'scope': 'Annual research only: permits granted and completed objects (number and square metres) for Georgia and its '
                 f'11 regions and by building type, {FIRST_YEAR}-{max(last_year("permits"), last_year("completed"))}, from the declared-data '
                 f'workbooks; the residential property price index (2020 average = 100), {INDEX_FIRST_YEAR}-{price_last_years()["price_index"]}, '
                 f'and Tbilisi district prices per square metre, {DISTRICT_FIRST_YEAR}-{price_last_years()["price_flat"]}, both from the '
                 'fourth quarter of each year with four quarters; no part years, no quarters, no municipalities, no construction cost index',
        'primary_observation_count': len(rows), 'observations_by_measure': dict(sorted(by_measure.items())),
        'observations_by_source': dict(sorted(by_source.items())), 'indicator_count': len(by_indicator),
        'imputed_values': 0, 'calculated_values': 0, 'reconciliation_failed_count': 0,
        'checks': {
            'coverage_matches_year_ranges': True, 'values_match_source_cells': True,
            'published_values_are_rounded_stored_values_at_cell_precision': True,
            'regions_add_up_to_total': {unit: str(t) for unit, t in TOLERANCE.items()},
            'recorded_differences_parts_minus_total': {f'{measure}.{kind}': {str(y): d for y, d in years.items()}
                                                       for (measure, kind), years in KNOWN_DIFFERENCES.items()},
            'types_add_up_to_total': {unit: str(t) for unit, t in TOLERANCE.items()},
            'by_type_totals_equal_regional_workbooks': agreement['by_type_totals_compared'],
            'residential_never_exceeds_region_total': True, 'prices_are_fourth_quarter_cells': True,
            'no_part_year_or_quarter_rows': True, 'type_columns_found_by_header_text': True,
            'anchor_values': {f'{i}:{y}': p for (i, y), p in ANCHORS.items()},
            'workbook_value_anchors': {f'{i}:{y}': p for (i, y), p in VALUE_ANCHORS.items()}},
        'source_checks': [{'source_id': s['source_id'], 'sha256': s['sha256'], 'bytes': s['bytes'], 'passed': True} for s in sources],
    }
    outputs = {
        'source-manifest.csv': csv_bytes(sources, list(sources[0])),
        'source-manifest.json': (json.dumps(sources, indent=2, ensure_ascii=False) + '\n').encode('utf-8'),
        'housing-annual.csv': csv_bytes(rows, FIELDS),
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
    current = ARCHIVE.read_text(encoding='utf-8-sig')
    if check:
        if archive != current:
            raise ValueError('The source-archives rows are stale (year coverage, files inside the zips); run prepare.py')
    elif archive != current:
        ARCHIVE.write_bytes(b'\xef\xbb\xbf' + archive.encode('utf-8'))
    for stale in stale_copies:  # only now that the data validated and the outputs are written
        stale.unlink()
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    report = build(check=parser.parse_args().check)
    print(json.dumps({'status': report['status'], 'primary_observation_count': report['primary_observation_count']}))


if __name__ == '__main__':
    main()
