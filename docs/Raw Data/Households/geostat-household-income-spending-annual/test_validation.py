"""Regression tests for the annual household income and spending research package (stdlib unittest only)."""

from copy import deepcopy
from decimal import Decimal
import json
from pathlib import Path
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import prepare  # noqa: E402


def _column_number(letters):
    number = 0
    for letter in letters:
        number = number * 26 + ord(letter) - 64
    return number


def _column_letters(number):
    letters = ''
    while number:
        number, rest = divmod(number - 1, 26)
        letters = chr(65 + rest) + letters
    return letters


def with_extra_year(sheet, kind, drop_last=False, placeholder=None):
    """A copy of a parsed sheet as Geostat would print it a year later, every value of the new year a copy of the last
    year's (so every sum and range check still holds); with `drop_last`, the last year removed instead, as if the file were
    truncated; with `placeholder`, the new year headed but every value printed as that text. National and settlement
    workbooks run years across (a column right of the last year; later columns shift right), regional workbooks run them
    down (a block of rows below the last year's block; the footnotes move down)."""
    def moved(cell, column, row, **change):
        return dict(cell, cell=f'{column}{row}', **change)

    out = {}
    if kind != 'region':
        heading = next(cells for cells in sheet.values() if 'A' not in cells and all(c['kind'] == 'n' for c in cells.values()))
        last = _column_number(max(heading, key=lambda column: heading[column]['value']))
        for number, cells in sheet.items():
            row = {}
            for column, cell in cells.items():
                index = _column_number(column)
                if drop_last and index == last:
                    continue
                shift = (1 if index > last else 0) - (1 if drop_last and index > last else 0)
                row[_column_letters(index + shift)] = moved(cell, _column_letters(index + shift), number)
                if index == last and not drop_last:
                    new = _column_letters(index + 1)
                    if cells is heading:
                        row[new] = moved(cell, new, number, value=cell['value'] + 1)
                    elif placeholder is not None:
                        row[new] = moved(cell, new, number, kind='s', value=placeholder, format='General')
                    else:
                        row[new] = moved(cell, new, number)
            out[number] = dict(sorted(row.items(), key=lambda item: _column_number(item[0])))
        return out
    first = max((number for number, cells in sheet.items() if list(cells) == ['A'] and cells['A']['kind'] == 'n'),
                key=lambda number: sheet[number]['A']['value'])
    end = first + 1
    while end + 1 in sheet and len(sheet[end + 1]) > 1:
        end += 1
    size = end - first + 2  # the block and the blank row that follows it
    for number, cells in sheet.items():
        if drop_last and first <= number <= end:
            continue
        target = number - size if drop_last and number > end else number + (size if number > end and not drop_last else 0)
        out[target] = {column: moved(cell, column, target) for column, cell in cells.items()}
    if not drop_last:
        for number in range(first, end + 1):
            target = number + size
            out[target] = {column: moved(cell, column, target, **({'value': cell['value'] + 1} if number == first else {}))
                           for column, cell in sheet[number].items()}
    return dict(sorted(out.items()))


def extended(kinds=('national', 'settlement', 'region'), **change):
    """prepare.read_sheet, with every served workbook of the given kinds changed by `with_extra_year`."""
    original = prepare.read_sheet
    kind_of = {prepare.ROOT / record['file']: record['area'] for record in prepare.SERVED}

    def read(path, *args):
        sheet = original(path, *args)
        return with_extra_year(sheet, kind_of[path], **change) if kind_of.get(path) in kinds else sheet
    return read


def find(rows, indicator_id, area_id, measure, year):
    return next(row for row in rows if row['indicator_id'] == indicator_id and row['area_id'] == area_id
                and row['measure'] == measure and row['year'] == year)


def altered(rows, indicator_id, area_id, measure, year, value):
    """A copy with one value replaced and its published value kept consistent."""
    copy = [dict(row) for row in rows]
    row = find(copy, indicator_id, area_id, measure, year)
    row['value'] = value
    row['published_value'] = prepare.published(Decimal(value), row['source_number_format'])
    return copy


class HouseholdPackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows, cls.checks = prepare.extract()

    def test_primary_count(self):
        income = [row for row in self.rows if row['indicator_id'].startswith('income.')]
        spending = [row for row in self.rows if row['indicator_id'].startswith('spending.')]
        last = max(row['year'] for row in self.rows)
        self.assertEqual(set(self.checks['last_years'].values()), {last})
        # Each line and measure: Georgia from 2002, towns and villages from 2006, seven regions from 2011 and four from 2019
        area_years = (last - 2001) + 2 * (last - 2005) + 7 * (last - 2010) + 4 * (last - 2018)
        self.assertEqual(len(income), 12 * 2 * area_years)
        self.assertEqual(len(spending), 15 * 2 * area_years)
        self.assertGreaterEqual(len(self.rows), 10638)  # the 2025 edition's count; a new year only adds rows
        self.assertEqual({row['source_id'] for row in self.rows},
                         {f'geostat_household_{domain}_{who}_{area}' for domain in ('income', 'spending')
                          for who in ('household', 'capita') for area in ('national', 'settlement', 'region')})
        prepare.validate(self.rows, self.checks)

    def test_published_value_rounds_the_displayed_digits(self):
        # Excel shows 15 significant digits, so a stored 17-digit token just below a half rounds up.
        self.assertEqual(prepare.published(Decimal('2025.7499999999999'), '#,##0.0'), '2025.8')
        self.assertEqual(prepare.published(Decimal('8.4499999999999993'), '#,##0.0'), '8.5')
        self.assertEqual(prepare.published(Decimal('8.4400000000000004'), '0.0'), '8.4')
        self.assertEqual(prepare.published(Decimal('0'), '#,##0.0'), '0.0')

    def test_altered_cell_fails(self):
        copy = [dict(row) for row in self.rows]
        find(copy, 'income.total', 'georgia', 'per_household', 2012)['value'] = '700.5'
        with self.assertRaisesRegex(ValueError, 'published'):
            prepare.validate(copy, self.checks)

    def test_missing_extra_and_duplicate_rows_fail(self):
        with self.assertRaisesRegex(ValueError, 'Coverage'):
            prepare.validate(self.rows[1:], self.checks)
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            prepare.validate(self.rows + [dict(self.rows[0])], self.checks)
        extra = dict(find(self.rows, 'income.total', 'georgia', 'per_household', 2012), year=2001)
        with self.assertRaisesRegex(ValueError, 'Coverage'):
            prepare.validate(self.rows + [extra], self.checks)

    def test_negative_value_fails(self):
        with self.assertRaisesRegex(ValueError, 'negative'):
            prepare.validate(altered(self.rows, 'income.gifts', 'georgia', 'per_capita', 2015, '-1'), self.checks)

    def test_parts_sum_to_totals_fails_when_violated(self):
        for line, area, measure in [('income.wages', 'georgia', 'per_household'), ('spending.food', 'settlement.rural', 'per_capita'),
                                    ('spending.agriculture', 'region.tbilisi', 'per_household')]:
            row = find(self.rows, line, area, measure, 2020)
            with self.assertRaisesRegex(ValueError, 'sum'):
                prepare.validate(altered(self.rows, line, area, measure, 2020, str(Decimal(row['value']) + Decimal('0.000005'))), self.checks)
        # A check-only line can break its sum as well.
        checks = deepcopy(self.checks)
        key = ('per_household', 'georgia', 'income.cash', 2020)
        checks['values'][key] += Decimal('0.00001')
        with self.assertRaisesRegex(ValueError, 'sum'):
            prepare.validate(self.rows, checks)

    def test_georgia_between_urban_and_rural_fails_when_violated(self):
        with self.assertRaisesRegex(ValueError, 'between urban and rural'):
            prepare.validate(altered(self.rows, 'income.total', 'georgia', 'per_household', 2020, '1'), self.checks)
        with self.assertRaisesRegex(ValueError, 'between urban and rural'):
            prepare.validate(altered(self.rows, 'spending.education', 'georgia', 'per_capita', 2010, '900'), self.checks)

    def test_georgia_outside_regions_fails_when_violated(self):
        copy = self.rows
        for row in [r for r in self.rows if r['area_id'].startswith('region.') and r['indicator_id'] == 'income.total'
                    and r['measure'] == 'per_household' and r['year'] == 2011]:
            copy = altered(copy, 'income.total', row['area_id'], 'per_household', 2011, '1')
        with self.assertRaisesRegex(ValueError, 'regions'):
            prepare.validate(copy, self.checks)

    def test_regional_georgia_column_equals_national_fails_when_violated(self):
        checks = deepcopy(self.checks)
        key = ('per_household', 'regional_georgia', 'income.total', 2020)
        checks['values'][key] += Decimal('0.000000002')
        with self.assertRaisesRegex(ValueError, 'national'):
            prepare.validate(self.rows, checks)

    def test_placeholder_cells_not_served(self):
        unavailable = {'region.samtskhe_javakheti', 'region.guria', 'region.mtskheta_mtianeti', 'region.racha_lechkhumi_kvemo_svaneti'}
        self.assertEqual(unavailable, prepare.UNAVAILABLE_BEFORE_2019)
        self.assertFalse([row for row in self.rows if row['area_id'] in unavailable and row['year'] < 2019])
        self.assertEqual(min(row['year'] for row in self.rows if row['area_id'] in unavailable), 2019)
        self.assertFalse([row for row in self.rows if 'other' in row['area_id'] or row['area_id'] == 'regional_georgia'])
        self.assertTrue(all(row['value'] and row['published_value'] for row in self.rows))
        served = dict(find(self.rows, 'income.total', 'region.guria', 'per_household', 2019), year=2018)
        with self.assertRaisesRegex(ValueError, 'Coverage'):
            prepare.validate(self.rows + [served], self.checks)

    def test_page_values_match(self):
        self.assertEqual(find(self.rows, 'income.total', 'georgia', 'per_household', 2025)['published_value'], '2025.8')
        self.assertEqual(find(self.rows, 'spending.consumption', 'georgia', 'per_household', 2025)['published_value'], '1438.7')
        # The page capture's headline table shows the all-inflows and total-expenditure lines.
        page = {(measure, line): prepare.published(self.checks['values'][(measure, 'georgia', line, 2025)], '0.0')
                for (measure, line) in prepare.PAGE_VALUES_2025}
        self.assertEqual(page, prepare.PAGE_VALUES_2025)
        with self.assertRaisesRegex(ValueError, 'page'):
            prepare.validate(altered(self.rows, 'income.total', 'georgia', 'per_household', 2025, '2025.9'), self.checks)

    def test_footnotes_kept(self):
        report = json.loads((prepare.ROOT / 'validation-report.json').read_text(encoding='utf-8'))
        text = json.dumps(report, ensure_ascii=False)
        self.assertIn('* The data of 2011-2018 includes Imereti, Racha-Lechkhumi and Kvemo Svaneti regions.', text)
        self.assertIn('… The data is not available due to small sample size of the survey. '
                      'Survey sample size has been increased since 2019.', text)
        self.assertIn('** Includes Guria, Samtskhe-Javakheti and Mtskheta-Mtianeti regions.', text)
        self.assertEqual(sorted(report['footnotes']),
                         sorted(f'geostat_household_{d}_{w}_region' for d in ('income', 'spending') for w in ('household', 'capita')))
        checks = deepcopy(self.checks)
        checks['footnotes']['geostat_household_income_household_region'].pop()
        with self.assertRaisesRegex(ValueError, 'footnote'):
            prepare.validate(self.rows, checks)

    def test_committed_outputs_reproduce(self):
        report = prepare.build(check=True)
        self.assertEqual(report['status'], 'passed')
        self.assertEqual(report['primary_observation_count'], len(self.rows))
        self.assertEqual(report['imputed_values'], 0)
        self.assertEqual(report['reconciliation_failed_count'], 0)

    def served(self, read_sheet):
        """The package's rows read through `read_sheet`, after every check of a build."""
        original = prepare.read_sheet
        try:
            prepare.read_sheet = read_sheet
            rows, checks = prepare.extract()
            prepare.validate(rows, checks)
            prepare.assert_no_row_removed(rows)
            return {(row['indicator_id'], row['area_id'], row['measure'], row['year']): row['value'] for row in rows}
        finally:
            prepare.read_sheet = original

    def test_one_more_year_is_served_without_code_changes(self):
        """Geostat's next edition: every workbook one year longer. Every series gains that year, re-read from its new cell,
        with no code edit; every check still passes and no earlier value moves."""
        before = {(row['indicator_id'], row['area_id'], row['measure'], row['year']): row['value'] for row in self.rows}
        after = self.served(extended())
        self.assertEqual({key: after[key] for key in before}, before)
        added = set(after) - set(before)
        last = {}
        for *series, year in before:
            last[tuple(series)] = max(year, last.get(tuple(series), year))
        self.assertEqual(len(added), len({key[:3] for key in before}))  # one per series
        for key in added:
            self.assertEqual(key[3], last[key[:3]] + 1)
            self.assertEqual(after[key], before[(*key[:3], key[3] - 1)])

    def test_a_year_in_one_workbook_before_the_others_is_served_there_alone(self):
        """Geostat updates workbooks on different days: the national ones already have the new year, the others not yet. Each
        series runs to its own workbook's last year, and the cross-workbook checks use the years both print."""
        before = {(row['indicator_id'], row['area_id'], row['measure'], row['year']) for row in self.rows}
        added = set(self.served(extended(kinds=('national',)))) - before
        self.assertEqual({area for _, area, _, _ in added}, {'georgia'})
        self.assertEqual(len(added), 27 * 2)

    def test_a_year_headed_but_not_yet_filled_is_not_served(self):
        for placeholder in ('…', 'x'):
            after = self.served(extended(kinds=('national',), placeholder=placeholder))
            self.assertEqual(set(after), {(row['indicator_id'], row['area_id'], row['measure'], row['year']) for row in self.rows})

    def test_a_shorter_file_stops(self):
        """A workbook that now ends a year earlier than the published package stops the recipe, naming the workbook."""
        original = prepare.read_sheet
        try:
            prepare.read_sheet = extended(kinds=('settlement',), drop_last=True)
            with self.assertRaisesRegex(ValueError, 'removed.*settlement now ends in .*, earlier than the committed'):
                prepare.build(check=True)
        finally:
            prepare.read_sheet = original


if __name__ == '__main__':
    unittest.main()
