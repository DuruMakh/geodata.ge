"""Regression tests for the annual environment and climate research package (stdlib unittest only)."""

from collections import Counter
import csv
from decimal import Decimal
import json
from pathlib import Path
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import prepare  # noqa: E402

POLLUTANTS = ['co', 'nox', 'so2', 'nh3', 'nmvoc', 'tsp', 'pm10', 'pm25']


def clear_caches():
    for cached in (prepare.workbook, prepare.locate, prepare.header_columns):
        if hasattr(cached, 'cache_clear'):
            cached.cache_clear()


def with_extra_year(rows, drop_last=False):
    """A copy of a parsed sheet as Geostat would print it a year later: a column right of each heading's last year, copying
    that year's cells (or, with `drop_last`, that column removed, as if the file were truncated). Later columns shift. Works on
    the reader's output, so it serves the old .xls workbooks as well as the .xlsx ones."""
    headers = [number for number, cells in rows.items() if prepare._is_header(cells)]
    out = {}
    for number, cells in rows.items():
        above = [header for header in headers if header <= number]
        if not above:
            out[number] = dict(cells)
            continue
        columns = {column: cell['value'] for column, cell in rows[max(above)].items() if column != 'A' and cell['kind'] == 'n'}
        last = prepare._column_number(max(columns, key=lambda column: columns[column]))
        shifted = {}
        for column, cell in cells.items():
            index = prepare._column_number(column)
            if drop_last and index == last:
                continue
            new_index = index + ((-1 if drop_last else 1) if index > last else 0)
            letters = prepare._column_letters(new_index - 1)
            shifted[letters] = dict(cell, cell=f'{letters}{number}')
            if index == last and not drop_last:
                letters = prepare._column_letters(index)
                value = cell['value'] + 1 if number == max(above) else cell['value']
                shifted[letters] = dict(cell, value=value, cell=f'{letters}{number}')
        out[number] = dict(sorted(shifted.items(), key=lambda item: prepare._column_number(item[0])))
    return out


def patched(source_ids, drop_last=False):
    """A stand-in for the package's cell reader: the named workbooks changed by `with_extra_year`, every other one as read."""
    original = prepare.workbook
    changed = {source_id: {name: with_extra_year(rows, drop_last) for name, rows in original(source_id).items()} for source_id in source_ids}
    return lambda source_id: changed.get(source_id) or original(source_id)


def find(rows, indicator_id, year):
    return next(row for row in rows if row['indicator_id'] == indicator_id and row['year'] == year)


def altered(rows, indicator_id, year, value):
    """A copy with one value changed and its published value kept equal, so only a cross-check can notice."""
    copied = [dict(row) for row in rows]
    row = find(copied, indicator_id, year)
    row['value'] = row['published_value'] = value
    row['decimals'] = prepare.decimals(value)
    return copied


class EnvironmentPackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = prepare.extract()
        with (prepare.ROOT / 'coverage.csv').open(encoding='utf-8-sig', newline='') as handle:
            cls.coverage = list(csv.DictReader(handle))

    def values(self, indicator_id):
        return {row['year']: row['value'] for row in self.rows if row['indicator_id'] == indicator_id}

    def count(self, indicator_id):
        return len(self.values(indicator_id))

    def test_counts(self):
        counted = Counter(row['indicator_id'] for row in self.rows)
        self.assertEqual({line['indicator_id']: int(line['observations']) for line in self.coverage}, dict(counted))
        families = Counter(row['indicator_id'].split('.')[1] for row in self.rows)
        # Each family counted from its table's shape, not from the generated file
        ghg, forest = self.count('environment.ghg.total'), self.count('environment.forest.timber_cut.georgia')
        self.assertEqual(families['ghg'], 16 * ghg - 1 - 10)  # HFCs start in 2001, SF6 in 2010
        self.assertEqual(families['air'], 8 * 3 * self.count('environment.air.co.total'))
        self.assertEqual(families['climate'], 12 * self.count('environment.climate.temperature.georgia'))
        self.assertEqual(families['water'], 15 * self.count('environment.water.gross'))
        self.assertEqual(families['waste'], 13 * self.count('environment.waste.collected.georgia'))
        # Tbilisi timber in no year, protected areas 2010-2012 and Tbilisi logging 2012-2018 are "…"; fires and burnt area
        self.assertEqual(families['forest'], 2 * 13 * forest - forest - 3 - 3 - 7 + 2 * self.count('environment.forest.fires'))
        self.assertGreaterEqual(families['aq'], 475)  # the 2025 edition's count; a new year only adds rows
        print(f'\nServed rows: {len(self.rows)}')
        self.assertGreaterEqual(len(self.rows), 2125)  # the 2025 edition's count
        prepare.validate(self.rows)

    def test_anchor_values(self):
        for indicator, year, expected in (('environment.ghg.total', 2000, '11.4'), ('environment.ghg.total', 2022, '20.1'),
                                          ('environment.ghg.per_person', 2022, '5.4'), ('environment.air.co.total', 2024, '86.4'),
                                          ('environment.aq.pm10_avg.tbilisi_a1', 2025, '31'), ('environment.aq.pm10_avg.rustavi_d1', 2025, '51'),
                                          ('environment.climate.temperature.georgia', 2024, '10.3'), ('environment.water.lost', 2025, '559.9'),
                                          ('environment.water.lost_share', 2025, '64.4'), ('environment.waste.collected.georgia', 2024, '1184'),
                                          ('environment.forest.timber_cut.georgia', 2024, '376215'),
                                          ('environment.forest.illegal_logging.georgia', 2014, '45915')):
            self.assertEqual(self.values(indicator)[year], expected, indicator)

    def test_published_values(self):
        land = self.values('environment.ghg.sector_land')
        self.assertEqual((land[2002], land[2022]), ('-6.7', '-5.8'))
        lulucf = Decimal(str(prepare.reread('geostat_env_ghg', 'B-3', 'E11')['value']))
        self.assertEqual(str(lulucf), '-6.6999999999999993')  # the floating noise Geostat stores, never served (row 11 is not used)
        self.assertEqual(self.values('environment.ghg.energy_stationary')[2000], '3.8')  # stored as 3.8000000000000003
        self.assertEqual(self.values('environment.forest.timber_cut.region_kakheti')[2023], '52954.015')  # stored as 52954.01500000112
        self.assertEqual(self.values('environment.ghg.gas_sf6')[2022], '1.14')
        for row in self.rows:
            self.assertEqual(row['decimals'], len(row['published_value'].split('.')[1]) if '.' in row['published_value'] else 0)
            places = Decimal(1).scaleb(-row['decimals'])
            self.assertEqual(Decimal(row['value']).quantize(places, rounding='ROUND_HALF_UP'), Decimal(row['published_value']))
        # The published value is the figure the table prints, which can have fewer decimals than the stored cell.
        shown = {(row['indicator_id'], row['year']): (row['value'], row['published_value']) for row in self.rows if row['published_value'] != row['value']}
        self.assertGreaterEqual(len(shown), 89)  # 89 in the 2025 edition
        self.assertEqual(shown[('environment.ghg.total', 2018)], ('17.66', '17.7'))
        self.assertEqual(shown[('environment.ghg.gas_sf6', 2022)], ('1.14', '1.1'))
        self.assertEqual(shown[('environment.aq.pm10_avg.rustavi_d2', 2025)], ('44.5', '45'))
        self.assertEqual(shown[('environment.forest.timber_cut.region_kakheti', 2023)], ('52954.015', '52954'))
        self.assertEqual(find(self.rows, 'environment.forest.timber_cut.region_kakheti', 2023)['decimals'], 0)

    def test_placeholders(self):
        self.assertNotIn(2000, self.values('environment.ghg.gas_hfcs'))  # "…"
        self.assertEqual(self.values('environment.ghg.gas_hfcs')[2001], '0')  # a printed zero is a value
        self.assertFalse(any(row['indicator_id'].startswith('environment.forest.timber_cut.region_tbilisi') for row in self.rows))  # "..." in every year
        logging = self.values('environment.forest.illegal_logging.region_tbilisi')
        self.assertNotIn(2015, logging)  # "…" is not available, even in the magnitude-nil table
        self.assertEqual(self.values('environment.forest.illegal_logging.region_guria')[2011], '0')  # "-" is magnitude nil there
        self.assertNotIn(2010, self.values('environment.aq.pm10_avg.tbilisi_a1'))  # "-" in the air quality table is "not available"
        self.assertNotIn(2024, self.values('environment.aq.pm10_avg.tbilisi_a4'))
        self.assertEqual(self.values('environment.aq.pm10_avg.tbilisi_a4')[2019], '47')  # printed "47*"
        self.assertEqual(self.values('environment.aq.no2_avg.kutaisi_b1')[2019], '46')  # printed "46*"
        for row in self.rows:
            cell = prepare.reread(row['source_id'], row['source_sheet'], row['source_cell'])
            if cell['kind'] == 's':
                printed = prepare.clean(cell['value'])
                self.assertTrue(printed.endswith('*') or (printed == '-' and row['source_id'] == 'geostat_env_illegal_logging'), row)

    def test_city_limits(self):
        pm25 = self.values('environment.aq.pm25_limit.kutaisi')
        self.assertEqual(sorted(pm25), list(range(2018, max(pm25) + 1)))  # Kutaisi's stations measure from 2018, the printed limit from 1990
        self.assertEqual((pm25[2019], pm25[2020]), ('25', '20'))
        self.assertEqual(set(self.values('environment.aq.pm10_limit.tbilisi').values()), {'40'})
        self.assertFalse(any('zestaponi' in row['indicator_id'] and '_limit' in row['indicator_id'] for row in self.rows))
        tsp = self.values('environment.aq.tsp_avg.zestaponi_e1')
        self.assertEqual(sorted(tsp), list(range(2005, max(tsp) + 1)))
        self.assertFalse(any(row['indicator_id'] == 'environment.aq.pm10_days.zugdidi_f1' and row['year'] < 2024 for row in self.rows))

    def test_altered_cell_fails(self):
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(altered(self.rows, 'environment.aq.pm10_avg.mestia_i1', 2025, '10'))
        with self.assertRaisesRegex(ValueError, 'does not add up'):
            prepare.validate(altered(self.rows, 'environment.ghg.sector_energy', 2022, '14.2'))
        with self.assertRaisesRegex(ValueError, 'does not add up'):
            prepare.validate(altered(self.rows, 'environment.waste.collected.region_guria', 2024, '35'))
        with self.assertRaisesRegex(ValueError, 'Anchor'):
            prepare.validate(altered(self.rows, 'environment.aq.pm10_limit.rustavi', 2025, '50'))
        with self.assertRaisesRegex(ValueError, 'Coverage'):
            prepare.validate(self.rows[1:])
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            prepare.validate(self.rows + [dict(self.rows[0])])
        with self.assertRaisesRegex(ValueError, 'Coverage'):
            prepare.validate(self.rows + [dict(find(self.rows, 'environment.ghg.gas_hfcs', 2001), year=2000)])  # a 0 over the "…" cell
        with self.assertRaisesRegex(ValueError, 'outside'):
            prepare.validate(self.rows + [dict(find(self.rows, 'environment.water.gross', 2025), year=max(self.values('environment.water.gross')) + 1)])
        changed = [dict(row) for row in self.rows]
        find(changed, 'environment.water.gross', 2025)['unit'] = 'percent'
        with self.assertRaisesRegex(ValueError, 'Unexpected unit'):
            prepare.validate(changed)

    def test_rounding(self):
        self.assertEqual(prepare.published({'kind': 'n', 'value': Decimal('-6.699999999999999')}, 'geostat_env_ghg'), ('-6.7', False))
        self.assertEqual(prepare.published({'kind': 'n', 'value': Decimal('876749.0')}, 'geostat_env_timber'), ('876749', False))
        self.assertEqual(prepare.published({'kind': 's', 'value': '…'}, 'geostat_env_illegal_logging'), None)
        self.assertEqual(prepare.published({'kind': 's', 'value': '-'}, 'geostat_env_timber'), None)
        with self.assertRaisesRegex(ValueError, 'Unexpected cell content'):
            prepare.published({'kind': 's', 'value': '12 3'}, 'geostat_env_timber')

    def test_manifest_and_report(self):
        manifest = json.loads((prepare.ROOT / 'source-manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(len(manifest), len(prepare.FILES) + 6)
        self.assertEqual(len({record['source_id'] for record in manifest}), len(manifest))
        # Addresses and retrieval dates are the topic's source-archives rows, which the update tool rewrites
        archive = prepare._archive()
        for record in manifest:
            self.assertTrue((prepare.ROOT / record['local_file']).exists(), record['local_file'])
            self.assertEqual(record['retrieved_at'], archive[record['local_file']][1])
            if not record['local_file'].endswith('.html'):
                self.assertEqual(record['resolved_file_url'], archive[record['local_file']][0])
                self.assertRegex(record['resolved_file_url'], r'^https://www\.geostat\.ge/media/\d+/')
        report = json.loads((prepare.ROOT / 'validation-report.json').read_text(encoding='utf-8'))
        self.assertEqual((report['status'], report['primary_observation_count'], report['imputed_values'], report['calculated_values']),
                         ('passed', len(self.rows), 0, 0))
        self.assertEqual(report['placeholder_cells_in_served_values'], 0)
        self.assertEqual(sum(report['observations_by_source'].values()), len(self.rows))
        self.assertGreaterEqual(len(report['footnoted_number_cells']), 4)  # four in the 2025 edition

    def test_generated_files_are_current(self):
        prepare.build(check=True)

    def test_one_more_year_is_served_without_code_changes(self):
        """Geostat's next edition: every served table one year longer (the .xls ones through a patched cell reader). Every
        series that reached its table's last year gains the next one, re-read from its new cell, with no code edit; every check
        still passes and no earlier row moves."""
        original = prepare.workbook
        try:
            last = {indicator: max(prepare.printed_years(indicator)) for indicator in {row['indicator_id'] for row in self.rows}}
            prepare.workbook = patched(prepare.SERVED_SOURCES)
            clear_caches()
            rows = prepare.extract()
            prepare.validate(rows)
            prepare.assert_no_row_removed(rows)
            before = {(row['indicator_id'], row['year']): row['value'] for row in self.rows}
            after = {(row['indicator_id'], row['year']): row['value'] for row in rows}
            self.assertEqual({key: after[key] for key in before}, before)
            reaching = {indicator for indicator, year in before if year == last[indicator]}
            self.assertEqual(set(after) - set(before), {(indicator, last[indicator] + 1) for indicator in reaching})
            for indicator in reaching:
                self.assertEqual(after[(indicator, last[indicator] + 1)], before[(indicator, last[indicator])])
            self.assertEqual(len(rows), len(self.rows) + len(reaching))
            self.assertIn(('environment.forest.fires', last['environment.forest.fires'] + 1), after)  # an .xls table
        finally:
            prepare.workbook = original
            clear_caches()

    def test_a_shorter_file_stops(self):
        original = prepare.workbook
        try:
            prepare.workbook = patched([prepare.FIRES], drop_last=True)
            clear_caches()
            rows = prepare.extract()
            with self.assertRaisesRegex(ValueError, 'removed.*earlier than'):
                prepare.assert_no_row_removed(rows)
        finally:
            prepare.workbook = original
            clear_caches()


if __name__ == '__main__':
    unittest.main()
