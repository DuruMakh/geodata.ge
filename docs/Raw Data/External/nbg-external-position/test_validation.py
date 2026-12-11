"""Regression tests for the NBG external debt and reserves research package (stdlib unittest only)."""

from collections import Counter
from datetime import date
from decimal import Decimal
from pathlib import Path
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import prepare  # noqa: E402

DEBT = ('ext_debt.total', 'ext_debt.government', 'ext_debt.central_bank', 'ext_debt.banks', 'ext_debt.companies', 'ext_debt.intercompany')
RESERVES = ('reserves.total', 'reserves.fx', 'reserves.sdr', 'reserves.gold')


def find(rows, indicator_id, year):
    return next(row for row in rows if row['indicator_id'] == indicator_id and row['year'] == year)


def altered(rows, indicator_id, year, value):
    copy = [dict(row) for row in rows]
    row = find(copy, indicator_id, year)
    row['value'] = value
    row['published_value'] = prepare.published(Decimal(value))
    return copy


def series(rows, indicator_id):
    return {row['year']: Decimal(row['value']) for row in rows if row['indicator_id'] == indicator_id}


class ExternalPositionPackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = prepare.extract()
        cls.years = prepare.family_years(cls.rows)
        cls.counts = {**{i: len(cls.years['ext_debt']) for i in DEBT}, **{i: len(cls.years['reserves']) for i in RESERVES}}

    def test_counts(self):
        counts = Counter(row['indicator_id'] for row in self.rows)
        self.assertEqual(dict(counts), self.counts)
        self.assertEqual(self.years['ext_debt'][0], 2006)
        self.assertEqual(self.years['reserves'][0], 1995)
        self.assertEqual({row['unit'] for row in self.rows}, {'usd_million'})
        self.assertEqual({row['basis'] for row in self.rows}, {'actual'})
        self.assertEqual({row['value_status'] for row in self.rows}, {'official'})
        prepare.validate(self.rows)

    def test_period_end(self):
        latest = prepare.latest_period(self.rows)
        for row in self.rows:
            family = prepare.family_of(row['indicator_id'])
            if row['year'] < self.years[family][-1] or latest[family].endswith('-12-31'):
                self.assertEqual(row['period_end'], f"{row['year']}-12-31", row['indicator_id'])
            else:
                self.assertEqual(row['period_end'], latest[family], row['indicator_id'])
                self.assertTrue(latest[family].startswith(f"{row['year']}-"), row['indicator_id'])
        patched = [dict(row) for row in self.rows]
        find(patched, 'reserves.fx', 2025)['period_end'] = '2025-11-30'
        with self.assertRaisesRegex(ValueError, 'period end'):
            prepare.validate(patched)

    def test_debt_parts_add_up(self):
        total = series(self.rows, 'ext_debt.total')
        parts = [series(self.rows, i) for i in DEBT[1:]]
        self.assertEqual(sorted(total), self.years['ext_debt'])
        for year, amount in total.items():
            self.assertLessEqual(abs(sum(part[year] for part in parts) - amount), Decimal('0.05'), year)
        banks = Decimal(find(self.rows, 'ext_debt.banks', 2020)['value'])
        with self.assertRaisesRegex(ValueError, 'add up'):
            prepare.validate(altered(self.rows, 'ext_debt.banks', 2020, str(banks + 1)))

    def test_reserves_residual(self):
        total, fx, sdr, gold = (series(self.rows, i) for i in RESERVES)
        self.assertEqual(sorted(total), self.years['reserves'])
        for year, amount in total.items():
            self.assertLessEqual(abs(amount - (fx[year] + gold[year] + sdr[year])), Decimal('30'), year)
        patched = altered(self.rows, 'reserves.fx', 2020, str(fx[2020] - 100))
        with self.assertRaisesRegex(ValueError, 'residual'):
            prepare.validate(patched)

    def test_gold_zero_before_2024(self):
        gold = series(self.rows, 'reserves.gold')
        for year in range(1995, 2024):
            self.assertEqual(gold[year], 0, year)
        for year in range(2024, self.years['reserves'][-1] + 1):
            self.assertGreater(gold[year], 0, year)

    def test_altered_cell_fails(self):
        copy = [dict(row) for row in self.rows]
        find(copy, 'ext_debt.total', 2020)['value'] = '21000.5'
        with self.assertRaisesRegex(ValueError, 'published'):
            prepare.validate(copy)
        with self.assertRaises(ValueError):
            prepare.validate(self.rows[1:])
        with self.assertRaises(ValueError):
            prepare.validate(self.rows + [dict(self.rows[0])])

    def test_anchor_values(self):
        anchors = {('ext_debt.total', 2025): '27046.9', ('ext_debt.government', 2025): '9202.9', ('reserves.total', 2025): '6159.3',
                   ('reserves.total', 1995): '196.2'}
        for (indicator, year), published in anchors.items():
            self.assertEqual(find(self.rows, indicator, year)['published_value'], published, (indicator, year))
        with self.assertRaisesRegex(ValueError, 'anchor'):
            prepare.validate(altered(self.rows, 'reserves.total', 2025, '6159.4'))

    def test_exact_values(self):
        # Reserves are stored in thousand USD and converted exactly; debt is already in million USD.
        reserves = find(self.rows, 'reserves.total', 1995)
        self.assertEqual(reserves['value'], '196.18877250844121')
        self.assertEqual(reserves['source_sheet'], 'GIR (eng) ')
        self.assertEqual(reserves['source_cell'], 'B7')
        debt = find(self.rows, 'ext_debt.government', 2025)
        self.assertEqual(debt['source_sheet'], 'ED-GEO-Tb1')
        self.assertEqual(debt['source_cell'], 'BZ4')
        self.assertEqual(debt['value'], '9202.8965120100002')

    def test_rounds_as_excel_displays(self):
        self.assertEqual(prepare.published('8.4499999999999993'), '8.5')
        self.assertEqual(prepare.published('8.4499999999999'), '8.4')

    def test_no_exchange_rates(self):
        for row in self.rows:
            self.assertNotIn('exchange', row['indicator_id'])
            self.assertNotIn('fx_rate', row['indicator_id'])
        for path in (prepare.ROOT / 'official').iterdir():
            self.assertNotIn('exchange', path.name.lower())
            self.assertNotIn('exrate', path.name.lower())

    def test_latest_point_follows_the_file(self):
        dated = {'a': date(2024, 12, 31), 'b': date(2025, 12, 31), 'c': date(2026, 3, 31), 'd': date(2026, 9, 30)}
        self.assertEqual(prepare.pick_dates(dated, 2024, 'test'), {2024: 'a', 2025: 'b', 2026: 'd'})
        dated['e'] = date(2026, 11, 30)
        self.assertEqual(prepare.pick_dates(dated, 2024, 'test')[2026], 'e')

    def test_a_closing_december_has_no_extra_point(self):
        dated = {'a': date(2024, 12, 31), 'b': date(2025, 6, 30), 'c': date(2025, 12, 31)}
        self.assertEqual(prepare.pick_dates(dated, 2024, 'test'), {2024: 'a', 2025: 'c'})

    def test_a_missing_december_or_a_gap_of_years_fails(self):
        with self.assertRaisesRegex(ValueError, 'no 31 December entry for'):
            prepare.pick_dates({'a': date(2023, 12, 31), 'c': date(2025, 12, 31)}, 2023, 'test')
        with self.assertRaisesRegex(ValueError, 'more than a year'):
            prepare.pick_dates({'a': date(2024, 12, 31), 'b': date(2026, 3, 31)}, 2024, 'test')

    def test_validate_accepts_a_later_point_and_rejects_two_points(self):
        moved = [dict(row) for row in self.rows]
        for row in moved:
            if row['indicator_id'].startswith('reserves.') and row['year'] == self.years['reserves'][-1] and not row['period_end'].endswith('-12-31'):
                row['period_end'] = f"{row['year']}-11-30"
        prepare.validate(moved)
        find(moved, 'reserves.fx', self.years['reserves'][-1])['period_end'] = f"{self.years['reserves'][-1]}-10-31"
        with self.assertRaisesRegex(ValueError, 'period end'):
            prepare.validate(moved)

    def test_committed_outputs_reproduce(self):
        prepare.build(check=True)


if __name__ == '__main__':
    unittest.main()
