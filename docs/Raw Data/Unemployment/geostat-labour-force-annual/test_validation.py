"""Regression checks for missing annual sections and source captures, and for a new Geostat edition.

Run from this folder: python3 -I test_validation.py
"""

from collections import defaultdict
import csv
from decimal import Decimal
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import prepare  # noqa: E402
import supplemental  # noqa: E402

CSV_FILES = ('source-observations.csv', 'education-source-observations.csv', 'long-term-unemployment-annual.csv')


def column_number(column):
    number = 0
    for letter in column:
        number = number * 26 + ord(letter) - 64
    return number


def column_letters(number):
    out = ''
    while number:
        number, rest = divmod(number - 1, 26)
        out = chr(65 + rest) + out
    return out


def is_year(cell):
    return isinstance(cell['value'], Decimal) and cell['value'] == cell['value'].to_integral_value() and 1990 <= cell['value'] <= 2100


def moved(cells, row, shift=lambda column: column):
    """A row's cells under their new addresses."""
    out = {}
    for column, cell in cells.items():
        letters = column_letters(shift(column_number(column)))
        out[letters] = dict(cell, cell=f'{letters}{row}')
    return dict(sorted(out.items(), key=lambda item: column_number(item[0])))


def with_extra_year(rows, drop_last=False, empty=False):
    """A copy of a parsed sheet as Geostat would print it a year later. Years across (a heading row of years right of column A):
    a column right of each heading's last year copying that year's cells (only the heading with `empty`, as if the figures were
    not in yet). Years down (a year in column A above each section, as in the age and region tables): the last section copied
    below it with the next year. `drop_last` removes the last year instead, as if the file were truncated."""
    headers = [number for number, cells in rows.items()
               if len([cell for column, cell in cells.items() if column != 'A' and is_year(cell)]) >= 3]
    out = {}
    if headers:
        for number, cells in rows.items():
            above = [header for header in headers if header <= number]
            if not above:
                out[number] = dict(cells)
                continue
            heading = rows[max(above)]
            last = max(column_number(column) for column, cell in heading.items() if column != 'A' and is_year(cell))
            if drop_last:
                out[number] = moved({c: cell for c, cell in cells.items() if column_number(c) != last}, number,
                                    lambda index: index - (index > last))
                continue
            out[number] = moved(cells, number, lambda index: index + (index > last))
            letters = column_letters(last)
            if letters in cells and (number == max(above) or not empty):
                value = cells[letters]['value'] + 1 if number == max(above) else cells[letters]['value']
                new = column_letters(last + 1)
                out[number][new] = dict(cells[letters], value=value, cell=f'{new}{number}')
                out[number] = dict(sorted(out[number].items(), key=lambda item: column_number(item[0])))
        return defaultdict(dict, out)  # as read_sheet returns it
    years = [number for number, cells in sorted(rows.items()) if 'A' in cells and is_year(cells['A'])]
    last = years[-1]
    end = max(number for number, cells in rows.items() if number >= last and
              any(isinstance(cell['value'], Decimal) for column, cell in cells.items() if column != 'A'))
    if drop_last:
        return defaultdict(dict, {number: dict(cells) for number, cells in rows.items() if not last <= number <= end})
    length = end - years[-2] if len(years) > 1 else end - last + 2  # the same spacing as between the last two sections
    for number, cells in rows.items():
        out[number + length if number > end else number] = moved(cells, number + length) if number > end else dict(cells)
    for number in range(last, end + 1):
        if number in rows:
            out[number + length] = moved(rows[number], number + length)
    out[last + length]['A'] = dict(out[last + length]['A'], value=rows[last]['A']['value'] + 1)
    return defaultdict(dict, sorted(out.items()))


def table(products, name):
    return {(row['source_id'], row['dimension'], row['group_id'], row.get('sex', ''), row['indicator_id'], int(row['year'])): row['value']
            for row in csv.DictReader(io.StringIO(products[name].decode('utf-8-sig')))}


class CoreValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest = json.loads((prepare.ROOT / 'source-manifest.json').read_text(encoding='utf-8'))
        cls.observations = [row for record in cls.manifest if record['source_id'] in prepare.LAYOUTS
                            for row in prepare.extract(record)]

    def test_missing_entire_published_section_is_rejected(self):
        for dimension, year in (('settlement', 2025), ('region', 2025), ('age', 2020)):
            with self.subTest(dimension=dimension, year=year):
                remaining = [row for row in self.observations
                             if (row['dimension'], row['year']) != (dimension, year)]
                _, _, failures, _ = prepare.validate(remaining, self.manifest)
                self.assertTrue(failures, 'An omitted published section must fail validation')

    def test_missing_entire_historical_year_is_rejected(self):
        remaining = [row for row in self.observations if row['year'] != 1999]
        _, _, failures, _ = prepare.validate(remaining, self.manifest)
        self.assertTrue(failures, 'An omitted historical year must fail validation')

    def test_missing_published_employment_component_is_rejected(self):
        remaining = [row for row in self.observations
                     if (row['dimension'], row['year'], row['indicator_id']) != ('national', 2025, 'hired')]
        _, _, failures, _ = prepare.validate(remaining, self.manifest)
        self.assertTrue(failures, 'Omitting a published component must fail validation')

    def test_combined_region_cannot_be_relabelled_as_one_member(self):
        relabelled = [{**row, 'group_id': 'region.imereti'}
                      if row['dimension'] == 'region' and row['year'] == 2018 and
                      row['group_id'] == 'region.imereti_racha_lechkhumi_kvemo_svaneti' else row
                      for row in self.observations]
        _, _, failures, _ = prepare.validate(relabelled, self.manifest)
        self.assertTrue(failures, 'A combined regional value must retain its published group')

    def test_omitted_required_capture_cannot_produce_a_passed_package(self):
        original_root = prepare.ROOT
        scratch = (original_root.parents[3] / '.tmp').resolve()
        self.assertTrue(scratch.is_relative_to(original_root.parents[3].resolve()))
        scratch.mkdir(exist_ok=True)
        for missing in ('geostat_lfs_annual_settlement', 'geostat_lfs_annual_age',
                        'geostat_lfs_annual_region', 'geostat_lfs_metadata_2026'):
            with self.subTest(source_id=missing):
                records = [{**record, 'local_file': str(original_root / record['local_file'])}
                           for record in self.manifest if record['source_id'] != missing]
                with tempfile.TemporaryDirectory(dir=scratch, prefix='unemployment-validation-') as directory:
                    temporary = Path(directory).resolve()
                    self.assertTrue(temporary.is_relative_to(scratch))
                    (temporary / 'source-manifest.json').write_text(json.dumps(records), encoding='utf-8')
                    with patch.object(prepare, 'ROOT', temporary):
                        with self.assertRaises(ValueError):
                            prepare.build()



class NewEditionTests(unittest.TestCase):
    """Geostat's next edition runs through the recipe with no code edit."""

    @classmethod
    def setUpClass(cls):
        cls.products, cls.report = prepare.build()

    def build_with(self, change):
        original = prepare.read_sheet

        def read(path, sheet_name='1'):
            return change(Path(path).name, original(path, sheet_name))
        with patch.object(prepare, 'read_sheet', read), patch.object(supplemental, 'read_sheet', read):
            return prepare.build()

    def test_one_more_year_is_served_without_code_changes(self):
        """Every table one year longer (years across and years down): every series gains the year, with the value copied from
        its last year, every check passes, and no earlier row moves."""
        products, report = self.build_with(lambda name, rows: with_extra_year(rows))
        self.assertEqual(report['status'], 'passed')
        self.assertEqual(report['current_year_max'], self.report['current_year_max'] + 1)
        for name in CSV_FILES:
            before, after = table(self.products, name), table(products, name)
            self.assertEqual({key: after.get(key) for key in before}, before, name)
            last = {}
            for key in before:
                last[key[:-1]] = max(last.get(key[:-1], 0), key[-1])
            newest = max(last.values())
            expected = {series + (year + 1,): before[series + (year,)] for series, year in last.items() if year == newest}
            self.assertEqual({key: value for key, value in after.items() if key not in before}, expected, name)
            self.assertEqual(len(after), len(before) + len(expected), name)
            self.assertTrue(expected, name)

    def test_an_empty_new_year_column_is_not_served(self):
        """A year heading Geostat adds before the figures (an empty column) is not a new year and is no error."""
        products, report = self.build_with(lambda name, rows: with_extra_year(rows, empty=True) if name.startswith(('01-', '16-')) else rows)
        self.assertEqual(report['status'], 'passed')
        for name in CSV_FILES:
            self.assertEqual(table(products, name), table(self.products, name), name)

    def test_a_shorter_file_stops(self):
        """A table that now ends a year earlier than the published package stops the recipe."""
        with self.assertRaisesRegex(ValueError, 'removed.*earlier than'):
            self.build_with(lambda name, rows: with_extra_year(rows, drop_last=True) if name.startswith('03-') else rows)
        with self.assertRaisesRegex(ValueError, 'removed.*earlier than'):
            self.build_with(lambda name, rows: with_extra_year(rows, drop_last=True) if name.startswith('05-') else rows)


if __name__ == '__main__':
    unittest.main()
