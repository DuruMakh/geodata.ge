"""Regression tests for the annual poverty and Gini research package (stdlib unittest only)."""

from collections import Counter
from decimal import Decimal
from pathlib import Path
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / '_tools'))
import prepare  # noqa: E402
from extra_year import add_year_column  # noqa: E402

WORKBOOKS = [local_file for _, _, local_file, content_type in prepare.SOURCES if content_type == prepare.XLSX]


def find(rows, indicator_id, group_id, year):
    return next(row for row in rows if row['indicator_id'] == indicator_id and row['group_id'] == group_id
                and row['year'] == year)


def altered(rows, indicator_id, group_id, year, value):
    copy = [dict(row) for row in rows]
    row = find(copy, indicator_id, group_id, year)
    row['value'] = value
    row['published_value'] = prepare.published(Decimal(value), row['source_number_format'])
    return copy


def series(rows):
    """{(indicator ID, group ID): {year: value}}."""
    out = {}
    for row in rows:
        out.setdefault((row['indicator_id'], row['group_id']), {})[row['year']] = row['value']
    return out


class PovertyPackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = prepare.extract()

    def years(self, indicator_id):
        return sorted({row['year'] for row in self.rows if row['indicator_id'] == indicator_id})

    def test_primary_count_follows_the_years(self):
        families = Counter(row['indicator_id'].split('_')[0].split('.')[0] + ':' + row['indicator_id'].split('.')[1].split('_')[0]
                           for row in self.rows)
        # Each family counted from its own shape: groups x lines x the years its workbook prints
        self.assertEqual(families['poverty:absolute'], 8 * len(self.years('poverty.absolute')))
        self.assertEqual(families['poverty:relative'], 2 * 3 * len(self.years('poverty.relative_60')))
        self.assertEqual(families['poverty:international'], 3 * len(self.years('poverty.international_300')))
        self.assertEqual(sum(count for key, count in families.items() if key.startswith('gini:')), 6 * len(self.years('gini.total_income')))
        self.assertGreaterEqual(len(self.rows), 491)  # the 2025 edition's count; a new year only adds rows
        for indicator_id, first in (('poverty.absolute', 2004), ('poverty.relative_40', 2004), ('poverty.international_830', 2004),
                                    ('gini.cash_expenditure', 2006)):
            self.assertEqual(self.years(indicator_id), list(range(first, self.years(indicator_id)[-1] + 1)), indicator_id)
        self.assertGreaterEqual(self.years('poverty.absolute')[-1], 2025)  # the 2025 edition's last year
        prepare.validate(self.rows)

    def test_altered_cell_fails(self):
        copy = [dict(row) for row in self.rows]
        find(copy, 'poverty.absolute', 'georgia', 2012)['value'] = '30.5'
        with self.assertRaisesRegex(ValueError, 'published'):
            prepare.validate(copy)

    def test_georgia_between_groups_fails_when_violated(self):
        with self.assertRaisesRegex(ValueError, 'between'):
            prepare.validate(altered(self.rows, 'poverty.absolute', 'georgia', 2010, '50'))
        with self.assertRaisesRegex(ValueError, 'between'):
            prepare.validate(altered(self.rows, 'poverty.relative_40', 'georgia', 2010, '1'))

    def test_relative_40_above_60_fails(self):
        with self.assertRaisesRegex(ValueError, '40'):
            prepare.validate(altered(self.rows, 'poverty.relative_40', 'settlement.urban', 2020, '25'))

    def test_international_order_fails(self):
        with self.assertRaisesRegex(ValueError, 'international'):
            prepare.validate(altered(self.rows, 'poverty.international_420', 'georgia', 2015, '5'))

    def test_ranges_fail(self):
        with self.assertRaisesRegex(ValueError, 'range'):
            prepare.validate(altered(self.rows, 'gini.total_income', 'georgia', 2020, '1.2'))

    def test_page_values_match(self):
        published = [find(self.rows, 'poverty.absolute', 'georgia', year)['published_value'] for year in range(2016, 2026)]
        self.assertEqual(published, ['22.0', '21.9', '20.1', '19.5', '21.3', '17.5', '15.6', '11.8', '9.4', '7.1'])
        self.assertEqual(find(self.rows, 'gini.total_income', 'georgia', 2025)['published_value'], '0.34')
        with self.assertRaisesRegex(ValueError, 'page'):
            prepare.validate(altered(self.rows, 'poverty.absolute', 'georgia', 2024, '9.3'))

    def test_2015_footnote_kept(self):
        for row in self.rows:
            if row['indicator_id'] == 'poverty.absolute' and row['year'] == 2015:
                self.assertIn('2015*', row['source_label'])
        self.assertIn('Base year of calculating poverty line.', (prepare.ROOT / 'README.md').read_text(encoding='utf-8'))

    def test_lari_lines_not_primary(self):
        international = [row for row in self.rows if row['source_id'] == 'geostat_poverty_international']
        self.assertEqual(len(international), 3 * len(self.years('poverty.international_300')))
        self.assertTrue(all(row['unit'] == 'percent' and 'Poverty headcount' in row['source_label'] for row in international))
        self.assertGreaterEqual(max(row['year'] for row in international), 2024)  # the 2025 edition ends the lines in 2024

    def test_committed_outputs_reproduce(self):
        prepare.build(check=True)

    def test_sources_come_from_the_archive_rows(self):
        archive = prepare._archive()
        for record in prepare.manifest():
            self.assertEqual((record['retrieved_file_url'], record['retrieved_at']), archive[record['local_file']], record['local_file'])
        self.assertEqual(prepare.page_values()[2025], '7.1')

    def test_a_renamed_row_label_stops(self):
        original = prepare.read_sheet
        try:
            def renamed(path, *args):
                sheet = original(path, *args)
                for cells in sheet.values():
                    if cells.get('A', {}).get('value') == 'Poverty headcount ratio at $4.2 a day (2021 PPP)':
                        cells['A'] = dict(cells['A'], value='Poverty headcount ratio at $4.20 a day (2021 PPP)')
                return sheet
            prepare.read_sheet = renamed
            with self.assertRaisesRegex(ValueError, r'exactly once .*\$4\.2 a day'):
                prepare.extract()
        finally:
            prepare.read_sheet = original


class NextEditionTests(unittest.TestCase):
    """The recipe on Geostat's next files, with no code edit: the workbooks are rewritten in a temporary folder and the
    package reads them in place of the archived ones."""

    @classmethod
    def setUpClass(cls):
        cls.rows = prepare.extract()

    def setUp(self):
        self.original = prepare.read_sheet
        self.folder = tempfile.TemporaryDirectory()

    def tearDown(self):
        prepare.read_sheet = self.original
        self.folder.cleanup()

    def serve(self, books, change=lambda name, sheet: sheet):
        """Let the package read `books` ({local file: xlsx bytes}) for those workbooks, each parsed sheet passed through `change`."""
        paths = {}
        for name, data in books.items():
            paths[prepare.ROOT / name] = Path(self.folder.name) / Path(name).name
            paths[prepare.ROOT / name].write_bytes(data)
        names = {target: name for name, target in ((name, paths[prepare.ROOT / name]) for name in books)}
        prepare.read_sheet = lambda path, *args: (change(names[paths[path]], self.original(paths[path], *args)) if path in paths
                                                  else self.original(path, *args))

    def test_one_more_year_is_served_without_code_changes(self):
        self.serve({name: add_year_column((prepare.ROOT / name).read_bytes()) for name in WORKBOOKS})
        rows = prepare.extract()
        prepare.assert_no_row_removed(rows)
        prepare.validate(rows)
        before, after = series(self.rows), series(rows)
        self.assertEqual(set(after), set(before))
        for key, values in before.items():
            last = max(values)
            # Every earlier row is unchanged, and the new year is the copied last year, re-read from its new cell
            self.assertEqual(after[key], {**values, last + 1: values[last]}, key)
        self.assertEqual(len(rows), len(self.rows) + len(before))  # one more row per series
        self.assertEqual(max(year for (indicator, _), values in after.items() for year in values if indicator.startswith('poverty.international')),
                         max(year for (indicator, _), values in before.items() for year in values if indicator.startswith('poverty.international')) + 1)

    def test_a_new_year_without_figures_is_not_served(self):
        """A new year heading whose cells are empty (relative poverty) or Geostat's placeholders (Gini) is not counted."""
        def empty(name, sheet):
            if 'relative' in name:
                column = max(sheet[2], key=lambda c: (len(c), c))
                for number, cells in sheet.items():
                    if number > 2:
                        cells.pop(column, None)
            if 'gini' in name:
                last = max(number for number, cells in sheet.items() if str(cells.get('A', {}).get('value', '')).isdigit())
                for column, cell in sheet[last].items():
                    if column != 'A':
                        sheet[last][column] = dict(cell, value='…', kind='s')
            return sheet
        names = [name for name in WORKBOOKS if 'relative' in name or 'gini' in name]
        self.serve({name: add_year_column((prepare.ROOT / name).read_bytes()) for name in names}, empty)
        rows = prepare.extract()
        prepare.validate(rows)
        self.assertEqual(series(rows), series(self.rows))

    def test_a_shorter_file_stops(self):
        """A workbook that loses its last year (a row for Gini, a column for relative poverty) stops the whole recipe."""
        def shorter(name, sheet):
            if 'gini' in name:
                del sheet[max(number for number, cells in sheet.items() if str(cells.get('A', {}).get('value', '')).isdigit())]
            if 'relative' in name:
                column = max(sheet[2], key=lambda c: (len(c), c))
                for cells in sheet.values():
                    cells.pop(column, None)
            return sheet
        for name in (name for name in WORKBOOKS if 'relative' in name or 'gini' in name):
            with self.subTest(name):
                self.serve({name: (prepare.ROOT / name).read_bytes()}, shorter)
                with self.assertRaisesRegex(ValueError, 'earlier than before'):
                    prepare.build(check=True)


if __name__ == '__main__':
    unittest.main()
