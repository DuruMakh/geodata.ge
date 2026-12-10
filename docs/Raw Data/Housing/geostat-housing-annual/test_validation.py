"""Regression tests for the annual Geostat housing and construction research package (stdlib unittest only)."""

import csv
from collections import Counter, defaultdict
from decimal import Decimal
import importlib.util
from pathlib import Path
import re
import shutil
import sys
import tempfile
import unittest
from zipfile import ZipFile

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import one_more_year  # noqa: E402
import prepare  # noqa: E402

REGIONS = ['region_tbilisi', 'region_adjara', 'region_guria', 'region_imereti', 'region_kakheti', 'region_mtskheta_mtianeti',
           'region_racha_lechkhumi_kvemo_svaneti', 'region_samegrelo_zemo_svaneti', 'region_samtskhe_javakheti',
           'region_kvemo_kartli', 'region_shida_kartli']
TYPES = ['residential', 'trade', 'administrative', 'hotels', 'cafes', 'industrial', 'farm', 'fuel', 'parking', 'education',
         'preschool', 'health', 'sports', 'culture', 'pharmacy', 'holiday_camps', 'other']
DISTRICTS = ['gldani', 'didube', 'vake', 'isani', 'krtsanisi', 'mtatsminda', 'nadzaladevi', 'saburtalo', 'samgori', 'chughureti']
MEASURES = ['permits', 'completed']


def find(rows, indicator_id, year):
    return next(row for row in rows if row['indicator_id'] == indicator_id and row['year'] == year)


def series(rows, indicator_id):
    return {row['year']: Decimal(row['value']) for row in rows if row['indicator_id'] == indicator_id}


def patched(rows, indicator_id, year, delta):
    """A copy with one value moved by delta and its published value kept consistent, so only the check under test fails."""
    copy = [dict(row) for row in rows]
    row = find(copy, indicator_id, year)
    row['value'] = str(Decimal(row['value']) + delta)
    row['published_value'] = prepare.published(row['value'], prepare.UNIT_PLACES[row['unit']])
    return copy


LAST = prepare.last_year('permits')  # The last full year the files print; the tests read it from them, as the recipe does.


class HousingPackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = prepare.extract()
        with open(prepare.ROOT / 'coverage.csv', encoding='utf-8-sig', newline='') as handle:
            cls.coverage = list(csv.DictReader(handle))

    def test_counts(self):
        counts = Counter(row['indicator_id'] for row in self.rows)
        expected = {row['indicator_id']: int(row['observations']) for row in self.coverage}
        self.assertEqual(dict(counts), expected)
        self.assertEqual(len(self.rows), sum(expected.values()))
        print(f'\n{len(self.rows)} observations')
        for row in self.coverage:
            years = series(self.rows, row['indicator_id'])
            self.assertEqual((min(years), max(years)), (int(row['first_year']), int(row['last_year'])), row['indicator_id'])
            gaps = [year for year in range(min(years), max(years) + 1) if year not in years]
            self.assertEqual(row['unavailable_years'], ';'.join(map(str, gaps)), row['indicator_id'])
        self.assertEqual(sum(row['value_status'] != 'official' or row['basis'] != 'actual' for row in self.rows), 0)
        prepare.validate(self.rows)

    def test_altered_cell_fails(self):
        # A change too small to move the published price is still caught by re-reading the cell.
        copy = patched(self.rows, 'housing.price_flat.district_vake', 2024, Decimal('0.01'))
        self.assertEqual(find(copy, 'housing.price_flat.district_vake', 2024)['published_value'],
                         find(self.rows, 'housing.price_flat.district_vake', 2024)['published_value'])
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(copy)
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(patched(self.rows, 'housing.permits_count.region_tbilisi_residential', 2025, Decimal(1)))
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(patched(self.rows, 'housing.price_index.flats', 2023, Decimal('0.01')))
        copy = [dict(row) for row in self.rows]
        find(copy, 'housing.price_index.total', 2020)['published_value'] = '107.3'
        with self.assertRaisesRegex(ValueError, 'published'):
            prepare.validate(copy)
        with self.assertRaisesRegex(ValueError, 'Coverage'):
            prepare.validate(self.rows[1:])

    def test_type_columns_by_name(self):
        # Review Focus 1: columns are found by header text, whatever their position or spelling in each year's sheet.
        self.assertEqual(find(self.rows, 'housing.permits_count.type_residential', 2006)['value'], '1279')
        self.assertEqual(find(self.rows, 'housing.permits_count.type_residential', 2025)['value'], '8167')
        for measure in ('count', 'area'):
            self.assertNotIn(2008, series(self.rows, f'housing.permits_{measure}.type_preschool'))
            self.assertEqual(set(series(self.rows, f'housing.permits_{measure}.type_preschool')), set(range(2006, LAST + 1)) - {2008})
            self.assertEqual(set(series(self.rows, f'housing.permits_{measure}.type_holiday_camps')), {2022, 2023})
            self.assertFalse([row for row in self.rows if row['indicator_id'] == f'housing.completed_{measure}.type_holiday_camps'])
            # The completed sheets lack the pre-school column in the years where Geostat printed no such buildings.
            self.assertEqual(set(range(2006, LAST + 1)) - set(series(self.rows, f'housing.completed_{measure}.type_preschool')),
                             {2006, 2009, 2011, 2012, 2021})
        types = {row['indicator_id'].split('.')[2][5:] for row in self.rows if row['indicator_id'].split('.')[2].startswith('type_')}
        self.assertEqual(types, set(TYPES))
        # The first and last year of every sheet read the same type by name although the columns moved.
        row = find(self.rows, 'housing.permits_count.type_residential', 2006)
        self.assertEqual((row['source_sheet'], row['source_cell']), ('2006', 'D7'))
        row = find(self.rows, 'housing.permits_count.type_residential', 2025)
        self.assertEqual((row['source_sheet'], row['source_cell']), ('2025', 'E5'))

    def test_parts_add_up(self):
        for measure in MEASURES:
            for unit, tolerance in (('count', Decimal(0)), ('area', Decimal(1))):
                total = series(self.rows, f'housing.{measure}_{unit}.total')
                self.assertEqual(set(total), set(range(2006, LAST + 1)))
                known = prepare.KNOWN_DIFFERENCES.get((f'{measure}_{unit}', 'region'), {})
                for year in range(2006, LAST + 1):
                    regions = sum(series(self.rows, f'housing.{measure}_{unit}.{region}')[year] for region in REGIONS)
                    types = sum(row_value for row_value in (
                        series(self.rows, f'housing.{measure}_{unit}.type_{kind}').get(year, Decimal(0)) for kind in TYPES))
                    self.assertLessEqual(abs(regions - total[year]), tolerance, (measure, unit, year))
                    self.assertEqual(str(regions - total[year]) if regions != total[year] else None, known.get(year), (measure, unit, year))
                    self.assertLessEqual(abs(types - total[year]), tolerance, (measure, unit, year))
        # The by-type sheets print their own region totals; they equal the regional workbooks'.
        checked = prepare.type_totals_agree()
        self.assertEqual(checked, 4 * (LAST - 2006 + 1) * 12)
        with self.assertRaisesRegex(ValueError, 'add up'):
            prepare.validate(patched(self.rows, 'housing.permits_count.region_guria', 2025, Decimal(10)))
        with self.assertRaisesRegex(ValueError, 'add up'):
            prepare.validate(patched(self.rows, 'housing.completed_count.type_trade', 2015, Decimal(10)))
        with self.assertRaisesRegex(ValueError, 'add up'):
            prepare.validate(patched(self.rows, 'housing.permits_area.region_adjara', 2010, Decimal(10)))

    def test_fourth_quarter_cells(self):
        # Review Focus 2: every price value is the IV column of its year; the quarters of a year Geostat has not finished are not served.
        prices = [row for row in self.rows if row['indicator_id'].split('.')[1].startswith('price_')]
        last = prepare.price_last_years()
        self.assertEqual(len(prices), 3 * (last['price_index'] - 2019) + 2 * 10 * (last['price_flat'] - 2020))
        for row in prices:
            rows = prepare.sheet(row['source_id'], row['source_sheet'])
            column, number = re.fullmatch(r'([A-Z]+)(\d+)', row['source_cell']).groups()
            quarter = next(cells[column]['value'].strip() for n, cells in sorted(rows.items(), reverse=True)
                           if n < int(number) and column in cells and cells[column]['kind'] == 's'
                           and cells[column]['value'].strip() in ('I', 'II', 'III', 'IV'))
            self.assertEqual(quarter, 'IV', row)
        self.assertEqual(find(self.rows, 'housing.price_index.total', 2020)['published_value'], '107.2')
        self.assertEqual(set(series(self.rows, 'housing.price_index.flats')), set(range(2020, last['price_index'] + 1)))
        self.assertEqual(set(series(self.rows, 'housing.price_flat.district_vake')), set(range(2021, last['price_flat'] + 1)))

    def test_part_years_are_not_served(self):
        # Review Focus 2: the files print columns of a year that is not finished; the yearly CSV gains nothing for it. Each is proved
        # to be in the file, so a later edition without one does not turn this into a test of nothing.
        for measure, source_id in prepare.REGIONAL.items():
            name = prepare.sheet_names(source_id)[0]
            heading = [cell['value'] for cell in next(cells for cells in prepare.sheet(source_id, name).values() if cells.get('A', {}).get('value') == 'Region').values()
                       if cell['kind'] == 's' and prepare.PART_YEAR.fullmatch(prepare.clean(cell['value']))]
            self.assertEqual(len(heading), 1, measure)
            part_year = int(prepare.PART_YEAR.fullmatch(prepare.clean(heading[0])).group(1))
            self.assertEqual(part_year, prepare.last_year(measure) + 1)
            self.assertFalse([row for row in self.rows if row['indicator_id'].split('.')[1].startswith(measure) and row['year'] > prepare.last_year(measure)])
        for measure, table_name, source_id, groups, columns in ((m, n, s, g, c) for m, n, s, g, c in prepare.price_tables()):
            cells = prepare.sheet(source_id, table_name)
            year_row = next(n for n, row in cells.items() if any(c['kind'] == 'n' and c['value'] == max(columns) + 1 for c in row.values()))
            start = prepare.column_number(next(c for c, cell in cells[year_row].items() if cell['kind'] == 'n' and cell['value'] == max(columns) + 1))
            quarters = [prepare.text(cells[year_row + 1].get(prepare.column_letters(n))) for n in range(start, start + 4)]
            self.assertEqual(quarters, ['I', 'II', 'III', ''], measure)  # three quarters printed, not four
            self.assertFalse([row for row in self.rows if row['indicator_id'].split('.')[1] == measure and row['year'] > max(columns)])
        for source_id in (prepare.PERMITS_TYPES, prepare.COMPLETED_TYPES):
            self.assertEqual(prepare.type_sheet_years(source_id), list(range(2006, LAST + 1)))
        self.assertFalse([row for row in self.rows if row['year'] > LAST + 1])

    def test_regional_workbook_part_year_pair_not_served(self):
        # The regional workbooks print a "<year> January-<month>" column pair; it is read as a heading and never served.
        for measure, source_id in prepare.REGIONAL.items():
            self.assertEqual(sorted(prepare.regional_table(source_id)[0]), list(range(2006, prepare.last_year(measure) + 1)))

    def test_anchor_values(self):
        # The first year of each series is pinned as printed (Geostat has not revised them); later years carry no anchor.
        anchors = {('housing.permits_count.total', 2006): '2725', ('housing.permits_area.total', 2006): '3201067',
                   ('housing.completed_count.total', 2006): '663', ('housing.completed_area.total', 2006): '221849',
                   ('housing.permits_area.region_tbilisi', 2006): '1181615', ('housing.permits_count.region_guria', 2006): '127',
                   ('housing.price_index.total', 2020): '107.2'}
        for (indicator, year), value in anchors.items():
            self.assertEqual(find(self.rows, indicator, year)['published_value'], value, indicator)
        self.assertEqual(prepare.ANCHORS, anchors)
        # Gldani flats 2022 Q4 is the stored 2698.18 (Flats I6), displayed as 2698 by the cell's format.
        row = find(self.rows, 'housing.price_flat.district_gldani', 2022)
        self.assertEqual((row['source_sheet'], row['source_cell'], row['value'], row['published_value']),
                         ('Flats', 'I6', '2698.18', '2698'))
        self.assertEqual(prepare.token(prepare.source_cell(row)), '2698.18')
        self.assertEqual(prepare.VALUE_ANCHORS, {('housing.price_flat.district_gldani', 2022): '2698.18'})

    def test_display_rounding(self):
        self.assertEqual(prepare.published('8.4499999999999993', 1), '8.5')
        self.assertEqual(prepare.published('5873.77', 0), '5874')
        self.assertEqual(prepare.published('1404055.5', 0), '1404056')
        # The 2023 and 2024 by-type sheets store a few areas with decimals; they are published in whole square metres.
        row = find(self.rows, 'housing.permits_area.type_residential', 2024)
        self.assertEqual((row['value'], row['published_value']), ('8737406.53', '8737407'))
        self.assertEqual(find(self.rows, 'housing.permits_area.total', 2024)['value'], '12040430')

    def test_committed_outputs_reproduce(self):
        prepare.build(check=True)

    def test_type_columns_follow_the_recorded_changes(self):
        # A year has the type columns of the year before, except where a change is recorded: so a new year must print the last one's.
        for measure in ('permits', 'completed'):
            for year in range(2006, LAST + 1):
                self.assertEqual(set(prepare.type_sheet(prepare.BY_TYPE[measure], year)['columns']), prepare.type_columns_expected(measure, year), (measure, year))
            self.assertEqual(prepare.type_columns_expected(measure, LAST + 5), prepare.type_columns_expected(measure, LAST))

    def test_unit_and_basis(self):
        units = defaultdict(set)
        for row in self.rows:
            units[row['indicator_id'].split('.')[1]].add(row['unit'])
        self.assertEqual(dict(units), {'permits_count': {'count'}, 'permits_area': {'square_metres'}, 'completed_count': {'count'},
                                       'completed_area': {'square_metres'}, 'price_index': {'index_2020'},
                                       'price_flat': {'gel_per_square_metre'}, 'price_house': {'gel_per_square_metre'}})


def load_copy(root):
    """The package's prepare.py run from a repository layout under `root`, so that its files are the copy's."""
    spec = importlib.util.spec_from_file_location(f'housing_prepare_{abs(hash(str(root)))}', root / Path(prepare.PACKAGE) / 'prepare.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def copy_repository(root):
    """A repository layout holding only what the recipe and its fixture read: the package, the shared reader, and the archive rows."""
    shutil.copytree(prepare.ROOT, root / Path(prepare.PACKAGE), ignore=shutil.ignore_patterns('__pycache__'))
    shared = Path('docs/Raw Data/Unemployment/geostat-labour-force-annual/prepare.py')
    (root / shared).parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(prepare.REPO / shared, root / shared)
    archive = root / prepare.ARCHIVE.relative_to(prepare.REPO)
    archive.parent.mkdir(parents=True)
    shutil.copyfile(prepare.ARCHIVE, archive)
    return archive


OUTPUTS = ['source-manifest.csv', 'source-manifest.json', 'housing-annual.csv', 'coverage.csv', 'validation-report.json']


class NextYearTests(unittest.TestCase):
    def test_runs_on_a_file_with_one_more_year_with_no_code_edit(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = copy_repository(root)
            one_more_year.extend_root(root)
            before = {(row['indicator_id'], row['year']): row for row in prepare.extract()}
            package = load_copy(root)
            report = package.build()
            after = {(row['indicator_id'], row['year']): row for row in package.extract()}
            self.assertEqual(package.last_years(), {measure: year + 1 for measure, year in prepare.last_years().items()})
            # Every series that still runs gains its new year (permits holiday camps ended in 2023), and nothing earlier moves.
            series_ids = {indicator for indicator, _ in before} - {'housing.permits_count.type_holiday_camps', 'housing.permits_area.type_holiday_camps'}
            new = {key for key in after if key not in before}
            self.assertEqual(new, {(i, package.last_years()[i.split('.')[1]]) for i in series_ids})
            self.assertEqual(len(after), len(before) + len(series_ids))
            for key, row in before.items():
                self.assertEqual((after[key]['value'], after[key]['published_value']), (row['value'], row['published_value']), key)
            for indicator, year in new:  # the new values are the fixture's, read back from their cells
                self.assertEqual(after[(indicator, year)]['basis'], 'actual')
            self.assertEqual(report['primary_observation_count'], len(after))
            text = archive.read_text(encoding='utf-8-sig')
            self.assertIn(f'geostat_housing_permits_regions,housing,2006-{LAST + 1},', text)
            self.assertIn(f'geostat_housing_price_index,housing,2020-{LAST + 1},', text)
            self.assertIn(f'geostat_housing_tbilisi_prices,housing,2021-{LAST + 1},', text)
            self.assertIn(f'geostat_housing_completed_zip,housing,2006-{LAST + 1},', text)
            package.build(check=True)

    def test_re_run_on_unchanged_files_is_byte_identical(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = copy_repository(root)
            package = load_copy(root)
            package.build()
            first = {name: (root / Path(prepare.PACKAGE) / name).read_bytes() for name in OUTPUTS}
            first_archive = archive.read_bytes()
            package.build()
            self.assertEqual({name: (root / Path(prepare.PACKAGE) / name).read_bytes() for name in OUTPUTS}, first)
            self.assertEqual(archive.read_bytes(), first_archive)
            for name in OUTPUTS:  # and they are the committed files
                self.assertEqual((prepare.ROOT / name).read_bytes(), first[name], name)
            self.assertEqual(first_archive, prepare.ARCHIVE.read_bytes())

    def test_a_file_that_is_not_the_archived_one_stops_the_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            path = root / Path(prepare.PACKAGE) / 'official/RPPI-compared-to-2020-average.xlsx'
            path.write_bytes(path.read_bytes() + b'\0')
            with self.assertRaisesRegex(ValueError, 'source-archives row describes'):
                load_copy(root).build()

    def test_a_workbook_that_is_not_its_zips_member_stops_the_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = copy_repository(root)
            relative = Path(prepare.PACKAGE) / 'official/Permissions_ENG' / prepare.member_file('geostat_housing_permits_types').rsplit('/', 1)[-1]
            data = (root / relative).read_bytes() + b'\0'
            (root / relative).write_bytes(data)
            one_more_year.update_archive_rows(root, {relative.as_posix(): data})  # the row follows the file, the zip does not
            with self.assertRaisesRegex(ValueError, 'not the member of its zip'):
                load_copy(root).build()

    def test_a_member_is_found_by_its_code_when_geostat_renames_it(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = copy_repository(root)
            folder = root / Path(prepare.PACKAGE) / 'official/Permissions_ENG'
            old = next(folder.glob('0503EN020102c*.xls'))
            new = folder / '0503EN020102c_Permissions by type_ 2006-2026 ENG.xls'
            old.rename(new)
            old_path = (Path(prepare.PACKAGE) / 'official/Permissions_ENG' / old.name).as_posix()
            text = archive.read_text(encoding='utf-8-sig').replace(old_path, (Path(prepare.PACKAGE) / 'official/Permissions_ENG' / new.name).as_posix())
            archive.write_bytes(b'\xef\xbb\xbf' + text.replace(old.name, new.name).encode('utf-8'))
            package = load_copy(root)
            self.assertEqual(package.FILE['geostat_housing_permits_types'], f'official/Permissions_ENG/{new.name}')
            package.build()
            self.assertEqual((root / Path(prepare.PACKAGE) / 'housing-annual.csv').read_bytes(), (prepare.ROOT / 'housing-annual.csv').read_bytes())

    def test_a_new_year_whose_columns_differ_from_the_last_stops_the_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            one_more_year.extend_root(root)
            relative = Path(prepare.PACKAGE) / prepare.member_file('geostat_housing_completed_types')
            book = one_more_year.read_book((root / relative).read_bytes(), 'types')
            sheet = book[str(LAST + 1)]
            header = next(n for n, cells in sheet.items() if any(prepare.type_of(str(cell['v'])) == 'hotels' for cell in cells.values()))
            column = next(c for c, cell in sheet[header].items() if prepare.type_of(str(cell['v'])) == 'hotels')
            for cells in sheet.values():
                cells.pop(column, None)
            data = one_more_year.write_book(book)
            (root / relative).write_bytes(data)
            zip_relative = Path(prepare.PACKAGE) / 'official/Completed_ENG.zip'
            zipped = one_more_year._replace_member((root / zip_relative).read_bytes(), '0503EN020104b', data)
            (root / zip_relative).write_bytes(zipped)
            one_more_year.update_archive_rows(root, {relative.as_posix(): data, zip_relative.as_posix(): zipped})
            with self.assertRaisesRegex(ValueError, 'Unexpected type columns'):
                load_copy(root).build()

    def test_workbooks_that_end_in_different_years_stop_the_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            one_more_year.extend_root(root)
            # Geostat updated the regional workbook only: its by-type workbook still ends a year earlier.
            relative = Path(prepare.PACKAGE) / prepare.member_file('geostat_housing_permits_types')
            book = one_more_year.read_book((root / relative).read_bytes(), 'types')
            del book[str(LAST + 1)]
            data = one_more_year.write_book(book)
            (root / relative).write_bytes(data)
            zip_relative = Path(prepare.PACKAGE) / 'official/Permissions_ENG.zip'
            zipped = one_more_year._replace_member((root / zip_relative).read_bytes(), '0503EN020102c', data)
            (root / zip_relative).write_bytes(zipped)
            one_more_year.update_archive_rows(root, {relative.as_posix(): data, zip_relative.as_posix(): zipped})
            with self.assertRaisesRegex(ValueError, 'print different years'):
                load_copy(root).build()


if __name__ == '__main__':
    unittest.main()
