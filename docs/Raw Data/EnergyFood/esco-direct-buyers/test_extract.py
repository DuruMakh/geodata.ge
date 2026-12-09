"""Regression checks for the ESCO direct buyers package: totals, row counts, spot values, the name map and the committed outputs.

    python3 -I test_extract.py
"""

import csv
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))  # also works under python -I, which leaves the script's folder off the path
import extract  # noqa: E402

TOTALS = {2019: '2863.5', 2020: '2438.1', 2021: '3554.5', 2022: '3725.9', 2023: '2778.7', 2024: '3142.1', 2025: '3429.8'}
ROWS = {2019: 17, 2020: 17, 2021: 47, 2022: 56, 2023: 62, 2024: 67, 2025: 69}


class Extract(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = extract.analyse(extract.load_map(ROOT / 'company-map.csv'))

    def value(self, year, entity_id):
        found = [row['value'] for row in self.rows if row['year'] == year and row['entity_id'] == entity_id]
        self.assertEqual(len(found), 1, f'{entity_id} {year}')
        return found[0]

    def test_totals(self):
        for year, total in TOTALS.items():
            self.assertEqual(self.value(year, extract.TOTAL_ID), total)

    def test_row_counts(self):
        for year, count in ROWS.items():
            self.assertEqual(sum(1 for row in self.rows if row['year'] == year and row['entity_id'] != extract.TOTAL_ID), count, year)

    def test_spot_values(self):
        self.assertEqual(self.value(2025, 'electricity_buyer.zestafoni_ferroalloy_plant'), '850.5')
        self.assertEqual(self.value(2025, 'electricity_buyer.ai_tech_solutions'), '450.2')
        self.assertEqual(self.value(2019, 'electricity_buyer.bfdc'), '534.2')
        self.assertEqual(self.value(2020, 'electricity_buyer.georgian_manganese'), '1011.6')
        self.assertEqual(self.value(2021, 'electricity_buyer.zestafoni_ferroalloy_plant'), '947.9')

    def test_rows_add_up_to_the_total(self):
        for year, total in TOTALS.items():
            values = [float(row['value']) for row in self.rows if row['year'] == year and row['entity_id'] != extract.TOTAL_ID]
            self.assertLessEqual(abs(sum(values) - float(total)), 0.05 * len(values), year)

    def test_one_row_per_entity_and_year(self):
        keys = [(row['year'], row['entity_id']) for row in self.rows]
        self.assertEqual(len(keys), len(set(keys)))


class NameMap(unittest.TestCase):
    def write_map(self, text):
        handle = tempfile.NamedTemporaryFile('w', suffix='.csv', delete=False, encoding='utf-8')
        handle.write(text)
        handle.close()
        return Path(handle.name)

    def test_unmapped_name_fails(self):
        names = extract.load_map(ROOT / 'company-map.csv')
        missing = next(iter(names))
        del names[missing]
        with self.assertRaisesRegex(ValueError, 'not in company-map.csv'):
            extract.analyse(names)

    def test_merge_without_evidence_fails(self):
        path = self.write_map('esco_name,id,kind,evidence\nპირველი,electricity_buyer.same,company,\nმეორე,electricity_buyer.same,company,\n')
        with self.assertRaisesRegex(ValueError, 'evidence'):
            extract.load_map(path)

    def test_spelling_variant_needs_no_evidence(self):
        path = self.write_map('esco_name,id,kind,evidence\nჯეო მეინთენანსი,electricity_buyer.geo_maintenance,company,\nჯეომეინთენანსი,electricity_buyer.geo_maintenance,company,\n')
        self.assertEqual(len(extract.load_map(path)), 2)

    def test_quotes_and_spaces_are_ignored(self):
        self.assertEqual(extract.normalize('„რუსთავის  აზოტი“'), extract.normalize('"რუსთავის აზოტი"'))


class Outputs(unittest.TestCase):
    def test_report_names_the_csv(self):
        report = json.loads((ROOT / 'validation-report.json').read_text(encoding='utf-8'))
        self.assertTrue(report['passed'])
        self.assertEqual(report['failures'], [])
        self.assertEqual(report['years'], list(TOTALS))
        self.assertEqual(report['csv_sha256'], hashlib.sha256((ROOT / extract.CSV_NAME).read_bytes()).hexdigest())

    def test_committed_csv_matches_a_fresh_extract(self):
        with open(ROOT / extract.CSV_NAME, encoding='utf-8-sig', newline='') as handle:
            committed = list(csv.DictReader(handle))
        self.assertEqual(committed, [{key: str(value) for key, value in row.items()} for row in extract.analyse(extract.load_map(ROOT / 'company-map.csv'))])


if __name__ == '__main__':
    unittest.main()
