"""Regression tests for the annual Geostat transport research package (stdlib unittest only)."""

import csv
from collections import Counter
from decimal import Decimal
from pathlib import Path
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import prepare  # noqa: E402

REGIONS = ['region_tbilisi', 'region_adjara', 'region_guria', 'region_imereti', 'region_kakheti', 'region_mtskheta_mtianeti',
           'region_racha_lechkhumi_kvemo_svaneti', 'region_samegrelo_zemo_svaneti', 'region_samtskhe_javakheti',
           'region_kvemo_kartli', 'region_shida_kartli']
AREAS = ['total', *REGIONS, 'region_abkhazia', 'region_unknown']
TYPES = ['cars', 'buses', 'trucks', 'special']
CATEGORIES = {
    'type': ['cars', 'buses', 'trucks', 'special', 'type_unknown'],
    'fuel': [f'fuel_{fuel}' for fuel in ('gas', 'petrol', 'petrol_gas', 'diesel', 'diesel_gas', 'electric', 'hybrid', 'hybrid_gas',
                                         'hybrid_diesel', 'unknown')],
    'age': [f'age_{band}' for band in ('0_2', '2_5', '5_10', 'over_10', 'unknown')],
    'owner': ['owner_companies', 'owner_individuals']}
TENTH, FIFTH = Decimal('0.1'), Decimal('0.2')


def find(rows, indicator_id, year):
    return next(row for row in rows if row['indicator_id'] == indicator_id and row['year'] == year)


def series(rows, indicator_id):
    return {row['year']: Decimal(row['value']) for row in rows if row['indicator_id'] == indicator_id}


def shifted(cells, at, by):
    """A copy of a parsed sheet with every cell from column number `at` on moved `by` columns right."""
    out = {}
    for number, row in cells.items():
        out[number] = {}
        for column, cell in row.items():
            letters = prepare.column_letters(prepare.column_number(column) + by) if prepare.column_number(column) >= at else column
            out[number][letters] = dict(cell, cell=f'{letters}{number}')
    return out


def with_next_year(cells, year_row, columns, below, blank=False):
    """A sheet as Geostat would print it a year later: the last year's columns (column numbers) copied right of themselves under
    the next year's heading, cell for cell (with `blank`, the new columns print "…" below row `below`, as a heading added before
    its figures). Later columns, such as the part-year quarters, move right and their year headings move on a year."""
    last, end = int(cells[year_row][prepare.column_letters(columns[0])]['value']), max(columns) + 1
    out = shifted(cells, end, len(columns))
    for number, row in cells.items():
        for offset, index in enumerate(columns):
            cell = row.get(prepare.column_letters(index))
            if cell is None:
                continue
            letters = prepare.column_letters(end + offset)
            if blank and number > below:
                cell = {'value': '…', 'kind': 's', 'format': ''}
            out[number][letters] = dict(cell, cell=f'{letters}{number}', value=cell['value'] + 1 if (number, offset) == (year_row, 0) else cell['value'])
    for column, cell in out[year_row].items():
        if prepare.column_number(column) >= end + len(columns) and cell['kind'] == 'n' and cell['value'] > last:
            cell['value'] += 1
    return out


def with_yearly_row(cells, first):
    """A quarterly table as Geostat would print it a year later: the next year's block completed to quarters I-IV and its yearly
    row (copies of the last whole year's rows, the year in column A on its first row); rows below move down."""
    found = prepare.yearly_rows(cells, first)
    last = max(found)
    at, printed = found[last] + 1, []
    if cells.get(at, {}).get('A', {}).get('kind') == 'n':  # the next year's part-year block
        printed.append(prepare.text(cells[at].get('B')))
        at += 1
        while at in cells and 'A' not in cells[at] and prepare.text(cells[at].get('B')) in prepare.QUARTERS:
            printed.append(prepare.text(cells[at].get('B')))
            at += 1
    new = []
    for number in range(found[last] - len(prepare.QUARTERS), found[last] + 1):  # the last whole year's quarter and yearly rows
        if prepare.text(cells[number].get('B')) not in printed:
            new.append({column: dict(cell) for column, cell in cells[number].items() if column != 'A'})
    if not printed:
        new[0]['A'] = {'value': Decimal(last + 1), 'cell': '', 'kind': 'n', 'format': 'General'}
    return with_rows(cells, at, new)


def with_rows(cells, at, new):
    """The sheet with the given rows inserted at row `at`; rows below move down."""
    move = lambda number: number + len(new) if number >= at else number
    out = {move(number): {column: dict(cell, cell=f'{column}{move(number)}') for column, cell in row.items()}
           for number, row in cells.items()}
    for offset, row in enumerate(new):
        out[at + offset] = {column: dict(cell, cell=f'{column}{at + offset}') for column, cell in row.items()}
    return out


def with_part_year_total(cells, first):
    """A quarterly table whose current year's block, after only its printed quarters (I-III), ends in a "…" total row (a copy
    of the last yearly row)."""
    found = prepare.yearly_rows(cells, first)
    at = found[max(found)] + 1
    assert cells[at]['A']['kind'] == 'n'  # the part-year block
    at += 1
    while at in cells and 'A' not in cells[at] and prepare.text(cells[at].get('B')) in prepare.QUARTERS:
        at += 1
    return with_rows(cells, at, [{column: dict(cell) for column, cell in cells[found[max(found)]].items()}])


def without_last_year(cells, year_row):
    """A sheet as if Geostat had cut its last year: that year's heading and column removed."""
    column = max((c for c, cell in cells[year_row].items() if cell['kind'] == 'n'), key=lambda c: cells[year_row][c]['value'])
    return {number: {c: cell for c, cell in row.items() if c != column} for number, row in cells.items()}


def next_edition(original, only=None, blank=False):
    """{(source_id, sheet): cells} of every served table (or those of the sources in `only`) a year longer, and the metro yearly
    sheet's new name."""
    out = {}
    for source_id in prepare.SERVED if only is None else only:
        for name in prepare.sheet_names(source_id):
            cells = original(source_id, name)
            if source_id in (prepare.PASSENGER_DEMAND, prepare.FREIGHT_DEMAND, prepare.FLEET_FUEL, prepare.FLEET_AGE):
                heading = prepare.year_heading_row(cells)
                years = prepare.year_columns(cells, heading, None, {''})
                out[(source_id, name)] = with_next_year(cells, heading, [prepare.column_number(years[max(years)])], heading, blank)
            elif (source_id, name) in ((prepare.RAIL_GOODS, 'Transportation'), (prepare.RAIL_PASSENGERS, 'Number of passengers'),
                                       (prepare.AIRPORTS, 'Passengers carried'), (prepare.AIRPORTS, 'Freight carried')):
                years = prepare.year_columns(cells, 2, 3, {'', 'Year', 'Years'})
                out[(source_id, name)] = with_next_year(cells, 2, [prepare.column_number(years[max(years)])], 3, blank)
            elif source_id == prepare.REGISTERED:
                _, label_row, _, width = next(spec for spec in prepare.REGISTERED_SHEETS.values() if spec[0] == name)
                blocks = prepare.year_blocks(cells, 3, label_row, width)
                columns = [prepare.column_number(column) for column, _ in blocks[max(blocks)]]
                out[(source_id, name)] = with_next_year(cells, 3, columns, label_row, blank)
            elif source_id == prepare.ROADS:
                (year_row,) = [n for n, row in cells.items() if 'A' not in row and any(c['kind'] == 'n' and c['value'] == 2011 for c in row.values())]
                start = max((cell['value'], prepare.column_number(c)) for c, cell in cells[year_row].items() if cell['kind'] == 'n')[1]
                out[(source_id, name)] = with_next_year(cells, year_row, list(range(start, start + 4)), year_row + 2, blank)
            elif source_id in (prepare.AIRLINES, prepare.SEA_PASSENGERS, prepare.SEA_FREIGHT):
                out[(source_id, name)] = with_yearly_row(cells, {prepare.AIRLINES: 3, prepare.SEA_PASSENGERS: 6, prepare.SEA_FREIGHT: 5}[source_id])
            elif source_id == prepare.METRO and prepare.METRO_YEARLY.fullmatch(name):
                first, last = name.split(' ')[0].split('-')
                rows = {n: row for n, row in cells.items()}
                end = max(n for n, row in rows.items() if row.get('A', {}).get('kind') == 'n')
                grown = {(n + 1 if n > end else n): {c: dict(cell, cell=f'{c}{n + 1 if n > end else n}') for c, cell in row.items()} for n, row in rows.items()}
                grown[end + 1] = {c: dict(cell, cell=f'{c}{end + 1}', value=cell['value'] + 1 if c == 'A' else cell['value']) for c, cell in rows[end].items()}
                out[(source_id, f'{first}-{int(last) + 1} Y')] = grown
    return out


class Edition:
    """Serves the given sheets in place of the archived ones while in use (the metro yearly sheet under its new name)."""

    def __init__(self, tables):
        self.tables = tables

    def __enter__(self):
        self.sheet, self.sheet_names = prepare.sheet, prepare.sheet_names
        renamed = {source_id: name for source_id, name in self.tables if prepare.METRO_YEARLY.fullmatch(name)}
        prepare.sheet = lambda source_id, name: self.tables.get((source_id, name)) or self.sheet(source_id, name)
        prepare.sheet_names = lambda source_id: tuple(renamed[source_id] if source_id in renamed and prepare.METRO_YEARLY.fullmatch(name) else name
                                                      for name in self.sheet_names(source_id))
        return self

    def __exit__(self, *_):
        prepare.sheet, prepare.sheet_names = self.sheet, self.sheet_names


def patched(rows, indicator_id, year, delta):
    """A copy with one value moved by delta and its published value kept consistent, so only the check under test fails."""
    copy = [dict(row) for row in rows]
    row = find(copy, indicator_id, year)
    row['value'] = str(Decimal(row['value']) + delta)
    row['published_value'] = prepare.published(row['value'], prepare.UNIT_PLACES[row['unit']])
    return copy


class TransportPackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = prepare.extract()
        cls.values = {}
        for row in cls.rows:
            cls.values[(row['indicator_id'], row['year'])] = Decimal(row['value'])
        with open(prepare.ROOT / 'coverage.csv', encoding='utf-8-sig', newline='') as handle:
            cls.coverage = list(csv.DictReader(handle))

    def value(self, indicator, year):
        return self.values.get((f'transport.{indicator}', year))

    def assertAddsUp(self, total, parts, year, tolerance, label):
        whole = self.value(total, year)
        if whole is None:
            return 0
        found = [self.value(part, year) for part in parts]
        if all(v is None for v in found):
            return 0  # Geostat prints no breakdown in this year.
        difference = sum(v for v in found if v is not None) - whole
        known = prepare.KNOWN_DIFFERENCES.get((f'{total} by {label}', year))
        if known is not None:
            self.assertEqual(str(difference), known, (label, total, year))
        else:
            self.assertLessEqual(abs(difference), tolerance, (label, total, year, difference))
        return 1

    def test_counts(self):
        counts = Counter(row['indicator_id'] for row in self.rows)
        expected = {row['indicator_id']: int(row['observations']) for row in self.coverage}
        self.assertEqual(dict(counts), expected)
        self.assertEqual(len(self.rows), sum(expected.values()))
        print(f'\n{len(self.rows)} observations in {len(expected)} indicators')
        for row in self.coverage:
            years = series(self.rows, row['indicator_id'])
            self.assertEqual((min(years), max(years)), (int(row['first_year']), int(row['last_year'])), row['indicator_id'])
            gaps = [year for year in range(min(years), max(years) + 1) if year not in years]
            self.assertEqual(row['unavailable_years'], ';'.join(map(str, gaps)), row['indicator_id'])
        self.assertFalse([row for row in self.rows if row['value_status'] != 'official' or row['basis'] != 'actual'])
        self.assertGreaterEqual(max(row['year'] for row in self.rows), 2025)  # the 2025 edition; a new year only adds rows
        prepare.validate(self.rows)

    def test_altered_cell_fails(self):
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(patched(self.rows, 'transport.passengers.metro', 2020, Decimal('0.01')))
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(patched(self.rows, 'transport.registered.region_guria_owner_companies', 2023, Decimal('0.001')))
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(patched(self.rows, 'transport.road_km.region_imereti_local', 2015, Decimal('0.01')))
        copy = [dict(row) for row in self.rows]
        find(copy, 'transport.passenger_km.total', 2025)['published_value'] = '11262.2'
        with self.assertRaisesRegex(ValueError, 'published'):
            prepare.validate(copy)
        with self.assertRaisesRegex(ValueError, 'Coverage'):
            prepare.validate(self.rows[1:])

    def test_anchor_values(self):
        anchors = {('fleet.cars', 2025): ('1650', '1650.0'), ('fleet.cars', 2000): ('244.8', '244.8'),
                   ('fleet.cars_fuel_electric', 2025): ('15.2', '15.2'), ('fleet.cars_age_over_10', 2025): ('1318.9', '1318.9'),
                   ('passenger_km.total', 2025): ('11262.1', '11262.1'), ('passenger_km.air', 2025): ('1862.6', '1862.6'),
                   ('tonne_km.rail', 2025): ('3814.9', '3814.9'), ('freight_tonnes.rail_transit', 2025): (None, '7616.6'),
                   ('registered.region_tbilisi', 2025): (None, '855.0'), ('registered.total', 2025): (None, '1914.9'),
                   ('registered.region_guria', 2025): (None, '40.7'), ('passengers.metro', 2025): ('147641.427', '147641.4')}
        for (indicator, year), (value, shown) in anchors.items():
            row = find(self.rows, f'transport.{indicator}', year)
            self.assertEqual(row['published_value'], shown, indicator)
            if value is not None:
                self.assertEqual(row['value'], value, indicator)
        self.assertEqual(find(self.rows, 'transport.passenger_km_per_person.total', 2025)['published_value'], '2858')
        self.assertEqual({f'transport.{i}:{y}': s for (i, y), (_, s) in anchors.items()},
                         {f'{i}:{y}': s for (i, y), s in prepare.ANCHORS.items()})

    def last(self, indicator):
        return max(series(self.rows, f'transport.{indicator}'))

    def test_regional_columns(self):
        # Review Focus 1: the owner and age sheets print wrong year labels; fuel columns come and go; the age sheet's last
        # "Unknown" headings are Georgian text.
        to_last = range(2017, self.last('registered.total') + 1)
        self.assertEqual(find(self.rows, 'transport.registered.total_owner_companies', 2025)['published_value'], '191.1')
        self.assertEqual(find(self.rows, 'transport.registered.total_owner_companies', 2022)['published_value'], '163.2')
        self.assertEqual(find(self.rows, 'transport.registered.total_age_unknown', 2025)['published_value'], '7.3')
        self.assertEqual(set(series(self.rows, 'transport.registered.total_fuel_hybrid_gas')), set(to_last) - set(range(2017, 2022)))
        self.assertEqual(set(series(self.rows, 'transport.registered.total_fuel_diesel_gas')), set(to_last) - set(range(2017, 2020)) - {2021})
        self.assertEqual(set(series(self.rows, 'transport.registered.total_type_unknown')), set(to_last) - set(range(2017, 2022)))
        for area in AREAS:
            for category in ('owner', 'age'):
                for part in CATEGORIES[category]:
                    self.assertEqual(set(series(self.rows, f'transport.registered.{area}_{part}')), set(to_last), part)
        self.assertEqual(set(series(self.rows, 'transport.road_km.total')), set(range(2011, self.last('road_km.total') + 1)))
        self.assertGreaterEqual(self.last('road_km.total'), 2024)  # the 2024 edition of the road table
        self.assertFalse([row for row in self.rows if '.road_km.region_unknown' in row['indicator_id']])

    def test_nil_cells(self):
        # Review Focus 4: "-" is nil (0) where the table says "magnitude nil" and a gap where it says "data not available".
        row = find(self.rows, 'transport.passenger_km.sea', 2020)
        self.assertEqual((row['value'], row['published_value']), ('0', '0.0'))
        self.assertEqual(prepare.text(prepare.source_cell(row)), '-')
        self.assertEqual(set(series(self.rows, 'transport.passenger_km.sea')), set(range(2000, self.last('passenger_km.total') + 1)))
        self.assertEqual(set(series(self.rows, 'transport.tonne_km.sea')), {*range(2000, 2009), 2011, 2012})
        indicators = {row['indicator_id'] for row in self.rows}
        for missing in ('fleet.buses_fuel_hybrid', 'fleet.trucks_fuel_hybrid', 'fleet.special_fuel_gas', 'fleet.cars_fuel_diesel_gas',
                        'fleet.cars_fuel_hybrid_diesel', 'passenger_km.inland', 'tonne_km.inland'):
            self.assertNotIn(f'transport.{missing}', indicators)
        fleet = range(2000, self.last('fleet.cars') + 1)
        self.assertEqual(set(series(self.rows, 'transport.fleet.cars')), set(fleet) - {2004, 2005})
        self.assertEqual(set(series(self.rows, 'transport.fleet.special')), set(fleet) - {2004, 2005, 2006})
        self.assertEqual(set(series(self.rows, 'transport.fleet.cars_fuel_hybrid_gas')), set(fleet) - set(range(2000, 2022)))

    def test_parts_add_up(self):
        # Review Focus 2: every printed total equals its parts within Geostat's rounding; the H-4 age rows are cumulative.
        checked = 0
        for year in range(2000, max(row['year'] for row in self.rows) + 1):
            for kind in TYPES:
                fuels = [f'fleet.{kind}_fuel_{fuel}' for fuel in prepare.FLEET_FUELS[kind]]
                checked += self.assertAddsUp(f'fleet.{kind}', fuels, year, TENTH, 'fuel')
                checked += self.assertAddsUp(f'fleet.{kind}', [f'fleet.{kind}_age_{band}' for band in ('up_to_10', 'over_10', 'unknown')],
                                             year, TENTH, 'age')
                ages = [self.value(f'fleet.{kind}_age_{band}', year) for band in ('up_to_2', 'up_to_5', 'up_to_10')]
                if None not in ages:
                    self.assertLessEqual(ages[0], ages[1])
                    self.assertLessEqual(ages[1], ages[2])
            checked += self.assertAddsUp('passenger_km.total', [f'passenger_km.{m}' for m in ('road', 'rail', 'metro', 'air', 'sea')],
                                         year, FIFTH, 'mode')
            checked += self.assertAddsUp('tonne_km.total', [f'tonne_km.{m}' for m in ('road', 'rail', 'air', 'sea')], year, FIFTH, 'mode')
            checked += self.assertAddsUp('freight_tonnes.rail', [f'freight_tonnes.rail_{d}' for d in ('domestic', 'exports', 'imports',
                                                                                                     'transit')], year, TENTH, 'direction')
            checked += self.assertAddsUp('passengers.rail', ['passengers.rail_domestic', 'passengers.rail_international'], year, TENTH,
                                         'direction')
            checked += self.assertAddsUp('freight_tonnes.seaports', [f'freight_tonnes.seaports_{c}' for c in ('liquid', 'general', 'dry')],
                                         year, TENTH, 'cargo')
            for category, parts in CATEGORIES.items():
                for part in ['', *(f'_{p}' for p in parts)]:
                    checked += self.assertAddsUp(f'registered.total{part}', [f'registered.{area}{part}' for area in AREAS[1:]], year,
                                                 FIFTH, 'region')
                for area in AREAS:
                    checked += self.assertAddsUp(f'registered.{area}', [f'registered.{area}_{p}' for p in parts], year, FIFTH, category)
            for part in ('', '_international', '_secondary', '_local'):
                checked += self.assertAddsUp(f'road_km.total{part}', [f'road_km.{area}{part}' for area in [*REGIONS, 'region_abkhazia']],
                                             year, FIFTH, 'region')
            for area in ['total', *REGIONS, 'region_abkhazia']:
                checked += self.assertAddsUp(f'road_km.{area}', [f'road_km.{area}_{p}' for p in ('international', 'secondary', 'local')],
                                             year, FIFTH, 'road type')
        print(f'\n{checked} totals compared; recorded differences: {prepare.KNOWN_DIFFERENCES}')
        with self.assertRaisesRegex(ValueError, 'add up'):
            prepare.validate(patched(self.rows, 'transport.fleet.cars_fuel_diesel', 2023, Decimal(1)))
        with self.assertRaisesRegex(ValueError, 'add up'):
            prepare.validate(patched(self.rows, 'transport.registered.region_kakheti_age_over_10', 2020, Decimal(1)))
        with self.assertRaisesRegex(ValueError, 'add up'):
            prepare.validate(patched(self.rows, 'transport.freight_tonnes.rail_transit', 2019, Decimal(1)))

    def test_committed_outputs_reproduce(self):
        prepare.build(check=True)

    def extract(self, tables, known=None):
        """The rows read from the given sheets, validated as the build validates them."""
        differences = dict(prepare.KNOWN_DIFFERENCES)
        try:
            prepare.KNOWN_DIFFERENCES.update(known or {})
            with Edition(tables):
                rows = sorted(prepare.extract(), key=lambda r: (r['indicator_id'], r['year']))
                prepare.assert_no_row_removed(rows)
                prepare.validate(rows)
                return rows
        finally:
            prepare.KNOWN_DIFFERENCES.clear()
            prepare.KNOWN_DIFFERENCES.update(differences)

    def added_year(self, tables):
        """{(indicator, year): value} the recipe should add when the given tables are a year longer: each indicator that reaches
        its table's last year gets the next year, with that year's value; a closed series (sea tonne-km) gets nothing."""
        last = prepare.table_last_years(self.rows)
        sources = {source_id for source_id, _ in tables}
        out = {}
        for row in self.rows:
            table = (row['source_id'], row['source_sheet'])
            if row['source_id'] in sources and row['year'] == last[table] == max(series(self.rows, row['indicator_id'])):
                out[(row['indicator_id'], row['year'] + 1)] = row['value']
        return out

    def assertServedOneYearMore(self, tables, rows):
        before = {(row['indicator_id'], row['year']): row['value'] for row in self.rows}
        after = {(row['indicator_id'], row['year']): row['value'] for row in rows}
        self.assertEqual({key: after.get(key) for key in before}, before)  # no earlier value moves or disappears
        self.assertEqual({key: value for key, value in after.items() if key not in before}, self.added_year(tables))

    def test_one_more_year_is_served_without_code_changes(self):
        """Geostat's next edition: every served table one year longer (the quarterly tables gain the yearly row, the metro yearly
        sheet its new name). Every series that reached its table's last year is served a year further, re-read from its new
        cell, with no code edit; every check still passes. The copied special-fleet fuels repeat 2025's recorded rounding."""
        tables = next_edition(prepare.sheet)
        last = max(row['year'] for row in self.rows if row['source_id'] == prepare.FLEET_FUEL)
        rows = self.extract(tables, {('fleet.special by fuel', last + 1): prepare.KNOWN_DIFFERENCES[('fleet.special by fuel', last)]})
        self.assertServedOneYearMore(tables, rows)
        self.assertEqual(len(rows) - len(self.rows), len({indicator for indicator, _ in self.added_year(tables)}))
        self.assertEqual(len({row['indicator_id'] for row in rows}) - len(self.added_year(tables)), 1)  # all but sea tonne-km
        (renamed,) = [name for source_id, name in tables if source_id == prepare.METRO]  # such as "2012-2026 Y"
        self.assertEqual({row['source_sheet'] for row in rows if row['indicator_id'] == 'transport.passengers.metro'}, {renamed})

    def test_a_year_in_some_tables_only(self):
        # Review Focus 1: H-3 and the airport tables are a year longer, H-4 and the rest are not yet. Each series is served to
        # its own table's last year; H-3 and H-4 totals are compared on the years both print.
        tables = next_edition(prepare.sheet, only=[prepare.FLEET_FUEL, prepare.AIRPORTS])
        last = max(row['year'] for row in self.rows if row['source_id'] == prepare.FLEET_FUEL)
        rows = self.extract(tables, {('fleet.special by fuel', last + 1): prepare.KNOWN_DIFFERENCES[('fleet.special by fuel', last)]})
        self.assertServedOneYearMore(tables, rows)
        self.assertTrue({indicator for indicator, _ in self.added_year(tables)} >= {'transport.fleet.cars', 'transport.passengers.airports'})

    def test_a_year_heading_without_figures_is_not_a_year(self):
        # Review Focus 2: a re-upload whose new year column (or block) prints only "…": nothing is served for it, and no error.
        tables = next_edition(prepare.sheet, only=[prepare.PASSENGER_DEMAND, prepare.FLEET_AGE, prepare.RAIL_GOODS, prepare.REGISTERED,
                                                   prepare.ROADS], blank=True)
        self.assertEqual(self.extract(tables), sorted(self.rows, key=lambda r: (r['indicator_id'], r['year'])))

    def test_a_part_year_total_is_not_served(self):
        # A quarterly table that prints the current year's total row ("…" or "...") after quarters I-III only: that year is
        # part-year, so nothing is served for it, and no error.
        tables = {}
        for source_id, first in ((prepare.AIRLINES, 3), (prepare.SEA_PASSENGERS, 6), (prepare.SEA_FREIGHT, 5)):
            for name in prepare.sheet_names(source_id):
                tables[(source_id, name)] = with_part_year_total(prepare.sheet(source_id, name), first)
        self.assertEqual({prepare.text(cells[n].get('B')) for cells in tables.values() for n in cells
                          if prepare.text(cells[n].get('B')) in prepare.NO_DATA}, set(prepare.NO_DATA))  # both spellings
        self.assertEqual(len(tables), 4)
        self.assertEqual(self.extract(tables), sorted(self.rows, key=lambda r: (r['indicator_id'], r['year'])))

    def test_a_shorter_file_stops(self):
        # Review Focus 5: a table whose last year is gone (a truncated or replaced file) stops the recipe.
        name = prepare.only_sheet(prepare.PASSENGER_DEMAND)
        cells = prepare.sheet(prepare.PASSENGER_DEMAND, name)
        with self.assertRaisesRegex(ValueError, 'earlier than the committed'):
            self.extract({(prepare.PASSENGER_DEMAND, name): without_last_year(cells, prepare.year_heading_row(cells))})


if __name__ == '__main__':
    unittest.main()
