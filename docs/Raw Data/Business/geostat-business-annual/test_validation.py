"""Regression tests for the annual Geostat business statistics research package (stdlib unittest only)."""

import csv
from collections import Counter, defaultdict
from decimal import Decimal
from pathlib import Path
import importlib.util
import hashlib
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

SECTORS = ['sector_a', 'sector_b_e', 'sector_f', 'sector_g', 'sector_h', 'sector_i', 'sector_j', 'sector_l', 'sector_m',
           'sector_n', 'sector_p', 'sector_q', 'sector_r', 'sector_s']
SECTIONS = [f'sector_{letter}' for letter in 'abcdefghijklmnpqrs']
ACTIVITY = SECTIONS + ['sector_unknown']  # Geostat's "ACTIVITY UNKNOWN" row
REGIONS = ['region_tbilisi', 'region_adjara', 'region_guria', 'region_imereti', 'region_kakheti', 'region_mtskheta_mtianeti',
           'region_racha_lechkhumi_kvemo_svaneti', 'region_samegrelo_zemo_svaneti', 'region_samtskhe_javakheti',
           'region_kvemo_kartli', 'region_shida_kartli']
SIZES = ['size_large', 'size_medium', 'size_small']
SURVEY = ('turnover', 'employed', 'investment', 'profit', 'loss')
FIRMS = ('active', 'births', 'deaths')
TOLERANCE = {'gel_million': Decimal('0.15'), 'persons': Decimal(2), 'enterprises': Decimal(0)}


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


class BusinessPackageTests(unittest.TestCase):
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
        # Geostat's December 2026 edition prints the section death rates of 2016 and 2019 too: no served series has a gap.
        self.assertEqual({row['unavailable_years'] for row in self.coverage}, {''})
        self.assertEqual(sum(row['value_status'] != 'official' for row in self.rows), 0)
        prepare.validate(self.rows)

    def test_altered_cell_fails(self):
        # A change too small to move the published rate is still caught by re-reading the cell.
        copy = patched(self.rows, 'business.birth_rate.sector_c', 2020, Decimal('0.001'))
        self.assertEqual(find(copy, 'business.birth_rate.sector_c', 2020)['published_value'],
                         find(self.rows, 'business.birth_rate.sector_c', 2020)['published_value'])
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(copy)
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(patched(self.rows, 'business.turnover.sector_g', 2020, Decimal('0.01')))
        copy = [dict(row) for row in self.rows]
        find(copy, 'business.employed.total', 2010)['published_value'] = '1'
        with self.assertRaisesRegex(ValueError, 'published'):
            prepare.validate(copy)
        with self.assertRaisesRegex(ValueError, 'Coverage'):
            prepare.validate(self.rows[1:])

    def test_text_numbers(self):
        # A text cell is read as the number it shows once its spaces are removed, never by guessing.
        self.assertEqual(prepare.cell_number({'kind': 's', 'value': ' 5 054 ', 'cell': 'H25'}), Decimal('5054'))
        self.assertEqual(prepare.cell_number({'kind': 's', 'value': '5054', 'cell': 'H25'}), Decimal('5054'))
        with self.assertRaises(ValueError):
            prepare.cell_number({'kind': 's', 'value': '...', 'cell': 'B6'})
        # Main-results stores the 2019 year heading of its region table as text (By regions C95); it still opens 2019's block.
        cell = prepare.sheet('geostat_business_demography', 'By regions')[95]['C']
        self.assertEqual((cell['kind'], cell['value']), ('s', '2019'))
        self.assertEqual(find(self.rows, 'business.active.total', 2019)['source_cell'], 'C96')
        self.assertEqual(find(self.rows, 'business.active.total', 2019)['value'], '167429')
        # Turnover by activity 2018 transportation (H25) is the stored number 5054 and keeps its exact token.
        row = find(self.rows, 'business.turnover.sector_h', 2018)
        self.assertEqual((row['source_cell'], row['value'], row['published_value']), ('H25', '5054', '5054.0'))

    def test_display_rounding(self):
        row = find(self.rows, 'business.turnover.sector_a', 2004)
        self.assertEqual((row['value'], row['published_value']), ('25.863899825519319', '25.9'))
        row = find(self.rows, 'business.employed.size_medium', 2006)
        self.assertEqual((row['value'], row['published_value']), ('99592.295662591016', '99592'))
        self.assertEqual(prepare.published('8.4499999999999993', 1), '8.5')
        self.assertEqual(find(self.rows, 'business.birth_rate.total', 2024)['value'], '22.574866856613902')

    def test_parts_add_up(self):
        def differences(measure, groups, years):
            """{year: (stored parts minus total, published parts minus total)} for the years outside the tolerance."""
            total = series(self.rows, f'business.{measure}.total')
            shown = {r['year']: Decimal(r['published_value']) for r in self.rows if r['indicator_id'] == f'business.{measure}.total'}
            unit = find(self.rows, f'business.{measure}.total', max(total))['unit']
            found = {}
            for year in years:
                parts = [find(self.rows, f'business.{measure}.{group}', year) for group in groups]
                stored = sum(Decimal(part['value']) for part in parts) - total[year]
                if abs(stored) > TOLERANCE[unit]:
                    found[year] = str(sum(Decimal(part['published_value']) for part in parts) - shown[year])
            return found

        for measure in SURVEY:
            first = 1999 if measure in ('turnover', 'employed') else 2006
            last = prepare.survey_last_years()[measure]
            for kind, groups, years in (('size', SIZES, range(first, last + 1)), ('sector', SECTORS, range(first, last + 1)),
                                        ('region', REGIONS, range(2006, last + 1))):
                found = differences(measure, groups, years)
                # Every year outside the brief's tolerance is recorded in prepare.py with its exact printed difference.
                self.assertEqual(found, prepare.KNOWN_DIFFERENCES.get((measure, kind), {}), (measure, kind))
                for year, difference in found.items():
                    if kind == 'region':  # The 11 regions fall short of Georgia; they never exceed it.
                        self.assertLess(Decimal(difference), 0, (measure, year))
                    elif year < 2006:  # Totals to 2005 include section K, which no column shows.
                        self.assertEqual((kind, measure in ('turnover', 'employed')), ('sector', True))
                        self.assertLess(Decimal(difference), 0, (measure, year))
                    else:  # From 2006 sizes and sectors differ only by rounding of the printed values.
                        self.assertEqual(abs(Decimal(difference)), Decimal('0.2'), (measure, kind, year))
        for measure in FIRMS:
            regions = REGIONS + ['region_abkhazeti', 'region_unknown']
            firm_years = prepare.firm_years()
            self.assertEqual(differences(measure, regions, firm_years), {}, measure)
            # The 18 sections add up to the total only with sector_unknown, Geostat's "ACTIVITY UNKNOWN" row.
            self.assertEqual(differences(measure, ACTIVITY, firm_years), {}, measure)
            self.assertTrue(all(differences(measure, SECTIONS, [year]) for year in firm_years), measure)
            self.assertEqual(find(self.rows, f'business.{measure}.sector_unknown', 2024)['source_cell'][1:], '108')
        with self.assertRaisesRegex(ValueError, 'add up'):
            prepare.validate(patched(self.rows, 'business.turnover.size_large', 2020, Decimal(10)))
        with self.assertRaisesRegex(ValueError, 'add up'):
            prepare.validate(patched(self.rows, 'business.births.region_unknown', 2024, Decimal(1)))
        with self.assertRaisesRegex(ValueError, 'add up'):
            prepare.validate(patched(self.rows, 'business.active.sector_unknown', 2024, Decimal(1)))
        for year in prepare.firm_years():  # The firm regions add up exactly in every year: a shortfall stops the run too.
            for measure in FIRMS:
                with self.assertRaisesRegex(ValueError, 'add up', msg=(measure, year)):
                    prepare.validate(patched(self.rows, f'business.{measure}.region_tbilisi', year, Decimal(-5)))
        with self.assertRaisesRegex(ValueError, 'add up'):  # A year with a recorded difference must keep exactly that difference.
            prepare.validate(patched(self.rows, 'business.turnover.region_tbilisi', 2025, Decimal('0.1')))
        with self.assertRaisesRegex(ValueError, 'add up'):  # An earlier year that adds up must keep adding up.
            prepare.validate(patched(self.rows, 'business.profit.region_imereti', 2015, Decimal('-1')))

    def test_rates(self):
        for kind, part in (('birth_rate', 'births'), ('death_rate', 'deaths')):
            rates = [row for row in self.rows if row['indicator_id'].startswith(f'business.{kind}.')]
            self.assertTrue(rates)
            for row in rates:
                group = row['indicator_id'].rsplit('.', 1)[1]
                self.assertTrue(group == 'total' or group in ACTIVITY, row['indicator_id'])
                year = row['year']
                ratio = Decimal(find(self.rows, f'business.{part}.{group}', year)['value']) * 100 / Decimal(
                    find(self.rows, f'business.active.{group}', year)['value'])
                self.assertEqual(row['published_value'], prepare.published(ratio, 1), (row['indicator_id'], year))
        with self.assertRaisesRegex(ValueError, 'rate'):
            prepare.validate(patched(self.rows, 'business.birth_rate.sector_c', 2020, Decimal(1)))

    def test_no_quarters_no_part_years(self):
        # The files print the quarters of the year after the last annual row below a blank row; none of it is served.
        survey_sources = {source_id for source_id, *_ in prepare.SURVEY_TABLES}
        last_years = prepare.survey_last_years()
        self.assertTrue(all(row['year'] <= last_years.get(row['indicator_id'].split('.')[1], prepare.firm_years()[-1]) for row in self.rows))
        for row in self.rows:
            if row['source_id'] not in survey_sources:
                continue
            sheet_rows = prepare.sheet(row['source_id'], row['source_sheet'])
            number = int(re.fullmatch(r'[A-Z]+(\d+)', row['source_cell']).group(1))
            last = last_years[row['indicator_id'].split('.')[1]]
            # The cell's row runs down, without a blank row, to its table's last annual row; quarters lie below that blank.
            while True:
                cells = sheet_rows.get(number)
                self.assertTrue(cells, row)
                if cells.get('A') and cells['A']['value'] == last:
                    break
                number += 1
        # The turnover file does print the next year's first quarter below its annual table; none of it is a row here.
        sheet_rows = prepare.sheet('geostat_business_turnover', prepare.survey_sheet('geostat_business_turnover', 'sector'))
        part_years = [cells['A']['value'] for cells in sheet_rows.values() if cells.get('B') and cells['B']['value'] == 'I' and cells.get('A')]
        self.assertEqual(part_years, [last_years['turnover'] + 1])
        self.assertFalse([row for row in self.rows if row['indicator_id'].split('.')[1] == 'turnover' and row['year'] > last_years['turnover']])

    def test_anchor_values(self):
        # The first year of each survey measure is pinned as printed (Geostat has not revised them); the firm figures carry no anchor.
        anchors = {('business.turnover.total', 1999): '3111.3', ('business.turnover.size_large', 1999): '766.7',
                   ('business.turnover.region_tbilisi', 2006): '9023.1', ('business.employed.total', 1999): '379360',
                   ('business.investment.total', 2006): '2054.7', ('business.profit.total', 2006): '1431.5',
                   ('business.loss.total', 2006): '352.3'}
        for (indicator, year), value in anchors.items():
            self.assertEqual(find(self.rows, indicator, year)['published_value'], value, indicator)
        self.assertEqual(prepare.ANCHORS, anchors)

    def test_regions_start_2006(self):
        for row in self.rows:
            measure, group = row['indicator_id'].split('.')[1:]
            if measure in SURVEY and group.startswith('region_'):
                self.assertGreaterEqual(row['year'], 2006, row['indicator_id'])
        by_measure = defaultdict(set)
        for row in self.rows:
            if row['indicator_id'].split('.')[2].startswith('region_'):
                by_measure[row['indicator_id']].add(row['year'])
        self.assertEqual(by_measure['business.turnover.region_tbilisi'], set(range(2006, prepare.survey_last_years()['turnover'] + 1)))
        self.assertEqual(by_measure['business.active.region_unknown'], set(prepare.firm_years()))
        # Geostat prints the unknown-activity rates as it prints the sections', every year.
        self.assertEqual(sorted(series(self.rows, 'business.death_rate.sector_unknown')), prepare.firm_years())

    def test_series_break(self):
        with open(prepare.ROOT / 'business-series-breaks.csv', encoding='utf-8-sig', newline='') as handle:
            breaks = list(csv.DictReader(handle))
        self.assertEqual([(b['break_id'], b['reference_date']) for b in breaks], [('survey_scope_2006', '2006-01-01')])
        expected = sorted({row['indicator_id'] for row in self.rows if row['indicator_id'].split('.')[1] in ('turnover', 'employed')})
        self.assertEqual(breaks[0]['applies_to'].split(';'), expected)
        self.assertIn('K (Financial and Insurance Activities - from 2006)', breaks[0]['reason'])
        self.assertIn('From 2006 - non-commercial legal persons and entities of public law', breaks[0]['reason'])

    def test_committed_outputs_reproduce(self):
        prepare.build(check=True)


def load_copy(root):
    """The package's prepare.py run from a repository layout under `root`, so that its files are the copy's."""
    spec = importlib.util.spec_from_file_location(f'business_prepare_{abs(hash(str(root)))}', root / Path(prepare.PACKAGE) / 'prepare.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def copy_repository(root):
    """A repository layout holding only what the recipe and its fixture read: the package, the shared reader and helper, and the archive rows."""
    shutil.copytree(prepare.ROOT, root / Path(prepare.PACKAGE), ignore=shutil.ignore_patterns('__pycache__'))
    for shared in (Path('docs/Raw Data/Unemployment/geostat-labour-force-annual/prepare.py'), Path('docs/Raw Data/_tools/extra_year.py')):
        (root / shared).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(prepare.REPO / shared, root / shared)
    archive = root / prepare.ARCHIVE.relative_to(prepare.REPO)
    archive.parent.mkdir(parents=True)
    shutil.copyfile(prepare.ARCHIVE, archive)
    return archive


OUTPUTS = ['source-manifest.csv', 'source-manifest.json', 'business-annual.csv', 'business-series-breaks.csv', 'coverage.csv',
           'validation-report.json']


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
            survey_last = {measure: year + 1 for measure, year in prepare.survey_last_years().items()}
            firm_last = prepare.firm_years()[-1] + 1
            self.assertEqual(package.survey_last_years(), survey_last)
            self.assertEqual(package.firm_years()[-1], firm_last)
            # Every series gains its new year and nothing earlier moves.
            series_ids = {indicator for indicator, _ in before}
            self.assertEqual(len(after), len(before) + len(series_ids))
            new = {key for key in after if key not in before}
            self.assertEqual(new, {(i, survey_last.get(i.split('.')[1], firm_last)) for i in series_ids})
            for key, row in before.items():
                self.assertEqual((after[key]['value'], after[key]['published_value']), (row['value'], row['published_value']), key)
            self.assertEqual(report['primary_observation_count'], len(after))
            self.assertIn(f'geostat_business_turnover,business,1999-{survey_last["turnover"]},', archive.read_text(encoding='utf-8-sig'))
            self.assertIn(f'geostat_business_demography,business,2014-{firm_last},', archive.read_text(encoding='utf-8-sig'))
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
            path = root / Path(prepare.PACKAGE) / 'official/0502EN0101_Turnover.xlsx'
            path.write_bytes(path.read_bytes() + b'\0')
            with self.assertRaisesRegex(ValueError, 'source-archives row describes'):
                load_copy(root).build()

    def test_a_year_in_one_sheet_only_stops_the_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            one_more_year.extend_root(root)  # every sheet gains a year ...
            relative = Path(prepare.PACKAGE) / 'official/0502EN0101_Turnover.xlsx'
            with ZipFile(root / relative) as archive:
                entries = {name: archive.read(name) for name in archive.namelist()}
                sheet = next(path for name, path in one_more_year._sheets(archive) if name.casefold().startswith('by enterprise size'))
            last = load_copy(root).survey_last_years()['turnover']
            # ... and the size sheet loses it again: the annual row of that year is turned into a quarter row.
            xml = entries[sheet].decode('utf-8')
            marker = f'<v>{last}</v>'
            entries[sheet] = xml.replace(marker, '<v>0</v>', 1).encode('utf-8')
            data = one_more_year._write(entries)
            (root / relative).write_bytes(data)
            one_more_year.update_archive_rows(root, {relative.as_posix(): data})
            with self.assertRaises(ValueError):
                load_copy(root).build()


    def test_a_new_year_whose_regions_fall_short_of_georgia_stops_the_run_naming_the_year(self):
        # The next edition will print regions that fall short of Georgia, as every year since 2006 has: the run stops and names
        # the year, for a person to record its difference in KNOWN_DIFFERENCES (business-annual.md, How this updates).
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            copy_repository(root)
            one_more_year.extend_root(root)
            new_year = load_copy(root).survey_last_years()['turnover']
            relative = Path(prepare.PACKAGE) / 'official/0502EN0101_Turnover.xlsx'
            with ZipFile(root / relative) as archive:
                entries = {name: archive.read(name) for name in archive.namelist()}
                sheet = next(path for name, path in one_more_year._sheets(archive) if name.casefold().startswith('by region'))
            xml = entries[sheet].decode('utf-8')
            row = next(m for m in one_more_year.ROW.finditer(xml) if f'<v>{new_year}</v>' in (m.group(2) or ''))
            last_region = [c for c in one_more_year.CELL.finditer(row.group(2)) if one_more_year._number(c.group(1), c.group(2)) is not None][-1]
            value = one_more_year._number(last_region.group(1), last_region.group(2))
            short = last_region.group(0).replace(f'<v>{last_region.group(2).split("<v>")[1].split("</v>")[0]}</v>', f'<v>{value - 50}</v>')
            entries[sheet] = (xml[:row.start()] + row.group(0).replace(last_region.group(0), short) + xml[row.end():]).encode('utf-8')
            data = one_more_year._write(entries)
            (root / relative).write_bytes(data)
            one_more_year.update_archive_rows(root, {relative.as_posix(): data})
            with self.assertRaisesRegex(ValueError, r'The turnover regions do not add up to the total in %d as recorded' % new_year):
                load_copy(root).build()

    def test_fixture_workbooks_are_the_same_bytes_whenever_they_are_written(self):
        with ZipFile(prepare.ROOT / 'official/0502EN0101_Turnover.xlsx') as archive:
            entries = {name: archive.read(name) for name in archive.namelist()}

        def written(now):
            with mock.patch('time.time', return_value=now):
                return one_more_year._write(entries)
        self.assertEqual(written(1_000_000_000), written(1_700_000_000))

    def test_the_independent_reader_derives_its_altered_values_from_the_rows(self):
        # A negative control that writes a fixed figure stops detecting anything the year Geostat prints that figure.
        script = (prepare.ROOT / 'verify_independent.mjs').read_text(encoding='utf-8')
        self.assertEqual(re.findall(r"'\d{4,}\.\d+'", script), [])


if __name__ == '__main__':
    unittest.main()
