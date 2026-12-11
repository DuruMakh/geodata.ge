"""Regression checks: each validation rejects the defect it exists to catch."""

from decimal import Decimal
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / '_tools'))
import prepare  # noqa: E402
from extra_year import add_year_column  # noqa: E402

READ_SHEET = prepare.read_sheet
OPEN_SHEETS = [key for key, layout in prepare.LAYOUTS.items() if isinstance(layout[2], prepare.Since)]


def series(rows):
    """{(indicator, dimension, group, sector): {year: value}} of the primary rows."""
    out = {}
    for row in rows:
        if row['role'] == 'primary':
            out.setdefault((row['indicator_id'], row['dimension'], row['group_id'], row['sector_id']), {})[row['year']] = row['value']
    return out


def year_heading(rows):
    """(row, {column: year}) of a sheet's year heading: the first row that prints at least three whole-number years."""
    for r in sorted(rows):
        years = {col: int(c['value']) for col, c in rows[r].items()
                 if isinstance(c['value'], Decimal) and c['value'] % 1 == 0 and 1990 <= c['value'] <= 2100}
        if len(years) >= 3:
            return r, years
    raise AssertionError('No year heading')


def failed_checks(observations, unavailable, manifest, transcriptions):
    _, failures = prepare.validate(observations, unavailable, manifest, transcriptions)
    return {failure['check'] for failure in failures}


class EarningsValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest, _, cls.observations, cls.unavailable, _ = prepare.collect()
        cls.transcriptions = prepare.load_transcriptions()

    def checks(self, observations=None, unavailable=None, transcriptions=None):
        return failed_checks(self.observations if observations is None else observations,
                             self.unavailable if unavailable is None else unavailable,
                             self.manifest, self.transcriptions if transcriptions is None else transcriptions)

    def edited(self, match, **changes):
        rows = [{**row, **changes} if match(row) else row for row in self.observations]
        self.assertNotEqual(rows, self.observations, 'The test edit must change at least one row')
        return rows

    def test_preserved_package_passes(self):
        self.assertEqual(self.checks(), set())

    def test_omitted_published_cells_are_rejected(self):
        omissions = {
            'one activity-year': lambda r: (r['source_id'], r['sector_id'], r['year']) == (
                'geostat_earnings_annual_activity', 'sector.k', 2025),
            'one whole region': lambda r: r['group_id'] == 'region.guria',
            'one legacy year': lambda r: r['year'] == 1999 and r['source_sheet'] == 'NACE1',
            'the median workbook': lambda r: r['indicator_id'] == prepare.MEDIAN,
        }
        for name, omit in omissions.items():
            with self.subTest(name):
                remaining = [row for row in self.observations if not omit(row)]
                self.assertIn('source_cell_inventory', self.checks(observations=remaining))

    def test_unavailable_cell_cannot_disappear_or_be_duplicated(self):
        self.assertIn('source_cell_inventory', self.checks(unavailable=self.unavailable[1:]))
        self.assertIn('duplicate_source_cell', self.checks(unavailable=self.unavailable + self.unavailable[:1]))

    def test_repeated_total_must_match_headline(self):
        rows = self.edited(lambda r: r['role'] == 'control' and r['source_id'] == 'geostat_earnings_annual_sex'
                           and r['group_id'] == 'women' and r['year'] == 2025 and r['source_sheet'] == 'NACE2',
                           published_value='1743.5')
        self.assertIn('repeated_total', self.checks(observations=rows))

    def test_single_sector_activity_must_repeat_national_value(self):
        rows = self.edited(lambda r: (r['dimension'], r['group_id'], r['sector_id'], r['year']) == (
            'ownership', 'public', 'sector.o', 2020), published_value='1.0')
        self.assertIn('single_sector_activity', self.checks(observations=rows))

    def test_swap_with_section_absent_from_table_is_rejected(self):
        swap = {'sector.j': 'sector.k', 'sector.k': 'sector.j'}
        rows = [{**row, 'sector_id': swap[row['sector_id']]}
                if row['source_id'] == 'geostat_earnings_annual_business_sector' and row['sector_id'] in swap
                else row for row in self.observations]
        self.assertIn('source_cell_inventory', self.checks(observations=rows))

    def test_swaps_within_one_table_are_rejected(self):
        swaps = {'two published sections': ('sector_id', {'sector.p': 'sector.q', 'sector.q': 'sector.p'}),
                 'two regions': ('group_id', {'region.guria': 'region.imereti', 'region.imereti': 'region.guria'}),
                 'women and men': ('group_id', {'women': 'men', 'men': 'women'})}
        for name, (field, swap) in swaps.items():
            with self.subTest(name):
                rows = [{**row, field: swap[row[field]]} if row[field] in swap else row for row in self.observations]
                self.assertIn('label_matches_id', self.checks(observations=rows))

    def test_activity_mapping_must_match_published_section_letters(self):
        swapped = {**prepare.NACE2, 'Education': 'sector.q', 'Human health and social work activities': 'sector.p'}
        with patch.object(prepare, 'NACE2', swapped):
            self.assertIn('nace_section_letters', self.checks())

    def test_duplicate_primary_and_orphan_control_are_rejected(self):
        headline = next(row for row in self.observations if row['role'] == 'primary'
                        and row['source_id'] == 'geostat_earnings_annual_headline' and row['group_id'] == 'women'
                        and row['year'] == 2025)
        self.assertIn('duplicate_primary', self.checks(observations=self.observations + [headline]))
        remaining = [row for row in self.observations if row is not headline]
        self.assertIn('repeated_total', self.checks(observations=remaining))

    def test_official_page_value_must_match(self):
        page = next(r for r in self.manifest if r['source_id'] == 'geostat_wages_source_page')
        original = (prepare.ROOT / page['local_file']).read_text(encoding='utf-8-sig')
        self.assertIn('>2165.2<', original)
        scratch = (prepare.ROOT.parents[3] / '.tmp').resolve()
        scratch.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch, prefix='wages-page-') as directory:
            temporary = Path(directory).resolve()
            (temporary / 'official').mkdir()
            (temporary / page['local_file']).write_text(original.replace('>2165.2<', '>2165.3<'), encoding='utf-8')
            shutil.copy(prepare.ROOT / 'nace-sections-transcription.csv', temporary)
            with patch.object(prepare, 'ROOT', temporary):
                self.assertIn('official_page_annual_headline', self.checks())

    def test_unexpected_format_stray_number_or_extra_sheet_stops_the_build(self):
        record = next(r for r in self.manifest if r['source_id'] == 'geostat_earnings_annual_median')
        layout = prepare.LAYOUTS[('geostat_earnings_annual_median', '1')]
        with self.subTest('whole-lari median shown with a decimal format'):
            formats = {k: v for k, v in prepare.PRECISION.items() if k != '0'}
            with patch.object(prepare, 'PRECISION', formats), self.assertRaisesRegex(ValueError, 'precision'):
                prepare.extract(record, '1', layout)
        with self.subTest('number beside a data row'):
            real_read = prepare.read_sheet

            def with_stray(path, sheet):
                rows = real_read(path, sheet)
                rows[3]['Z'] = {'value': Decimal('5'), 'cell': 'Z3', 'kind': 'n', 'format': '0'}
                return rows
            with patch.object(prepare, 'read_sheet', with_stray), self.assertRaisesRegex(ValueError, 'Z3'):
                prepare.extract(record, '1', layout)
        with self.subTest('worksheet missing from the inventory'):
            reduced = {k: v for k, v in prepare.LAYOUTS.items() if k != ('geostat_earnings_annual_sex', 'NACE1')}
            with patch.object(prepare, 'LAYOUTS', reduced), self.assertRaisesRegex(ValueError, 'worksheets'):
                prepare.collect()

    def test_total_outside_its_parts_is_rejected(self):
        rows = self.edited(lambda r: r['role'] == 'primary' and r['dimension'] == 'region'
                           and r['year'] == 2015, value='1.0', published_value='1.0')
        self.assertIn('within_parts_range', self.checks(observations=rows))

    def test_release_statement_mismatch_is_rejected(self):
        for check_id, wrong in (('total_change_pct', '9.8'), ('median_ict_rank', '3'), ('public_gap_gel', '405.7')):
            with self.subTest(check_id):
                transcriptions = [{**t, 'published_value': wrong} if t['check_id'] == check_id else t
                                  for t in self.transcriptions]
                self.assertIn('release_statement', self.checks(transcriptions=transcriptions))

    def test_altered_or_missing_capture_cannot_produce_a_package(self):
        original_root = prepare.ROOT
        scratch = (original_root.parents[3] / '.tmp').resolve()
        self.assertTrue(scratch.is_relative_to(original_root.parents[3].resolve()))
        scratch.mkdir(exist_ok=True)
        cases = {'altered workbook': ('geostat_earnings_annual_region', 'alter'),
                 'missing metadata': ('geostat_median_metadata_2026', 'omit')}
        for name, (source_id, action) in cases.items():
            with self.subTest(name), tempfile.TemporaryDirectory(dir=scratch, prefix='wages-validation-') as directory:
                temporary = Path(directory).resolve()
                self.assertTrue(temporary.is_relative_to(scratch))
                shutil.copytree(original_root / 'official', temporary / 'official')
                records = [record for record in self.manifest if action == 'alter' or record['source_id'] != source_id]
                (temporary / 'source-manifest.json').write_text(json.dumps(records), encoding='utf-8')
                if action == 'alter':
                    target = temporary / next(r['local_file'] for r in records if r['source_id'] == source_id)
                    target.write_bytes(target.read_bytes() + b'\0')
                with patch.object(prepare, 'ROOT', temporary):
                    with self.assertRaises(ValueError):
                        prepare.collect()

    def test_unmapped_activity_label_is_rejected(self):
        reduced = {label: code for label, code in prepare.NACE2.items() if code != 'sector.k'}
        record = next(r for r in self.manifest if r['source_id'] == 'geostat_earnings_annual_activity')
        layout = prepare.LAYOUTS[('geostat_earnings_annual_activity', 'NACE2')]
        with patch.object(prepare, 'NACE2', reduced):
            with self.assertRaises(KeyError):
                prepare.extract(record, 'NACE2', layout)

    def test_primary_values_are_lari_and_positive(self):
        primary = [row for row in self.observations if row['role'] == 'primary']
        self.assertTrue(all(row['unit'] == 'gel' and Decimal(row['value']) > 0 for row in primary))
        self.assertEqual(min(row['year'] for row in primary), prepare.PRIMARY_START)


    def collect_from(self, sheets):
        """prepare.collect() with the named (source_id, sheet) pairs read through `sheets[key](rows)` instead."""
        files = {(prepare.ROOT / r['local_file']).resolve(): r['source_id'] for r in self.manifest}

        def read(path, sheet):
            change = sheets.get((files.get(Path(path).resolve()), sheet))
            return READ_SHEET(path, sheet) if change is None else change(path, sheet)
        with patch.object(prepare, 'read_sheet', read):
            return prepare.collect()

    def extended(self, keys):
        """Readers for the sheets in `keys` as Geostat would publish them a year later (extra_year.add_year_column)."""
        scratch = Path(tempfile.mkdtemp(prefix='wages-extra-year-'))
        self.addCleanup(shutil.rmtree, scratch, True)
        readers = {}
        for source_id, sheet in keys:
            local = next(r['local_file'] for r in self.manifest if r['source_id'] == source_id)
            target = scratch / f'{source_id}-{sheet}.xlsx'
            target.write_bytes(add_year_column((prepare.ROOT / local).read_bytes(), sheet=sheet))
            readers[(source_id, sheet)] = lambda path, name, target=target: READ_SHEET(target, name)
        return readers

    def test_one_more_year_is_served_without_code_changes(self):
        """Geostat's next edition: every open table one year longer. Each series gains the year, read from its new cell, with
        no code edit; every check still passes and no earlier row moves."""
        manifest, _, observations, unavailable, _ = self.collect_from(self.extended(OPEN_SHEETS))
        checks, failures = prepare.validate(observations, unavailable, manifest, self.transcriptions)
        self.assertEqual(failures, [])
        prepare.assert_no_row_removed(observations, unavailable)
        before, after = series(self.observations), series(observations)
        self.assertEqual(set(after), set(before))
        for key, years in before.items():
            last = max(years)
            self.assertEqual(after[key], {**years, last + 1: years[last]}, key)
        self.assertEqual(sum(map(len, after.values())), sum(map(len, before.values())) + len(before))
        self.assertEqual(len(unavailable), len(self.unavailable) + 1)  # public-sector mining stays "…"

    def test_a_workbook_ahead_of_the_others_serves_its_own_years(self):
        """Geostat updates tables on different days: the activity workbook has the new year, the headline workbook not yet.
        The activity series gain the year; the national total keeps its last year; no cross-check fails."""
        key = ('geostat_earnings_annual_activity', 'NACE2')
        manifest, _, observations, unavailable, _ = self.collect_from(self.extended([key]))
        _, failures = prepare.validate(observations, unavailable, manifest, self.transcriptions)
        self.assertEqual(failures, [])
        before, after = series(self.observations), series(observations)
        total = (prepare.AVERAGE, 'national', 'georgia', 'total')
        self.assertEqual(after[total], before[total])
        sector = (prepare.AVERAGE, 'national', 'georgia', 'sector.k')
        self.assertEqual(max(after[sector]), max(before[sector]) + 1)

    def test_an_unfilled_new_year_column_is_not_served(self):
        """A re-upload that heads the next year but prints only "…" under it serves nothing new and fails nothing."""
        key = ('geostat_earnings_annual_headline', '1')
        extended = self.extended([key])[key]

        def unfilled(path, sheet):
            rows = extended(path, sheet)
            header, years = year_heading(rows)
            newest = max(years, key=years.get)
            for r, cells in rows.items():
                if r > header and newest in cells:
                    cells[newest] = {**cells[newest], 'value': '…', 'kind': 's'}
            return rows
        manifest, _, observations, unavailable, _ = self.collect_from({key: unfilled})
        self.assertEqual(observations, self.observations)
        self.assertEqual(unavailable, self.unavailable)

    def test_a_shorter_file_stops(self):
        """A re-upload that ends a year earlier than the committed package stops the build."""
        key = ('geostat_earnings_annual_headline', '1')

        def truncated(path, sheet):
            rows = READ_SHEET(path, sheet)
            _, years = year_heading(rows)
            last = max(years, key=years.get)
            for cells in rows.values():
                cells.pop(last, None)
            return rows
        _, _, observations, unavailable, _ = self.collect_from({key: truncated})
        with self.assertRaisesRegex(ValueError, 'removed.*earlier than'):
            prepare.assert_no_row_removed(observations, unavailable)


if __name__ == '__main__':
    unittest.main()
