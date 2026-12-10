"""Reproduce and check the annual energy and food research package from its preserved sources.

Uses Python's standard library only. Never downloads sources or serves product data.
The worksheet reader and CSV writer are reused from the unemployment package, as the Poverty package does.
Rows and columns are found by their printed label text, never by fixed positions.

The years served come from the files, never from this program. Geostat issues the energy balance as a separate page and pair of
files for each year, so its years, pages and files are the rows of balance-years.csv: a new year is one row there, with its two
files and their source-archives rows. The food balance sheets and the farming tables run to the last year their year headings
print. A year heading with a star ("2026*") makes that year preliminary, as a note "preliminary" in a balance workbook does for its
year; a heading that is not a plain year (a part year such as "2026 January-March") is not served. The first year of every series
stays pinned in this program: it is the first-year check. Each file's URL and retrieval date come from its row in
data/methodology/source-archives/energy-food.csv, matched by the file's repository path; the manifest is regenerated from those
rows and the files, and the year coverage of the rows is rewritten from what was read.

    python3 prepare.py           # rebuild every generated file
    python3 prepare.py --check   # fail if a committed generated file differs from a rebuild

The .xls efficiency workbook cannot be read here; its cross-check lives in verify_independent.mjs.
"""

import argparse
import csv
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP
import functools
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import re
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile


sys.dont_write_bytecode = True  # Loading the shared reader must not write caches into the other package.
ROOT = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location(
    'unemployment_prepare', ROOT.parents[1] / 'Unemployment' / 'geostat-labour-force-annual' / 'prepare.py')
_shared = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_shared)
clean, csv_bytes, read_sheet, NS = _shared.clean, _shared.csv_bytes, _shared.read_sheet, _shared.NS

REPO = ROOT.parents[3]
PACKAGE = ROOT.relative_to(REPO).as_posix()
ARCHIVE = REPO / 'data' / 'methodology' / 'source-archives' / 'energy-food.csv'
BALANCE_YEARS_CSV = ROOT / 'balance-years.csv'
PUBLISHER = 'National Statistics Office of Georgia (Geostat)'
SITE = 'https://www.geostat.ge'
FIRST_BALANCE_YEAR = 2013  # The first year of the energy balance is pinned; the later years are the rows of balance-years.csv.
BALANCE_YEAR_FIELDS = ['year', 'category_page_en', 'category_page_ka', 'aggregated_file', 'electricity_file']
# Geostat Agriculture (categories/196): (title, source key). The files, URLs and dates are those of the source-archives rows.
FARMING_FILES = {
    'general': 'General agricultural statistics', 'annual_crops': 'Production of annual crops',
    'permanent_crops': 'Production of permanent crops', 'livestock_numbers': 'Number of livestock (annual)',
    'livestock_products': 'Production of livestock products (annual)', 'prices': 'Agricultural production prices (farm-gate prices)',
}
EFFICIENCY, FOOD_BALANCE = 'geostat_energy_efficiency', 'geostat_food_balance_sheets'
KA_LABEL_ID = 'geostat_energy_balance_2024_aggregated_ka'  # a label reference for one year, kept as archived


def read_balance_years(text):
    """The rows of balance-years.csv: one per year of the energy balance, a run from the first year, each with the English and
    Georgian category pages of its Geostat page and the archived files of its two workbooks."""
    reader = csv.DictReader(io.StringIO(text.lstrip('\ufeff'), newline=''))
    if reader.fieldnames != BALANCE_YEAR_FIELDS:
        raise ValueError(f'balance-years.csv must have the columns {",".join(BALANCE_YEAR_FIELDS)}, not {reader.fieldnames}')
    rows = list(reader)
    years = [int(row['year']) for row in rows]
    if not years or years != list(range(FIRST_BALANCE_YEAR, FIRST_BALANCE_YEAR + len(years))):
        missing = [year for year in range(FIRST_BALANCE_YEAR, max(years, default=FIRST_BALANCE_YEAR) + 1) if year not in years]
        raise ValueError(f'balance-years.csv must list one row per year in a run from {FIRST_BALANCE_YEAR}, in order: found {years}, '
                         f'missing {missing}' if missing else f'balance-years.csv must list one row per year in a run from {FIRST_BALANCE_YEAR}, '
                         f'in order, each once: found {years}')
    for row in rows:
        year = row['year']
        for language, column in (('en', 'category_page_en'), ('ka', 'category_page_ka')):
            if not re.fullmatch(rf'{re.escape(SITE)}/{language}/modules/categories/\d+', row[column]):
                raise ValueError(f'balance-years.csv {year}: {column} is not a {language} category page address: {row[column]}')
        for kind in ('aggregated', 'electricity'):
            if row[f'{kind}_file'] != f'official/energy-balance-{year}-{kind}.xlsx':
                raise ValueError(f'balance-years.csv {year}: {kind}_file must be official/energy-balance-{year}-{kind}.xlsx, not {row[f"{kind}_file"]}')
    return rows


@functools.lru_cache(maxsize=None)
def balance_rows():
    return read_balance_years(BALANCE_YEARS_CSV.read_text(encoding='utf-8'))


def balance_years():
    return [int(row['year']) for row in balance_rows()]


def _sources():
    """(source_id, title, source page, local file, page capture?) of every archived source: the energy balance of each year from
    balance-years.csv, then the files that are not tied to a year. A source's URL, size, hash and retrieval date are its
    source-archives row's."""
    rows = balance_rows()
    out = []
    for row in rows:
        year = row['year']
        for kind, title in (('aggregated', 'Aggregated Energy Balance'), ('electricity', 'Electricity and heat')):
            out.append((f'geostat_energy_balance_{year}_{kind}', f'{title}, {year} (Energy Balance of Georgia {year})',
                        row['category_page_en'], row[f'{kind}_file'], False))
    efficiency, food = f'{SITE}/en/modules/categories/789', f'{SITE}/en/modules/categories/297'
    out += [
        (EFFICIENCY, 'Energy efficiency indicators', efficiency, 'official/energy-efficiency.xls', False),
        (FOOD_BALANCE, 'Food balance sheets, {food_years}', food, 'official/food-balance-sheets.xlsx', False),
        (KA_LABEL_ID, 'Aggregated Energy Balance, {ka_year} (Georgian labels)',
         None, 'official/ka/energy-balance-2024-aggregated-ka.xlsx', False),  # its page is that year's Georgian page: see manifest()
        ('geostat_food_balance_sheets_ka', 'Food balance sheets (Georgian labels)', f'{SITE}/ka/modules/categories/297',
         'official/ka/food-balance-sheets-ka.xlsx', False),
    ]
    for row in rows:
        out.append((f'geostat_energy_balance_page_{row["year"]}', f'Energy Balance of Georgia {row["year"]} (source page capture)',
                    row['category_page_en'], f'official/energy-balance-page-{row["year"]}.html', True))
    index, food_page = f'{SITE}/en/modules/categories/328', f'{SITE}/en/modules/categories/297'
    out += [('geostat_energy_balance_index_page', 'Energy Balance of Georgia (index page capture)', index,
             'official/energy-balance-index-page.html', True),
            ('geostat_food_security_page', 'Food Security (source page capture)', food_page, 'official/food-security-page.html', True)]
    farming, farming_ka = f'{SITE}/en/modules/categories/196', f'{SITE}/ka/modules/categories/196'
    for key, title in FARMING_FILES.items():
        local = key.replace('_', '-')
        out.append((f'geostat_farming_{key}', f'{title} (Agriculture)', farming, f'official/farming-{local}.xlsx', False))
        out.append((f'geostat_farming_{key}_ka', f'{title} (Georgian labels)', farming_ka, f'official/ka/farming-{local}-ka.xlsx', False))
    out.append(('geostat_agriculture_page', 'Agriculture (source page capture)', farming, 'official/agriculture-page.html', True))
    return out


FIELDS = ['year', 'indicator_id', 'value', 'published_value', 'unit', 'basis', 'value_status', 'source_id',
          'source_sheet', 'source_cell', 'source_label', 'source_number_format']
ONE_DECIMAL = Decimal('0.1')
NUMBER = re.compile(r'-?\d+(\.\d+)?')

# Fuel columns of the KTOE sheet, by the text of their header. Geostat's wording of the renewables column changed
# over the years ("Geothermal, solar etc." in 2013, "Geothermal, wind, solar etc" from 2017), so it matches by its first word.
KTOE_COLUMNS = {'coal': 'coal', 'crude_oil': 'crude oil', 'oil_products': 'oil products', 'natural_gas': 'natural gas',
                'nuclear': 'nuclear', 'hydro': 'hydro', 'wind_solar_geothermal': 'geothermal*', 'biofuel_waste': 'biofuel & waste',
                'electricity': 'electricity', 'heat': 'heat', 'total': 'total'}
SUPPLY_FUELS = ['coal', 'crude_oil', 'oil_products', 'natural_gas', 'hydro', 'wind_solar_geothermal', 'biofuel_waste', 'electricity']
IMPORT_FUELS = ['coal', 'crude_oil', 'oil_products', 'natural_gas', 'electricity']
FINAL_FUELS = ['coal', 'oil_products', 'natural_gas', 'wind_solar_geothermal', 'biofuel_waste', 'electricity']
# (indicator ID, row label, column key). Rows after "final consumption" are the first match below that row.
KTOE_CELLS = ([('energy.supply.' + key, 'domestic supply', key) for key in ['total'] + SUPPLY_FUELS] +
              [('energy.production.total', 'production', 'total'), ('energy.exports.total', 'exports', 'total')] +
              [('energy.imports.' + key, 'imports', key) for key in ['total'] + IMPORT_FUELS] +
              [('energy.final.total', 'final consumption', 'total'),
               ('energy.final.industry', 'industry', 'total'), ('energy.final.transport', 'transport', 'total'),
               ('energy.final.commercial_public', 'commercial and public services', 'total'),
               ('energy.final.households', 'residential', 'total'),
               ('energy.final.agriculture', 'agriculture/forestry/fishing', 'total'),
               ('energy.final.other_unspecified', 'not elsewhere specified (other)', 'total'),
               ('energy.final.non_energy', 'non-energy use', 'total')] +
              [('energy.final_fuel.' + key, 'final consumption', key) for key in FINAL_FUELS])
# Geostat renamed the electricity loss row in the 2016-2018 workbooks; the identity in check_electricity_losses ties it to the same flow.
# "Losses" is the label of every year (the rename of 2016-2018 is the only recorded exception; later years are not pinned).
LOSSES_LABELS = {'losses': (None, None), 'distribution losses': (2016, 2018)}


# Geostat's 2025 workbook labels the third plant row "Wind and Solar Electricity Plants" (solar plants are counted in it from 2025; earlier
# years are wind only). The row is the same one and its id stays; the label is pinned per year, so neither label is accepted in the other
# label's years. WIND_AND_SOLAR_FIRST_YEAR is a past-year pin: 2025 is the first year Geostat printed the wider label.
WIND_AND_SOLAR_FIRST_YEAR = 2025
WIND_LABELS = {'wind electricity plants': (None, WIND_AND_SOLAR_FIRST_YEAR - 1), 'wind and solar electricity plants': (WIND_AND_SOLAR_FIRST_YEAR, None)}


def _labels_for(table, year):
    return {text for text, (first, last) in table.items() if (first is None or first <= year) and (last is None or year <= last)}


def losses_labels(year):
    return _labels_for(LOSSES_LABELS, year)
ELECTRICITY_CELLS = [('electricity.production.total', 'production', None), ('electricity.imports', 'imports', None),
                     ('electricity.exports', 'exports', None), ('electricity.losses', 'losses', None),
                     ('electricity.production.thermal', 'ma thermal electricity plants', 'transformation sector-production'),
                     ('electricity.production.hydro', 'ma hydro electricity plants', 'transformation sector-production'),
                     ('electricity.production.wind', WIND_LABELS, 'transformation sector-production'),
                     ('electricity.final.total', 'final consumption', None),
                     ('electricity.final.industry', 'industry', 'final consumption'),
                     ('electricity.final.transport', 'transport', 'final consumption'),
                     ('electricity.final.commercial_public', 'commercial and public services', 'final consumption'),
                     ('electricity.final.households', 'residential', 'final consumption'),
                     ('electricity.final.agriculture', 'agriculture/forestry/fishing', 'final consumption'),
                     ('electricity.final.other_unspecified', 'not elsewhere specified (other)', 'final consumption')]
WIND_FIRST_YEAR = 2016
FOODS = {'wheat': 'Wheat', 'maize': 'Maize', 'potato': 'Potato', 'vegetables': 'Vegetables', 'grapes': 'Grapes',
         'meat': 'Meat', 'beef': 'Beef', 'pork': 'Pork', 'sheep_goat_meat': 'Sheep and Goat Meat',
         'poultry_meat': 'Poultry Meat', 'milk': 'Milk and Milk Products', 'eggs': 'Egg'}
FIRST_FOOD_YEAR = 2014  # The last year is what the food balance sheets print.
# (indicator ID, source key, sheet, printed row label, unit). The list order is the page's list order.
FARMING_SHEETS = {'general': 'AG. output', 'annual_crops': 'Production', 'permanent_crops': 'Permanent Crops production',
                  'livestock_numbers': 'Number of livestock', 'livestock_products': 'Livestock products', 'prices': 'Prices'}
FARMING_CELLS = (
    [(f'farming.output.{key}', 'general', label, 'million_gel') for key, label in
     (('total', 'output of agriculture, total'), ('crops', 'plant growing'), ('livestock', 'animal husbandry'),
      ('services', 'agricultural services'))] +
    [(f'farming.harvest.{key}', 'annual_crops', label, 'thousand_tonnes') for key, label in
     (('wheat', 'wheat, total'), ('barley', 'barley, total'), ('maize', 'maize'), ('beans', 'haricot beans'), ('potatoes', 'potato'),
      ('vegetables', 'vegetables, total'), ('melons', 'melons'))] +
    [(f'farming.harvest.{key}', 'permanent_crops', label, 'thousand_tonnes') for key, label in
     (('grapes', 'grapes'), ('apples', 'apple'), ('peaches', 'peach, nectarine'), ('tangerines', 'tangerine'),
      ('hazelnuts', 'hazelnut'), ('walnuts', 'walnut'))] +
    [(f'farming.livestock.{key}', 'livestock_numbers', label, 'thousand_head') for key, label in
     (('cattle', 'bovine animals'), ('dairy_cows', 'dairy cows and buffaloes'), ('pigs', 'pigs'), ('sheep_goats', 'sheep and goats'),
      ('poultry', 'poultry, ths. heads'))] +
    [(f'farming.products.{key}', 'livestock_products', label, unit) for key, label, unit in
     (('meat', 'meat, total', 'thousand_tonnes'), ('beef', 'beef', 'thousand_tonnes'), ('pork', 'pork', 'thousand_tonnes'),
      ('sheep_goat_meat', 'sheep and goat', 'thousand_tonnes'), ('poultry_meat', 'poultry', 'thousand_tonnes'),
      ('milk', 'milk (mill. litres)', 'million_litres'), ('eggs', 'egg (mill. pieces)', 'million_pieces'))] +
    [(f'farming.price.{key}', 'prices', label, unit) for key, label, unit in
     (('wheat', 'wheat', 'gel_per_kg'), ('maize', 'maize', 'gel_per_kg'), ('potatoes', 'potato', 'gel_per_kg'),
      ('tomatoes', 'tomato', 'gel_per_kg'), ('apples', 'apple', 'gel_per_kg'), ('grapes', 'grapes', 'gel_per_kg'),
      ('hazelnuts', 'hazelnut', 'gel_per_kg'), ('beef', 'beef', 'gel_per_kg'), ('pork', 'pork', 'gel_per_kg'),
      ('poultry_meat', 'poultry meat', 'gel_per_kg'), ('milk', 'milk (1 litre)', 'gel_per_litre'), ('eggs', 'egg (1 piece)', 'gel_per_piece'))])
FARMING_UNITS = {indicator_id: unit for indicator_id, _, _, unit in FARMING_CELLS}
FARMING_FIRST_YEARS = {'output': 2010, 'price': 2014}  # every other farming row starts in 2006; the last year is what the table prints
FARMING_FIRST_YEAR = 2006
# Decimals a farming cell's number format shows. A price cell may also be General (shows the stored value, at most 2 decimals).
FARMING_FORMAT_DECIMALS = {'#,##0.0': 1, '0.0': 1, '#\\ ##0.0': 1, '0.00': 2}
# The food balance sheet's "Domestic production" (whole thousand tonnes) against the farm table it should repeat.
FOOD_PRODUCTION = {'wheat': 'farming.harvest.wheat', 'maize': 'farming.harvest.maize', 'potato': 'farming.harvest.potatoes',
                   'vegetables': 'farming.harvest.vegetables', 'grapes': 'farming.harvest.grapes', 'meat': 'farming.products.meat',
                   'beef': 'farming.products.beef', 'pork': 'farming.products.pork', 'sheep_goat_meat': 'farming.products.sheep_goat_meat',
                   'poultry_meat': 'farming.products.poultry_meat', 'milk': 'farming.products.milk', 'eggs': 'farming.products.eggs'}
# Known differences, with no reason given by Geostat: grapes 2014 is 165 in the balance sheet and 172.6 in the crop table.
FOOD_PRODUCTION_EXCEPTIONS = {('grapes', 2014)}


def farming_first_year(indicator_id):
    return FARMING_FIRST_YEARS.get(indicator_id.split('.')[1], FARMING_FIRST_YEAR)


@functools.lru_cache(maxsize=None)
def coverage():
    """{indicator ID: (first year, last year)}. The first years are pinned here (the first-year check); the last years are what the
    files print: the last row of balance-years.csv for the energy balance, the last year heading of the food balance sheets and of each
    farming table."""
    result = {}
    last = balance_years()[-1]
    for indicator_id, _, _ in KTOE_CELLS:
        result[indicator_id] = (FIRST_BALANCE_YEAR, last)
    for indicator_id, _, _ in ELECTRICITY_CELLS:
        result[indicator_id] = (WIND_FIRST_YEAR if indicator_id.endswith('.wind') else FIRST_BALANCE_YEAR, last)
    for food in FOODS:
        result[f'food.self_sufficiency.{food}'] = (FIRST_FOOD_YEAR, food_years()[-1])
    for indicator_id, key, _, _ in FARMING_CELLS:
        result[indicator_id] = (farming_first_year(indicator_id), farming_last(key))
    return result


PAGE_GROUPS = {'supply page': ('supply', 'production', 'imports', 'exports'), 'use page': ('final', 'final_fuel')}


# ---------------------------------------------------------------- reading

def norm(text):
    """A label as compared: whitespace collapsed, lower case, footnote markers and a trailing star dropped."""
    text = clean(str(text)).lower()
    text = re.sub(r'\[\d+\]|(?<=[a-z)])\d+$', '', text)  # "Mining and quarrying1", "Iron and steel[1]"
    text = re.sub(r'\s*\*+$', '', text)  # "Import *"
    text = re.sub(r'\s*-\s*', '-', text)  # "Transformation Sector - Production" and "Transformation Sector-Production"
    text = re.sub(r'\s*,\s*', ', ', text)  # "ratio,%" and "ratio, %"
    text = re.sub(r'\s*\(', ' (', text)  # "specified(Industry)"
    return text.strip()


def sheet_names(path):
    with ZipFile(path) as archive:
        workbook = ET.fromstring(archive.read('xl/workbook.xml'))
    return [sheet.get('name') for sheet in workbook.findall('x:sheets/x:sheet', NS)]


def sheet_name(path, wanted):
    """The workbook's own spelling of a sheet name (Geostat writes both "GWh&TJ" and "GWH&TJ")."""
    matches = [name for name in sheet_names(path) if name.lower() == wanted.lower()]
    if len(matches) != 1:
        raise ValueError(f'Expected one sheet named {wanted} in {Path(path).name}, found {matches}')
    return matches[0]


def read_named(path, wanted):
    """Rows of a sheet found by name, case-insensitively. The shared reader resolves the part through the workbook relationships."""
    return read_sheet(Path(path), sheet_name(path, wanted))


@functools.lru_cache(maxsize=None)
def local_files():
    """{source ID: the file's path inside the package}."""
    return {source[0]: source[3] for source in _sources()}


def local_file(source_id):
    return local_files()[source_id]


@functools.lru_cache(maxsize=None)
def _cached_sheet(source_id, name):
    return read_named(ROOT / local_file(source_id), name)


def reread(source_id, name, address):
    """The cell at `address`, re-read from the preserved original."""
    column, row = re.fullmatch(r'([A-Z]+)(\d+)', address).groups()
    return _cached_sheet(source_id, name)[int(row)][column]


def _row_label(sheet, number):
    cell = sheet.get(number, {}).get('A')
    return norm(cell['value']) if cell and cell['kind'] == 's' else None


def find_row(sheet, label, after=None, until=None, required=True):
    """The row number of a label. Without `after` the label must be unique. With `after` it is the first match below
    that row's label; `until` ends the search at the first row with that label."""
    labels = {label} if isinstance(label, str) else set(label)
    start = find_row(sheet, after) if after else 0
    end = find_row(sheet, until, after=after, required=False) if until else None
    matches = [number for number in sorted(sheet) if number > start and (end is None or number < end) and _row_label(sheet, number) in labels]
    if not matches or (after is None and len(matches) > 1):
        if not required and not matches:
            return None
        raise ValueError(f'Expected row {sorted(labels)} not found exactly once' + (f' below {after}' if after else '') + f': {matches}')
    return matches[0]


def header_row(sheet, kind):
    """The row holding column headings: KTOE fuels, the electricity (GWh) column, or the year columns of a food sheet."""
    for number in sorted(sheet):
        texts = [norm(cell['value']) for cell in sheet[number].values() if cell['kind'] == 's']
        if (kind == 'ktoe' and 'coal' in texts and 'total' in texts) or \
                (kind == 'electricity' and 'electricity (gwh)' in texts) or (kind == 'food' and _row_label(sheet, number) == 'indicators') or \
                (kind == 'farming' and len(_year_cells(sheet[number])) >= 5):
            return number
    raise ValueError(f'No heading row found in the {kind} sheet')


YEAR = re.compile(r'(\d{4})(\*?)')


def _year_cells(row):
    """{column: (year, preliminary)} for the cells of a row that are years: 2006 as a number, or "2025*" (preliminary)."""
    years = {}
    for column, cell in row.items():
        if column == 'A':
            continue
        text = str(int(cell['value'])) if cell['kind'] == 'n' and cell['value'] == int(cell['value']) else clean(str(cell['value']))
        match = YEAR.fullmatch(text)
        if match and 2000 <= int(match[1]) <= 2100:
            years[column] = (int(match[1]), bool(match[2]))
    return years


def farming_years(sheet):
    return _year_cells(sheet[header_row(sheet, 'farming')])


def _run_of_years(years, first, what):
    """The years of a table's year headings must be a run from `first` with nothing missing between; returns the last."""
    present = sorted(set(years))
    if not present or present[0] > first or present != sorted(set(present) | set(range(first, present[-1] + 1))):
        missing = [year for year in range(first, (present or [first])[-1] + 1) if year not in present]
        raise ValueError(f'The year headings of {what} are not a run of years from {first}: {missing} missing, found {present}')
    return present[-1]


@functools.lru_cache(maxsize=None)
def farming_last(key):
    """The last year a farming workbook's table prints (a part year such as "2026 January-March" is not a year heading)."""
    first = min(farming_first_year(indicator_id) for indicator_id, source, _, _ in FARMING_CELLS if source == key)
    return _run_of_years([year for year, _ in farming_years(farming_sheet(key)).values()], first, f'the {FARMING_SHEETS[key]} sheet')


def food_year_run(sheet, name):
    """{column: (year, preliminary)} of a food balance sheet's year headings, which must be a run from the first year."""
    years = _year_cells(sheet[header_row(sheet, 'food')])
    _run_of_years([year for year, _ in years.values()], FIRST_FOOD_YEAR, f'the {name} sheet')
    return years


@functools.lru_cache(maxsize=None)
def food_years():
    """The years of the food balance sheets: every food's sheet must print the same run."""
    path = ROOT / local_file(FOOD_BALANCE)
    runs = {food: [year for year, _ in food_year_run(_cached_sheet(FOOD_BALANCE, sheet_name(path, name)), name).values()] for food, name in FOODS.items()}
    if len({tuple(years) for years in runs.values()}) != 1:
        raise ValueError(f'The food balance sheets print different years: {({food: (years[0], years[-1]) for food, years in runs.items()})}')
    return sorted(next(iter(runs.values())))


def check_title(sheet, title, year, file_name):
    """A balance workbook prints its own year in its title ("AGGREGATED ENERGY BALANCE OF GEORGIA, 2024"): it is the year of its row in
    balance-years.csv, so a file filed under the wrong year stops the run."""
    for number in sorted(sheet)[:6]:
        for cell in sheet[number].values():
            match = cell['kind'] == 's' and re.fullmatch(rf'{re.escape(title)}, (\d{{4}})', norm(cell['value']))
            if match:
                if int(match[1]) != year:
                    raise ValueError(f'{file_name} names {match[1]}, not {year}, in its title')
                return
    raise ValueError(f'{file_name} has no title "{title}, {year}" in its first rows')


# Geostat's footnote form is a cell that starts with a star: "* Preliminary data." Prose that merely contains the word is not a note.
PRELIMINARY_NOTE = re.compile(r'\s*\*\s*(preliminary|provisional)\b', re.I)


def has_preliminary_note(sheet):
    """Whether a balance workbook's sheet carries a note that its figures are preliminary; its year is then served as preliminary."""
    return any(cell['kind'] in ('s', 'inlineStr') and PRELIMINARY_NOTE.match(str(cell['value'])) for row in sheet.values() for cell in row.values())


def _heading(sheet, kind, column):
    cell = sheet[header_row(sheet, kind)][column]
    return str(int(cell['value'])) if cell['kind'] == 'n' else clean(cell['value'])


@functools.lru_cache(maxsize=None)
def read_ktoe(year):
    """The aggregated balance's KTOE sheet and a map from fuel key to its column letter."""
    source_id = f'geostat_energy_balance_{year}_aggregated'
    sheet = _cached_sheet(source_id, 'KTOE')
    check_title(sheet, 'aggregated energy balance of georgia', year, Path(local_file(source_id)).name)
    headings = {column: norm(cell['value']) for column, cell in sheet[header_row(sheet, 'ktoe')].items() if cell['kind'] == 's'}
    columns = {}
    for key, wanted in KTOE_COLUMNS.items():
        found = [column for column, text in headings.items() if (text.startswith('geothermal') if wanted.endswith('*') else text == wanted)]
        if len(found) != 1:
            raise ValueError(f'Expected one {key} column in the {year} KTOE sheet, found {found}')
        columns[key] = found[0]
    if len(set(columns.values())) != len(KTOE_COLUMNS) or set(headings) != set(columns.values()):
        raise ValueError(f'Unexpected KTOE columns in {year}: {sorted(headings.values())}')
    return sheet, columns


@functools.lru_cache(maxsize=None)
def read_electricity(year):
    """The electricity workbook's GWh sheet, its sheet name and the column letter of "Electricity (GWh)"."""
    source_id = f'geostat_energy_balance_{year}_electricity'
    name = sheet_name(ROOT / local_file(source_id), 'GWh&TJ')
    sheet = _cached_sheet(source_id, name)
    check_title(sheet, 'supply and consumption of electricity and heat', year, Path(local_file(source_id)).name)
    found = [column for column, cell in sheet[header_row(sheet, 'electricity')].items() if cell['kind'] == 's' and norm(cell['value']) == 'electricity (gwh)']
    if len(found) != 1:
        raise ValueError(f'Expected one Electricity (GWh) column in {year}')
    return sheet, name, found[0]


def cell_value(cell, farming=False):
    """(exact stored token, status). In an energy balance a dash means the flow did not occur and is served as 0; in a
    farming table it means no data (the survey sample was too small), which no served cell may be. An ellipsis is a gap."""
    if cell is None:
        raise ValueError('Unexpected empty cell')
    if cell['kind'] == 'n' and isinstance(cell['value'], Decimal):
        return str(cell['value']), 'published'
    if cell['kind'] == 's':
        text = clean(cell['value'])
        if text == '-' and farming:
            raise ValueError('Dash (data not available) in a served farming cell')
        if text == '-':
            return '0', 'no_flow'
        if text == '…':
            raise ValueError('Ellipsis (not published) in a served cell')
    raise ValueError(f'Unexpected cell content: {cell}')


def display(indicator_id, year, value, number_format=None):
    """The value as Geostat shows it. Energy shows one decimal. A food ratio follows its own cell's number format:
    "0" shows whole percent (47.1 shows as 47) and "General" shows the stored value."""
    shown = Decimal(format(float(value), '.15g'))  # Excel keeps 15 significant digits, so 2235.4499999999998 shows as 2235.45
    if indicator_id.startswith('farming.'):
        if number_format == 'General' and indicator_id.startswith('farming.price.'):
            if -shown.normalize().as_tuple().exponent > 2:
                raise ValueError(f'A General price cell has more than 2 decimals: {indicator_id}:{year}')
            return str(shown.quantize(Decimal('0.01')))
        if number_format not in FARMING_FORMAT_DECIMALS:
            raise ValueError(f'Unexpected farming number format {number_format}: {indicator_id}:{year}')
        return str(shown.quantize(Decimal(1).scaleb(-FARMING_FORMAT_DECIMALS[number_format]), rounding=ROUND_HALF_UP))
    if indicator_id.startswith('food.'):
        if number_format == '0':
            return str(int(shown.quantize(Decimal(1), rounding=ROUND_HALF_UP)))
        if number_format == 'General':
            return format(shown.normalize(), 'f')
        raise ValueError(f'Unexpected food number format {number_format}: {indicator_id}:{year}')
    return str(shown.quantize(ONE_DECIMAL, rounding=ROUND_HALF_UP))


def _unit(indicator_id):
    if indicator_id.startswith('farming.'):
        return FARMING_UNITS[indicator_id]
    return 'percent' if indicator_id.startswith('food.') else 'gwh' if indicator_id.startswith('electricity.') else 'ktoe'


def _observation(rows, source_id, name, indicator_id, year, sheet, kind, number, column, preliminary=False):
    cell = sheet.get(number, {}).get(column)
    token, status = cell_value(cell, farming=kind == 'farming')
    if preliminary and status == 'published':  # a dash stays "no flow"
        status = 'preliminary'
    if not NUMBER.fullmatch(token):
        raise ValueError(f'Stored value is not a plain decimal: {indicator_id}:{year}: {token}')
    rows.append({
        'year': year, 'indicator_id': indicator_id, 'value': token, 'published_value': display(indicator_id, year, Decimal(token), cell['format']),
        'unit': _unit(indicator_id), 'basis': 'actual', 'value_status': status, 'source_id': source_id, 'source_sheet': name,
        'source_cell': cell['cell'], 'source_label': _label(sheet, kind, number, column), 'source_number_format': cell['format']})


def _label(sheet, kind, number, column):
    return f"{clean(sheet[number]['A']['value'])} | {_heading(sheet, kind, column)}"


# ---------------------------------------------------------------- extraction

def _ktoe_rows(year):
    sheet, columns = read_ktoe(year)
    return {label: find_row(sheet, label, after=None if label in ('production', 'imports', 'exports', 'domestic supply', 'final consumption') else 'final consumption')
            for label in {label for _, label, _ in KTOE_CELLS}}


def extract():
    """Every primary observation, located by label text and re-read from its original cell."""
    rows = []
    for year in balance_years():
        sheet, columns = read_ktoe(year)
        numbers = _ktoe_rows(year)
        source_id = f'geostat_energy_balance_{year}_aggregated'
        for indicator_id, label, key in KTOE_CELLS:
            _observation(rows, source_id, 'KTOE', indicator_id, year, sheet, 'ktoe', numbers[label], columns[key], has_preliminary_note(sheet))

        sheet, name, column = read_electricity(year)
        source_id = f'geostat_energy_balance_{year}_electricity'
        for indicator_id, label, block in ELECTRICITY_CELLS:
            if indicator_id == 'electricity.losses':
                label = losses_labels(year)
            elif indicator_id.endswith('.wind'):
                label = _labels_for(WIND_LABELS, year)
            number = find_row(sheet, label, after=block, until='energy sector' if block == 'transformation sector-production' else None,
                              required=not (indicator_id.endswith('.wind') and year < WIND_FIRST_YEAR))
            if number is None:
                continue
            if indicator_id.endswith('.wind') and year < WIND_FIRST_YEAR:
                raise ValueError(f'Unexpected wind row before {WIND_FIRST_YEAR}')
            _observation(rows, source_id, name, indicator_id, year, sheet, 'electricity', number, column, has_preliminary_note(sheet))

    path = ROOT / local_file(FOOD_BALANCE)
    for food, name in FOODS.items():
        sheet = _cached_sheet(FOOD_BALANCE, sheet_name(path, name))
        number = find_row(sheet, 'self-sufficiency ratio, %')
        for column, (year, preliminary) in food_year_run(sheet, name).items():
            _observation(rows, FOOD_BALANCE, sheet_name(path, name), f'food.self_sufficiency.{food}', year, sheet, 'food', number, column, preliminary)

    for indicator_id, key, label, _ in FARMING_CELLS:
        source_id, name = f'geostat_farming_{key}', FARMING_SHEETS[key]
        sheet = farming_sheet(key)
        number = find_row(sheet, label)
        first, last = coverage()[indicator_id]
        for column, (year, preliminary) in farming_years(sheet).items():
            if first <= year <= last:
                _observation(rows, source_id, name, indicator_id, year, sheet, 'farming', number, column, preliminary)
    return sorted(rows, key=lambda row: (row['indicator_id'], row['year']))


def farming_sheet(key):
    return _cached_sheet(f'geostat_farming_{key}', FARMING_SHEETS[key])


def _marked_preliminary(kind, row, sheet, column):
    """Whether the file marks a cell's year as preliminary: a star on the year heading of a food or farming table ("2026*"), a
    note in a balance workbook."""
    if kind == 'farming':
        return farming_years(sheet)[column][1]
    if kind == 'food':
        return food_year_run(sheet, row['source_sheet'])[column][1]
    return has_preliminary_note(sheet)


def check_food_balance_production(rows):
    """Each food balance sheet's domestic production (printed in whole thousand tonnes, eggs and milk in millions) repeats the
    farm table within 0.6, in every year both print (from 2014). Returns the known exceptions that still differ; any other
    difference fails. A year of the food balance sheets after the farm table's last is not compared: see food_production_pending."""
    published = {(row['indicator_id'], row['year']): Decimal(row['published_value']) for row in rows}
    flows, differing = food_flows(), []
    for food, indicator_id in FOOD_PRODUCTION.items():
        for year in food_years():
            if (indicator_id, year) not in published:
                continue
            if abs(Decimal(str(flows[(food, year)][0])) - published[(indicator_id, year)]) > Decimal('0.6'):
                if (food, year) not in FOOD_PRODUCTION_EXCEPTIONS:
                    raise ValueError(f'Food balance production differs from the farm table: {food} {year}')
                differing.append((food, year))
    return differing


def food_production_pending(rows):
    """The years the food balance sheets print after the last year of a farm table they should repeat: the farm file is published
    later, so those years cannot be compared yet. They are listed in the validation report, and the run checks them once the farm
    table has them; a year the farm table has and the food file lacks is never in the list, and a gap inside either run is an error."""
    have = {(row['indicator_id'], row['year']) for row in rows}
    return {year for food, indicator_id in FOOD_PRODUCTION.items() for year in food_years() if (indicator_id, year) not in have}


@functools.lru_cache(maxsize=None)
def food_flows():
    """{(food, year): (production, import, export)} from the same sheet as each published ratio."""
    path = ROOT / local_file(FOOD_BALANCE)
    flows = {}
    for food, name in FOODS.items():
        sheet = _cached_sheet(FOOD_BALANCE, sheet_name(path, name))
        numbers = [find_row(sheet, label) for label in ('domestic production', 'import', 'export')]
        for column, (year, _) in food_year_run(sheet, name).items():
            flows[(food, year)] = tuple(sheet[number][column]['value'] for number in numbers)
    return flows


def implied_ratio(production, imports, exports):
    available = production + imports - exports
    if available <= 0:
        raise ValueError('Food supply is not positive')
    return production / available * 100


# ---------------------------------------------------------------- validation

def _number(cell):
    """A balance cell as a number: a dash or an absent cell is zero; anything else must be numeric."""
    if cell is None:
        return Decimal(0)
    return Decimal(cell_value(cell)[0])


def check_energy_balance(year, sheet=None, columns=None):
    """production + imports - exports - bunkers + stock changes = domestic supply (within 0.2) for every fuel column."""
    if sheet is None:
        sheet, columns = read_ktoe(year)
    rows = {label: find_row(sheet, label) for label in ('production', 'imports', 'exports', 'international marine bunkers',
                                                          'international aviation bunkers', 'stock changes', 'domestic supply')}
    for fuel, column in columns.items():
        value = {label: _number(sheet[number].get(column)) for label, number in rows.items()}
        balance = (value['production'] + value['imports'] - value['exports'] - value['international marine bunkers'] -
                   value['international aviation bunkers'] + value['stock changes'])
        if abs(balance - value['domestic supply']) > Decimal('0.2'):
            raise ValueError(f'Balance identity fails for {year} {fuel}: {balance} against domestic supply {value["domestic supply"]}')


def check_electricity_losses(year):
    """Supply less the energy sector and losses is final consumption (within 0.5), which ties a renamed loss row to the same flow."""
    sheet, _, column = read_electricity(year)
    number = {label: find_row(sheet, label) for label in ('domestic supply', 'energy sector', 'final consumption')}
    losses = find_row(sheet, losses_labels(year))
    supply, energy, final = (_number(sheet[number[label]].get(column)) for label in ('domestic supply', 'energy sector', 'final consumption'))
    if abs(supply - energy - _number(sheet[losses].get(column)) - final) > Decimal('0.5'):
        raise ValueError(f'Electricity losses do not reconcile with supply and final consumption in {year}')


def _close(left, right, tolerance):
    return abs(left - right) <= Decimal(tolerance)


def validate(rows):
    keys, by_key = set(), {}
    for row in rows:
        key = (row['indicator_id'], row['year'])
        if key in keys:
            raise ValueError(f'Duplicate observation: {key}')
        keys.add(key)
        value = Decimal(row['value'])
        if display(row['indicator_id'], row['year'], value, row['source_number_format']) != row['published_value']:
            raise ValueError(f'Stored and published value disagree: {key}')
        # A dash (no flow) is an energy balance's; a preliminary year is any table's, marked in the file.
        statuses = ('published', 'preliminary') if row['indicator_id'].startswith(('farming.', 'food.')) else ('published', 'preliminary', 'no_flow')
        if row['unit'] != _unit(row['indicator_id']) or row['basis'] != 'actual' or row['value_status'] not in statuses:
            raise ValueError(f'Unexpected unit, basis or status: {key}')
        if row['value_status'] == 'no_flow' and value != 0:
            raise ValueError(f'A no-flow cell must be 0: {key}')
        if value < 0 and row['indicator_id'] != 'energy.supply.electricity':  # electricity supply is negative when exports exceed imports
            raise ValueError(f'Negative value: {key}')
        by_key[key] = value
    expected = {(indicator, year) for indicator, (first, last) in coverage().items() for year in range(first, last + 1)}
    if keys != expected:
        raise ValueError(f'Coverage mismatch: {len(expected - keys)} missing, {len(keys - expected)} extra')

    def v(indicator, year):
        return by_key[(indicator, year)]

    for year in balance_years():
        for name, fuels in (('supply', SUPPLY_FUELS), ('imports', IMPORT_FUELS)):
            if not _close(v(f'energy.{name}.total', year), sum(v(f'energy.{name}.{fuel}', year) for fuel in fuels), '0.5'):
                raise ValueError(f'Total column differs from the sum of its fuels: {name} {year}')
        if not _close(v('energy.final.total', year), sum(v(f'energy.final_fuel.{fuel}', year) for fuel in FINAL_FUELS), '0.5'):
            raise ValueError(f'Total column differs from the sum of its fuels: final consumption {year}')
        sectors = ('industry', 'transport', 'commercial_public', 'households', 'agriculture', 'other_unspecified', 'non_energy')
        if not _close(v('energy.final.total', year), sum(v(f'energy.final.{sector}', year) for sector in sectors), '0.5'):
            raise ValueError(f'Final consumption differs from industry + transport + other sectors + non-energy use: {year}')
        sectors = sectors[:-1]
        if not _close(v('electricity.final.total', year), sum(v(f'electricity.final.{sector}', year) for sector in sectors), '0.5'):
            raise ValueError(f'Final consumption (electricity) differs from industry + transport + other sectors: {year}')
        wind = by_key.get(('electricity.production.wind', year), Decimal(0))  # absent before 2016: 0 inside this check only
        if not _close(v('electricity.production.total', year), v('electricity.production.thermal', year) + v('electricity.production.hydro', year) + wind, '0.5'):
            raise ValueError(f'Electricity production differs from thermal + hydro + wind: {year}')
        check_energy_balance(year)
        check_electricity_losses(year)

    first, last = coverage()['farming.output.total']
    for year in range(first, last + 1):
        parts = sum(v(f'farming.output.{part}', year) for part in ('crops', 'livestock', 'services'))
        if not _close(v('farming.output.total', year), parts, '0.5'):
            raise ValueError(f'Farm output total differs from crops + livestock + services: {year}')
    products = farming_sheet('livestock_products')
    other_meat, product_years = find_row(products, 'other meet'), {year: column for column, (year, _) in farming_years(products).items()}
    milk_rows = [find_row(products, label) for label in ('dairy cow and buffalo milk', 'sheep and goat milk')]
    first, last = coverage()['farming.products.meat']
    for year in range(first, last + 1):
        column = product_years[year]
        meats = sum(v(f'farming.products.{kind}', year) for kind in ('beef', 'pork', 'sheep_goat_meat', 'poultry_meat'))
        if not _close(v('farming.products.meat', year), meats + Decimal(cell_value(products[other_meat][column], farming=True)[0]), '0.2'):
            raise ValueError(f'Meat differs from the sum of its kinds: {year}')
        milk = sum(Decimal(cell_value(products[number][column], farming=True)[0]) for number in milk_rows)
        if not _close(v('farming.products.milk', year), milk, '0.2'):
            raise ValueError(f'Milk differs from the sum of cow and buffalo milk and sheep and goat milk: {year}')
    first, last = coverage()['farming.livestock.cattle']
    for year in range(first, last + 1):
        if v('farming.livestock.dairy_cows', year) > v('farming.livestock.cattle', year):
            raise ValueError(f'Dairy cows exceed cattle: {year}')
    check_food_balance_production(rows)

    flows = food_flows()
    for food in FOODS:
        for year in food_years():
            if abs(v(f'food.self_sufficiency.{food}', year) - implied_ratio(*flows[(food, year)])) > 10:
                raise ValueError(f'Self-sufficiency ratio is more than 10 points from production over supply: {food} {year}')

    for row in rows:
        cell = reread(row['source_id'], row['source_sheet'], row['source_cell'])
        sheet = _cached_sheet(row['source_id'], row['source_sheet'])
        kind = 'ktoe' if row['source_id'].endswith('_aggregated') else 'electricity' if row['source_id'].endswith('_electricity') else \
            'farming' if row['source_id'].startswith('geostat_farming_') else 'food'
        column, number = re.fullmatch(r'([A-Z]+)(\d+)', row['source_cell']).groups()
        reread_value = cell_value(cell, farming=kind == 'farming')
        if reread_value[1] == 'published' and _marked_preliminary(kind, row, sheet, column):
            reread_value = (reread_value[0], 'preliminary')
        if (reread_value != (row['value'], row['value_status']) or cell['format'] != row['source_number_format'] or
                _label(sheet, kind, int(number), column) != row['source_label']):
            raise ValueError(f"Row disagrees with its source cell: {row['indicator_id']}:{row['year']} {row['source_cell']}")


# ---------------------------------------------------------------- outputs

def archive_rows():
    """The source-archives rows of this dataset by the file's repository path, with the archive's own text kept."""
    text = ARCHIVE.read_text(encoding='utf-8-sig')
    records = list(csv.DictReader(io.StringIO(text, newline='')))
    return text, {record['repository_source_path']: record for record in records}


def _years_text(years):
    return str(min(years)) if min(years) == max(years) else f'{min(years)}-{max(years)}'


def manifest():
    """One record per archived file: its URL and retrieval date from its source-archives row, its hash and size from the file itself,
    which must be the file the row describes. A title that names years takes them from what was read."""
    _, archived = archive_rows()
    records = []
    ka_row = archived.get(f'{PACKAGE}/{local_file(KA_LABEL_ID)}')
    for source_id, title, page, file, capture in _sources():
        row = archived.get(f'{PACKAGE}/{file}')
        if row is None or row['source_id'] != source_id:
            raise ValueError(f'{file} has no source-archives row for {source_id}')
        data = (ROOT / file).read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if digest != row['sha256'] or len(data) != int(row['byte_size']):
            raise ValueError(f'{file} is not the file its source-archives row describes')
        if source_id == KA_LABEL_ID:
            year = int(row['year'])
            page = next(entry['category_page_ka'] for entry in balance_rows() if entry['year'] == str(year))
            title = title.format(ka_year=year)
        title = title.format(food_years=_years_text(food_years())) if '{food_years}' in title else title
        url = row['official_url_or_archive_url']
        # A page capture was retrieved from the category page and resolved to the page's own address.
        retrieved = re.sub(r'(/categories/\d+)/.*$', r'\1', url) if capture else url.replace('https://www.geostat.ge/media/', 'https://geostat.ge/media/', 1)
        records.append({'source_id': source_id, 'dataset_title': title, 'publisher': PUBLISHER, 'source_page_url': page,
                        'retrieved_file_url': retrieved, 'resolved_file_url': url, 'retrieved_at': row['retrieved_at'],
                        'local_file': file, 'sha256': digest.upper(), 'bytes': len(data),
                        'content_type': row['media_type'] + ('; charset=UTF-8' if capture else '')})
    return records


def archive_text(served):
    """The source-archives CSV with the year coverage of each source rewritten from the years read. A source that serves rows has the
    years of its rows; the page captures of a year and the index page the years of the balance; the efficiency workbook is not read
    here (verify_independent.mjs reads it), so its row is left as it is."""
    text, archived = archive_rows()
    years = {source_id: _years_text(values) for source_id, values in served.items()}
    for key in FARMING_FILES:
        years[f'geostat_farming_{key}_ka'] = years[f'geostat_farming_{key}']
    years['geostat_food_balance_sheets_ka'] = years[FOOD_BALANCE]
    years['geostat_agriculture_page'] = _years_text([year for key in FARMING_FILES for year in served[f'geostat_farming_{key}']])
    years['geostat_food_security_page'] = years[FOOD_BALANCE]
    years['geostat_energy_balance_index_page'] = _years_text(balance_years())
    for year in balance_years():
        years[f'geostat_energy_balance_page_{year}'] = str(year)
    for source_id, coverage_text in years.items():
        row = next((r for r in archived.values() if r['source_id'] == source_id), None)
        if row is not None and row['year'] != coverage_text:
            text = re.sub(rf'^(\ufeff?{re.escape(source_id)},{re.escape(row["dataset_id"])},){re.escape(row["year"])},', rf'\g<1>{coverage_text},', text, flags=re.M)
    return text


def build(check=False):
    rows = extract()
    validate(rows)
    sources = manifest()
    by_indicator, served = defaultdict(list), defaultdict(list)
    counts, groups = defaultdict(int), defaultdict(int)
    for row in rows:
        by_indicator[row['indicator_id']].append(row['year'])
        served[row['source_id']].append(row['year'])
        counts[row['source_id']] += 1
        family = row['indicator_id'].split('.')
        groups['electricity' if family[0] == 'electricity' else 'food' if family[0] == 'food' else 'farming' if family[0] == 'farming' else
               next(group for group, names in PAGE_GROUPS.items() if family[1] in names)] += 1
    coverage_rows = [{'indicator_id': i, 'first_year': min(y), 'last_year': max(y), 'observations': len(y)} for i, y in sorted(by_indicator.items())]
    no_flow = [{key: row[key] for key in ('indicator_id', 'year', 'source_id', 'source_sheet', 'source_cell')}
               for row in rows if row['value_status'] == 'no_flow']
    preliminary = [{key: row[key] for key in ('indicator_id', 'year', 'source_id', 'source_sheet', 'source_cell')}
                   for row in rows if row['value_status'] == 'preliminary']
    farming_sources = lambda record: record['source_id'].startswith(('geostat_farming_', 'geostat_agriculture_'))
    first_last = lambda prefix: _years_text([y for i, years in by_indicator.items() if i.startswith(prefix) for y in years])
    report = {
        'status': 'passed', 'retrieved_at': {'energy and food': max(r['retrieved_at'] for r in sources if not farming_sources(r)),
                                              'farming': max(r['retrieved_at'] for r in sources if farming_sources(r))},
        'scope': f'Annual research only: Geostat energy balances {_years_text(balance_years())} (supply, imports, exports, final consumption, '
                 f'electricity), food self-sufficiency ratios {first_last("food.")}, and agriculture {first_last("farming.")} (farm output, harvests, '
                 'livestock, livestock products, farm-gate prices); no monthly or quarterly data, energy prices or serving',
        'primary_observation_count': len(rows), 'observations_by_group': dict(sorted(groups.items())),
        'observations_by_source': dict(sorted(counts.items())),
        'no_flow_count': len(no_flow), 'no_flow_cells': no_flow, 'ellipsis_cells_in_served_values': 0,
        'preliminary_count': len(preliminary), 'preliminary_cells': preliminary, 'farming_dash_cells_in_served_values': 0,
        'food_production_known_differences': [{'food': food, 'year': year} for food, year in check_food_balance_production(rows)],
        'food_production_pending_years': sorted(food_production_pending(rows)),
        'imputed_values': 0, 'reconciliation_failed_count': 0,
        'checks': ['no duplicate, missing or extra observation', 'published value equals the stored value as Geostat displays it',
                   'every row equals its re-read source cell, number format and printed row and column label',
                   'production + imports - exports - bunkers + stock changes = domestic supply within 0.2, every fuel and year',
                   'Total column = sum of fuel columns within 0.5 for supply, imports and final consumption',
                   'final consumption = industry + transport + other sectors (+ non-energy use) within 0.5',
                   'electricity production = thermal + hydro + wind within 0.5 GWh',
                   'electricity supply - energy sector - losses = final consumption within 0.5 GWh',
                   'food ratio within 10 points of production / (production + import - export)',
                   'farm output total = crops + livestock + services within 0.5',
                   'meat = beef + pork + sheep and goat + poultry + other meat within 0.2; milk = cow and buffalo + sheep and goat milk within 0.2',
                   'dairy cows never exceed cattle',
                   'food balance domestic production repeats the farm table within 0.6, every year both print (known difference: grapes 2014)',
                   'every balance workbook names the year of its balance-years.csv row in its title',
                   'no farming dash ("data not available") in a served cell; a year is preliminary only where its heading is starred or its balance workbook says so',
                   'efficiency workbook cross-check: see independent-validation.json'],
        'source_checks': [{'source_id': s['source_id'], 'sha256': s['sha256'], 'bytes': s['bytes'], 'passed': True} for s in sources],
    }
    outputs = {
        'source-manifest.csv': csv_bytes(sources, list(sources[0])),
        'source-manifest.json': (json.dumps(sources, indent=2, ensure_ascii=False) + '\n').encode('utf-8'),
        'energy-food-annual.csv': csv_bytes(rows, FIELDS),
        'coverage.csv': csv_bytes(coverage_rows, list(coverage_rows[0])),
        'validation-report.json': (json.dumps(report, indent=2) + '\n').encode('utf-8'),
    }
    archive = archive_text(served)
    for name, content in outputs.items():
        target = ROOT / name
        if check:
            if not target.exists() or target.read_bytes() != content:
                raise ValueError(f'Generated file is stale: {name}')
        else:
            target.write_bytes(content)
    if check:
        if archive != archive_rows()[0]:
            raise ValueError('The year coverage in the source-archives rows is stale')
    elif archive != archive_rows()[0]:
        ARCHIVE.write_bytes(b'\xef\xbb\xbf' + archive.encode('utf-8'))
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    report = build(check=parser.parse_args().check)
    print(json.dumps({'status': report['status'], 'primary_observation_count': report['primary_observation_count']}))


if __name__ == '__main__':
    main()
