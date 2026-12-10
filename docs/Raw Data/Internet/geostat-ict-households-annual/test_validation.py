"""Regression tests for the annual Geostat ICT household survey research package (stdlib unittest only)."""

import csv
from collections import Counter
from decimal import Decimal
from pathlib import Path
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import prepare  # noqa: E402

GROUPS = ['total', 'urban', 'rural', 'female', 'male', 'age_6_14', 'age_15_29', 'age_30_59', 'age_60_plus']


def find(rows, indicator_id, year):
    return next(row for row in rows if row['indicator_id'] == indicator_id and row['year'] == year)


def series(rows, indicator_id):
    return {row['year']: Decimal(row['value']) for row in rows if row['indicator_id'] == indicator_id}


def patched(rows, indicator_id, year, delta):
    """A copy with one value moved by delta and its published value kept consistent, so only the check under test fails."""
    copy = [dict(row) for row in rows]
    row = find(copy, indicator_id, year)
    row['value'] = str(Decimal(row['value']) + delta)
    row['published_value'] = prepare.published(row['value'], 1)
    return copy


def with_extra_year(rows, block, last, placeholders=False, drop_last=False):
    """A copy of a parsed sheet as Geostat would print it a survey later: the last survey's rows (`block`) repeated below
    themselves with the next year in their label, the same figures in the same formats (with `placeholders`, "…" in every
    figure instead). With `drop_last`, those rows are removed, as if the file were truncated. Later rows (the notes) move."""
    size, end = len(block), max(block)
    moved = lambda cells, number: {column: dict(cell, cell=f'{column}{number}') for column, cell in cells.items()}
    out = {}
    for number, cells in rows.items():
        if drop_last and number in block:
            continue
        target = number + ((-size if drop_last else size) if number > end else 0)
        out[target] = moved(cells, target)
    if not drop_last:
        for number in block:
            cells = moved(rows[number], number + size)
            for column, cell in cells.items():
                if column == 'A' and cell['kind'] != 'n':
                    cell['value'] = cell['value'].replace(str(last), str(last + 1))
                elif placeholders and cell['kind'] == 'n':
                    cell.update(value='…', kind='s')
            out[number + size] = cells
    return dict(sorted(out.items()))


class EditedTables:
    """Serves edited copies of some tables (English and Georgian editions alike) in place of the archived ones."""

    def __init__(self, source_ids, **edit):
        self.original = prepare.sheet
        self.edited = {}
        for source_id in source_ids:
            last = prepare.survey_years(source_id)[-1]
            block = [number for year, _, number in prepare.table(source_id)[2] if year == last]
            for edition in (source_id, f'{source_id}_ka'):
                self.edited[edition] = with_extra_year(self.original(edition), block, last, **edit)

    def __enter__(self):
        prepare.sheet = lambda source_id: self.edited.get(source_id) or self.original(source_id)
        prepare.table.cache_clear()

    def __exit__(self, *_):
        prepare.sheet = self.original
        prepare.table.cache_clear()


class InternetPackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = prepare.extract()
        with open(prepare.ROOT / 'coverage.csv', encoding='utf-8-sig', newline='') as handle:
            cls.coverage = list(csv.DictReader(handle))

    def test_counts(self):
        counts = Counter(row['indicator_id'] for row in self.rows)
        expected = {row['indicator_id']: int(row['observations']) for row in self.coverage}
        self.assertEqual(dict(counts), expected)
        print(f'\n{len(self.rows)} observations')
        self.assertGreaterEqual(len(self.rows), 1055)  # the 2026 survey; a new survey only adds rows
        self.assertTrue(all((row['unit'], row['basis'], row['value_status']) == ('percent', 'actual', 'survey_estimate') for row in self.rows))
        prepare.validate(self.rows)

    def test_altered_cell_fails(self):
        copy = patched(self.rows, 'internet.bought_online.total', 2026, Decimal('0.5'))
        with self.assertRaises(ValueError):
            prepare.validate(copy)

    def test_region_coverage(self):
        years = lambda indicator_id: sorted(series(self.rows, indicator_id))
        homes = prepare.survey_years('geostat_ict_homes_internet')[-1] + 1
        self.assertEqual(years('internet.homes_internet.region_guria'), list(range(2020, homes)))
        self.assertEqual(years('internet.homes_internet.region_imereti'), list(range(2016, homes)))
        self.assertEqual(years('internet.homes_internet.region_tbilisi'), list(range(2016, homes)))
        self.assertEqual(years('internet.homes_computer.region_racha_lechkhumi_kvemo_svaneti')[0], 2020)
        self.assertFalse(any('other' in row['indicator_id'] for row in self.rows))
        for group in GROUPS:
            self.assertEqual(years(f'internet.own_smartphone.{group}'),
                             list(range(2019, prepare.survey_years('geostat_ict_own_smartphone')[-1] + 1)))
        ids = {row['indicator_id'] for row in self.rows}
        self.assertNotIn('internet.daily.age_6_14', ids)
        self.assertNotIn('internet.bought_online.age_6_14', ids)

    def test_shares_close(self):
        prepare.shares_close()
        copy = patched(self.rows, 'internet.used_3m.total', 2020, Decimal(1))
        with self.assertRaises(ValueError):
            prepare.validate(copy)

    def test_brackets(self):
        prepare.check_brackets({(row['indicator_id'], row['year']): Decimal(row['value']) for row in self.rows})
        copy = patched(self.rows, 'internet.own_mobile.total', 2022, Decimal(10))
        with self.assertRaises(ValueError):
            prepare.validate(copy)

    def test_georgian_twins(self):
        self.assertEqual(prepare.georgian_twins_agree(self.rows), len(self.rows))

    def test_anchor_values(self):
        anchors = {('internet.homes_internet.total', 2016): '70.1', ('internet.homes_internet.total', 2026): '93.5',
                   ('internet.homes_internet.region_tbilisi', 2026): '98.2', ('internet.homes_internet.rural', 2026): '89.0',
                   ('internet.used_3m.total', 2026): '89.6', ('internet.bought_online.total', 2026): '38.6',
                   ('internet.bought_online.age_15_29', 2026): '63.0', ('internet.activity_banking.total', 2026): '61.0',
                   ('internet.own_mobile.total', 2026): '93.3', ('internet.homes_internet.region_guria', 2026): '91.1'}
        for (indicator_id, year), expected in anchors.items():
            self.assertEqual(find(self.rows, indicator_id, year)['published_value'], expected, (indicator_id, year))

    def extended(self, source_ids, **edit):
        """The rows extracted and validated, and the rows added, when the given tables print one more survey."""
        with EditedTables(source_ids, **edit):
            rows = prepare.extract()
            prepare.validate(rows)
            prepare.assert_no_row_removed(rows)
        before = {(row['indicator_id'], row['year']): row['value'] for row in self.rows}
        after = {(row['indicator_id'], row['year']): row['value'] for row in rows}
        self.assertEqual({key: after[key] for key in before}, before)  # no earlier row moves
        return before, after, set(after) - set(before)

    def test_one_more_year_is_served_without_code_changes(self):
        """Geostat's next survey: every table one survey longer. The recipe serves the new year for every series, re-read from
        its new cell, with no code edit, and every check still passes."""
        before, after, added = self.extended(prepare.SERVED)
        self.assertEqual(len(added), len({indicator_id for indicator_id, _ in before}))
        for indicator_id, year in added:
            self.assertEqual(year, max(y for i, y in before if i == indicator_id) + 1)
            self.assertEqual(after[(indicator_id, year)], before[(indicator_id, year - 1)])

    def test_a_survey_in_some_tables_only_is_served_for_those(self):
        """Geostat updates its tables on different days: a table already a survey ahead is served to its own last year."""
        _, _, added = self.extended(['geostat_ict_ecommerce'])
        self.assertEqual({indicator_id for indicator_id, _ in added}, {f'internet.bought_online.{group}' for group in prepare.ADULT_GROUPS})

    def test_a_survey_printed_with_placeholders_only_is_not_served(self):
        _, _, added = self.extended(prepare.SERVED, placeholders=True)
        self.assertEqual(added, set())

    def test_a_shorter_file_stops(self):
        with EditedTables(['geostat_ict_last_computer_use'], drop_last=True):
            rows = prepare.extract()
            with self.assertRaisesRegex(ValueError, 'earlier than'):
                prepare.assert_no_row_removed(rows)


if __name__ == '__main__':
    unittest.main()
