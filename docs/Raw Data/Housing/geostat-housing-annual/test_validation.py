"""Regression tests for the annual Geostat housing and construction research package (stdlib unittest only)."""

import csv
import hashlib
from collections import Counter, defaultdict
from decimal import Decimal
import importlib.util
from pathlib import Path
import re
import shutil
import sys
import tempfile
import unittest
from unittest import mock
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
        with self.assertRaisesRegex(ValueError, r'add up to the total in 2010: parts minus total is 10, at most 1 is allowed'):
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
        # The sheets of the years through TYPE_PINNED_THROUGH print the recorded columns; a later sheet is accepted as printed.
        for measure in ('permits', 'completed'):
            for year in range(2006, min(LAST, prepare.TYPE_PINNED_THROUGH) + 1):
                self.assertEqual(set(prepare.type_sheet(prepare.BY_TYPE[measure], year)['columns']), prepare.type_columns_pinned(measure, year), (measure, year))
            self.assertIsNone(prepare.type_columns_pinned(measure, prepare.TYPE_PINNED_THROUGH + 1))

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


def archive_records(path):
    return {row['source_id']: row for row in csv.DictReader(path.read_text(encoding='utf-8-sig').splitlines())}


def rewrite_member(root, source_id, change):
    """Changes the by-type workbook of `source_id` in the copy (the member and the zip it comes from, whose row follows the zip)."""
    package = load_copy(root)
    zip_source, _, code = package.MEMBERS[source_id]
    relative = Path(prepare.PACKAGE) / package.FILE[source_id]
    book = one_more_year.read_book((root / relative).read_bytes(), 'types')
    change(book)
    data = one_more_year.write_book(book)
    (root / relative).write_bytes(data)
    zip_relative = Path(prepare.PACKAGE) / package.FILE[zip_source]
    zipped = one_more_year._replace_member((root / zip_relative).read_bytes(), code, data)
    (root / zip_relative).write_bytes(zipped)
    one_more_year.update_archive_rows(root, {zip_relative.as_posix(): zipped})


def drop_type_column(book, type_id, keep_total):
    """Removes a type's column from the new year's sheet. With `keep_total` the Georgia rows' figures of that column move into the
    'other' column first, so the types still add up: Geostat leaves a column out when there were no buildings of the type."""
    sheet = book[str(LAST + 1)]
    header = next(n for n, cells in sheet.items() if any(prepare.type_of(str(cell['v'])) == 'residential' for cell in cells.values()))
    column = next(c for c, cell in sheet[header].items() if prepare.type_of(str(cell['v'])) == type_id)
    other = next(c for c, cell in sheet[header].items() if prepare.type_of(str(cell['v'])) == 'other')
    if keep_total:
        georgia = next(n for n in sorted(sheet) if n > header and one_more_year._text(sheet[n].get('A')) == 'Georgia- total')
        for number in (georgia, georgia + 1):
            sheet[number][other]['v'] += sheet[number][column]['v']
    for cells in sheet.values():
        cells.pop(column, None)


class NextYearTests(unittest.TestCase):
    def test_runs_on_a_file_with_one_more_year_with_no_code_edit(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = copy_repository(root)
            one_more_year.extend_root(root)
            before = {(row['indicator_id'], row['year']): row for row in prepare.extract()}
            folder = root / Path(prepare.PACKAGE) / 'official/Permissions_ENG'
            self.assertEqual(len(list(folder.glob('0503EN020102c*'))), 2)  # the old copy beside the new one, as unzipping over the folder leaves it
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

    def test_a_member_geostat_renames_is_followed_without_a_hand_edit(self):
        # The by-type workbook of each zip carries its year range in its name: the new file has a new name, the old copy is still
        # in the folder, and the row of the member (path, official file name, title, size, hash, date, URL) follows the zip's member.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = copy_repository(root)
            old_rows = archive_records(archive)
            one_more_year.extend_root(root)
            package = load_copy(root)
            with self.assertRaisesRegex(ValueError, 'earlier edition'):
                package.build(check=True)  # a check never deletes
            package.build()
            for source_id, zip_id, folder, code in (('geostat_housing_permits_types', 'geostat_housing_permits_zip', 'Permissions_ENG', '0503EN020102c'),
                                                    ('geostat_housing_completed_types', 'geostat_housing_completed_zip', 'Completed_ENG', '0503EN020104b')):
                new_name = f'{code}_{"Permissions" if "permits" in source_id else "Completed"} by type_ 2006-{LAST + 1} ENG.xls'
                directory_of = root / Path(prepare.PACKAGE) / 'official' / folder
                self.assertEqual([path.name for path in directory_of.glob(f'{code}*')], [new_name])
                row, zipped = archive_records(archive)[source_id], archive_records(archive)[zip_id]
                data = (directory_of / new_name).read_bytes()
                self.assertEqual((row['official_filename'], row['repository_source_path'], row['byte_size'], row['sha256']),
                                 (new_name, f'{prepare.PACKAGE}/official/{folder}/{new_name}', str(len(data)), hashlib.sha256(data).hexdigest()))
                self.assertEqual((row['retrieved_at'], row['official_url_or_archive_url']), (zipped['retrieved_at'], zipped['official_url_or_archive_url']))
                self.assertIn(f'2006-{LAST + 1}', row['display_title_ka'])
                self.assertEqual(row['public_download_path'], old_rows[source_id]['public_download_path'])  # no public path changes
            for source_id in ('geostat_housing_permits_quarterly', 'geostat_housing_permits_municipalities', 'geostat_housing_completed_quarterly'):
                self.assertEqual(archive_records(archive)[source_id], old_rows[source_id], source_id)  # members that did not change keep their rows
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
            copy_repository(root)
            relative = Path(prepare.PACKAGE) / prepare.FILE['geostat_housing_permits_types']
            (root / relative).write_bytes((root / relative).read_bytes() + b'\0')
            with self.assertRaisesRegex(ValueError, 'not the member of its zip'):
                load_copy(root).build()

    def test_a_member_that_is_not_unzipped_stops_the_run_with_the_command(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            (root / Path(prepare.PACKAGE) / prepare.FILE['geostat_housing_completed_types']).unlink()
            with self.assertRaisesRegex(ValueError, 'not unzipped.*unzip -oj'):
                load_copy(root).build()

    def test_a_new_year_with_a_type_column_left_out_for_want_of_buildings_runs(self):
        # Geostat drops a type column when there were no buildings of that type: 9 of the 19 transitions so far. No code edit.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            one_more_year.extend_root(root)
            rewrite_member(root, 'geostat_housing_completed_types', lambda book: drop_type_column(book, 'hotels', keep_total=True))
            package = load_copy(root)
            package.build()
            keys = {(row['indicator_id'], row['year']) for row in package.extract()}
            self.assertIn(('housing.completed_count.type_hotels', LAST), keys)
            self.assertNotIn(('housing.completed_count.type_hotels', LAST + 1), keys)
            self.assertIn(('housing.completed_count.type_trade', LAST + 1), keys)
            package.build(check=True)

    def test_a_new_year_that_loses_a_type_column_with_values_fails_the_add_up_check(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            one_more_year.extend_root(root)
            rewrite_member(root, 'geostat_housing_completed_types', lambda book: drop_type_column(book, 'hotels', keep_total=False))
            with self.assertRaisesRegex(ValueError, r'completed count types do not add up to the total in %d: parts minus total is -\d+' % (LAST + 1)):
                load_copy(root).build()

    def test_a_new_year_with_an_unknown_type_heading_stops_the_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            one_more_year.extend_root(root)

            def rename(book):
                sheet = book[str(LAST + 1)]
                header = next(n for n, cells in sheet.items() if any(prepare.type_of(str(cell['v'])) == 'residential' for cell in cells.values()))
                column = next(c for c, cell in sheet[header].items() if prepare.type_of(str(cell['v'])) == 'hotels')
                sheet[header][column]['v'] = 'Greenhouses'
            rewrite_member(root, 'geostat_housing_completed_types', rename)
            with self.assertRaisesRegex(ValueError, 'Unexpected heading'):
                load_copy(root).build()

    def test_the_pinned_years_keep_their_type_columns(self):
        # A change in the columns of a year through TYPE_PINNED_THROUGH still stops the run: those years are checked, not accepted.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)

            def drop(book):
                sheet = book['2015']
                header = next(n for n, cells in sheet.items() if any(prepare.type_of(str(cell['v'])) == 'residential' for cell in cells.values()))
                column = next(c for c, cell in sheet[header].items() if prepare.type_of(str(cell['v'])) == 'hotels')
                for cells in sheet.values():
                    cells.pop(column, None)
            rewrite_member(root, 'geostat_housing_completed_types', drop)
            with self.assertRaisesRegex(ValueError, "Unexpected type columns in 2015: \\['hotels'\\]"):
                load_copy(root).build()

    def test_regions_one_square_metre_off_pass_and_a_larger_difference_is_a_failure_that_states_it(self):
        def run(delta):
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                copy_repository(root)
                one_more_year.extend_root(root)
                relative = Path(prepare.PACKAGE) / 'official/0503EN020101_Permissions.xls'
                book = one_more_year.read_book((root / relative).read_bytes(), 'regional')
                (name,) = book
                rows = book[name]
                head = next(n for n, cells in rows.items() if one_more_year._text(cells.get('A')) == 'Region')
                column = next(c for c, cell in rows[head].items() if cell['k'] == 'n' and cell['v'] == LAST + 1)
                area = one_more_year._letters(one_more_year._number(column) + 1)
                total = next(n for n in rows if one_more_year._text(rows[n].get('A')) == 'Georgia- total')
                rows[total][area]['v'] += delta
                data = one_more_year.write_book(book)
                (root / relative).write_bytes(data)
                one_more_year.update_archive_rows(root, {relative.as_posix(): data})
                return load_copy(root).build()
        for delta in (1, -1):
            self.assertEqual(run(delta)['status'], 'passed')
        with self.assertRaisesRegex(ValueError, r'permits area regions do not add up to the total in %d: parts minus total is -2, at most 1 is allowed' % (LAST + 1)):
            run(2)

    def test_part_years_are_not_served(self):
        # Review Focus 2, on files built here, not on the shape of the current edition: the regional workbooks print a
        # "<year> January-March" column pair, the by-type workbooks a sheet of that name, the price workbooks a year with three quarters.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            one_more_year.extend_root(root, price_year_to_q3=True)
            package = load_copy(root)
            package.build()
            rows = package.extract()
            for measure, source_id in package.REGIONAL.items():
                last = package.last_year(measure)
                self.assertEqual(last, prepare.last_year(measure) + 1)
                name = package.sheet_names(source_id)[0]
                headings = [package.clean(cell['value']) for cell in next(cells for cells in package.sheet(source_id, name).values()
                                                                          if package.text(cells.get('A')) == 'Region').values() if cell['kind'] != 'n']
                self.assertIn(f'{last + 1} January-March', headings)
                self.assertIn(f'{last + 1} January-March', package.sheet_names(package.BY_TYPE[measure]))
                self.assertEqual(package.type_sheet_years(package.BY_TYPE[measure]), list(range(2006, last + 1)))
                self.assertFalse([row for row in rows if row['indicator_id'].split('.')[1].startswith(measure) and row['year'] > last])
            self.assertEqual(package.price_last_years(), prepare.price_last_years())  # the year cut back to three quarters is not served
            for measure, table_name, source_id, groups, columns in package.price_tables():
                cells = package.sheet(source_id, table_name)
                year_row = next(n for n, row in cells.items() if any(c['kind'] == 'n' and c['value'] == max(columns) + 1 for c in row.values()))
                start = package.column_number(next(c for c, cell in cells[year_row].items() if cell['kind'] == 'n' and cell['value'] == max(columns) + 1))
                quarters = [package.text(cells[year_row + 1].get(package.column_letters(n))) for n in range(start, start + 4)]
                self.assertEqual(quarters, ['I', 'II', 'III', ''], measure)  # three quarters printed, not four
                self.assertFalse([row for row in rows if row['indicator_id'].split('.')[1] == measure and row['year'] > max(columns)])

    def test_a_part_year_that_is_not_the_year_after_the_last_full_year_stops_the_run(self):
        # "2027 January-September" after a last full year of 2025 would mean Geostat skipped a whole year: stop, do not skip it.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            relative = one_more_year.PACKAGE / one_more_year.REGIONAL_FILES[0]
            book = one_more_year.read_book((root / relative).read_bytes(), 'regional')
            (rows,) = book.values()
            head = next(n for n, cells in rows.items() if one_more_year._text(cells.get('A')) == 'Region')
            column = next(c for c, cell in rows[head].items() if cell['k'] == 's' and prepare.PART_YEAR.fullmatch(one_more_year._text(cell)))
            rows[head][column] = {**rows[head][column], 'v': f'{LAST + 2} January-September'}
            data = one_more_year.write_book(book)
            (root / relative).write_bytes(data)
            one_more_year.update_archive_rows(root, {relative.as_posix(): data})
            with self.assertRaisesRegex(ValueError, r'Unexpected years in .*part years \[%d\]' % (LAST + 2)):
                load_copy(root).build()

    def test_a_stale_member_copy_is_removed_only_after_the_data_validates(self):
        # official/ is never edited by a run that fails: the copy left from an earlier edition goes only once validation passed.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            folder = root / prepare.PACKAGE / 'official/Permissions_ENG'
            current = next(folder.glob('0503EN020102c*'))
            stale = folder / '0503EN020102c_Permissions by type_ 2006-2024 ENG.xls'
            shutil.copyfile(current, stale)
            package = load_copy(root)

            def failing(rows):
                raise ValueError('validation failed')
            package.validate = failing
            with self.assertRaisesRegex(ValueError, 'validation failed'):
                package.build()
            self.assertTrue(stale.exists())
            load_copy(root).build()
            self.assertFalse(stale.exists())
            self.assertTrue(current.exists())

    def test_fixture_workbooks_and_zips_are_the_same_bytes_whenever_they_are_written(self):
        relative = one_more_year.REGIONAL_FILES[0]
        book = one_more_year.read_book((prepare.ROOT / relative).read_bytes(), 'regional')
        zip_relative, (code, _) = next(iter(one_more_year.TYPE_FILES.items()))
        zipped = (prepare.ROOT / zip_relative).read_bytes()

        def written(now):
            with mock.patch('time.time', return_value=now):
                return one_more_year.write_book(book), one_more_year._replace_member(zipped, code, b'member')
        self.assertEqual(written(1_000_000_000), written(1_700_000_000))

    def test_workbooks_that_end_in_different_years_stop_the_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            one_more_year.extend_root(root)
            # Geostat updated the regional workbook only: its by-type workbook still ends a year earlier.
            rewrite_member(root, 'geostat_housing_permits_types', lambda book: book.pop(str(LAST + 1)))
            with self.assertRaisesRegex(ValueError, 'print different years'):
                load_copy(root).build()


if __name__ == '__main__':
    unittest.main()
