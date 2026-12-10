"""Regression tests for the annual energy and food research package (stdlib unittest only)."""

from collections import Counter
import copy
import csv
from decimal import Decimal
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock
from zipfile import ZipFile

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import prepare  # noqa: E402


def find(rows, indicator_id, year):
    return next(row for row in rows if row['indicator_id'] == indicator_id and row['year'] == year)


def altered(rows, indicator_id, year, value):
    """A copy with one value changed and its published text kept consistent, so only a cross-check can notice."""
    copied = [dict(row) for row in rows]
    row = find(copied, indicator_id, year)
    row['value'] = value
    row['published_value'] = prepare.display(indicator_id, year, Decimal(value), row['source_number_format'])
    return copied


def workbook(path, sheets, strings=(), styles=None):
    """A minimal xlsx. `sheets` is a list of (name, rId, part, xml); the order listed is the workbook order."""
    listing = ''.join(f'<sheet name="{name}" sheetId="{index}" r:id="{rid}"/>' for index, (name, rid, _, _) in enumerate(sheets, 1))
    rels = ''.join(f'<Relationship Id="{rid}" Type="worksheet" Target="worksheets/{part}"/>' for _, rid, part, _ in sheets)
    main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    with ZipFile(path, 'w') as archive:
        archive.writestr('xl/workbook.xml', f'<workbook xmlns="{main}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>{listing}</sheets></workbook>')
        archive.writestr('xl/_rels/workbook.xml.rels', f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rels}</Relationships>')
        archive.writestr('xl/styles.xml', styles or f'<styleSheet xmlns="{main}"><cellXfs><xf numFmtId="0"/></cellXfs></styleSheet>')
        archive.writestr('xl/sharedStrings.xml', f'<sst xmlns="{main}">' + ''.join(f'<si><t>{text}</t></si>' for text in strings) + '</sst>')
        for _, _, part, xml in sheets:
            archive.writestr(f'xl/worksheets/{part}', f'<worksheet xmlns="{main}"><sheetData>{xml}</sheetData></worksheet>')


class EnergyFoodPackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = prepare.extract()

    def test_primary_count_is_what_the_files_print(self):
        groups = Counter('electricity' if row['indicator_id'].startswith('electricity.') else
                         'food' if row['indicator_id'].startswith('food.') else
                         'farming' if row['indicator_id'].startswith('farming.') else
                         'supply page' if row['indicator_id'].split('.')[1] in ('supply', 'production', 'imports', 'exports') else
                         'use page' for row in self.rows)
        # One observation per series and year, from each series' pinned first year to the last year its file prints.
        spans = {indicator_id: last - first + 1 for indicator_id, (first, last) in prepare.coverage().items()}
        self.assertEqual(len(self.rows), sum(spans.values()))
        expected = Counter()
        for indicator_id, count in spans.items():
            family = indicator_id.split('.')
            expected['electricity' if family[0] == 'electricity' else 'food' if family[0] == 'food' else 'farming' if family[0] == 'farming' else
                     'supply page' if family[1] in ('supply', 'production', 'imports', 'exports') else 'use page'] += count
        self.assertEqual(groups, expected)
        prepare.validate(self.rows)

    def test_farming_spot_values(self):
        expected = [('farming.output.total', 2025, '8384.9'), ('farming.output.total', 2010, '2777.4'),
                    ('farming.harvest.wheat', 2025, '145.3'), ('farming.harvest.grapes', 2025, '348.9'),
                    ('farming.harvest.hazelnuts', 2025, '49.3'), ('farming.livestock.cattle', 2006, '1080.3'),
                    ('farming.livestock.cattle', 2025, '761.6'), ('farming.products.milk', 2025, '556.2'),
                    ('farming.products.eggs', 2025, '692.9'), ('farming.price.wheat', 2025, '0.57'),
                    ('farming.price.beef', 2025, '21.38'), ('farming.price.milk', 2025, '1.63')]
        for indicator_id, year, published in expected:
            self.assertEqual(find(self.rows, indicator_id, year)['published_value'], published, f'{indicator_id} {year}')
        units = {row['indicator_id']: row['unit'] for row in self.rows if row['indicator_id'].startswith('farming.')}
        self.assertEqual(len(units), 41)
        self.assertEqual((units['farming.output.total'], units['farming.harvest.wheat'], units['farming.livestock.poultry'],
                          units['farming.products.milk'], units['farming.products.eggs'], units['farming.price.beef'],
                          units['farming.price.milk'], units['farming.price.eggs']),
                         ('million_gel', 'thousand_tonnes', 'thousand_head', 'million_litres', 'million_pieces', 'gel_per_kg',
                          'gel_per_litre', 'gel_per_piece'))
        years = Counter(row['indicator_id'].split('.')[1] for row in self.rows if row['indicator_id'].startswith('farming.'))
        self.assertEqual(years, {'output': 64, 'harvest': 260, 'livestock': 100, 'products': 140, 'price': 144})

    def test_farming_dash_fails(self):
        with self.assertRaisesRegex(ValueError, 'not available'):
            prepare.cell_value({'kind': 's', 'value': '-'}, farming=True)
        with self.assertRaisesRegex(ValueError, 'Ellipsis'):
            prepare.cell_value({'kind': 's', 'value': '…'}, farming=True)

    def test_output_sum_fails_when_violated(self):
        current = Decimal(find(self.rows, 'farming.output.crops', 2020)['value'])
        with self.assertRaisesRegex(ValueError, 'Farm output'):
            prepare.validate(altered(self.rows, 'farming.output.crops', 2020, str(current + 1)))

    def test_meat_and_milk_sums_fail_when_violated(self):
        for indicator_id in ('farming.products.beef', 'farming.products.milk'):
            current = Decimal(find(self.rows, indicator_id, 2019)['value'])
            with self.assertRaisesRegex(ValueError, 'differs from the sum'):
                prepare.validate(altered(self.rows, indicator_id, 2019, str(current + 1)))

    def test_dairy_cows_never_exceed_cattle(self):
        cattle = find(self.rows, 'farming.livestock.cattle', 2018)['value']
        with self.assertRaisesRegex(ValueError, 'Dairy cows'):
            prepare.validate(altered(self.rows, 'farming.livestock.dairy_cows', 2018, str(Decimal(cattle) + 1)))

    def test_food_balance_production_matches(self):
        self.assertEqual(prepare.check_food_balance_production(self.rows), [('grapes', 2014)])
        current = Decimal(find(self.rows, 'farming.harvest.potatoes', 2017)['value'])
        with self.assertRaisesRegex(ValueError, 'Food balance production'):
            prepare.check_food_balance_production(altered(self.rows, 'farming.harvest.potatoes', 2017, str(current + 1)))

    def test_a_year_is_preliminary_only_where_its_file_marks_it(self):
        starred = set()
        for key in prepare.FARMING_SHEETS:
            years = prepare.farming_years(prepare.farming_sheet(key))
            starred |= {(f'geostat_farming_{key}', year) for year, mark in years.values() if mark}
        marked = {(row['source_id'], row['year']) for row in self.rows if row['value_status'] == 'preliminary'}
        self.assertEqual(marked, starred)
        # Only the farm output carries a star in the committed edition; the food balance sheets and the energy balance carry none.
        self.assertTrue(all(source.startswith('geostat_farming_general') for source, _ in marked))
        self.assertFalse([row for row in self.rows if row['indicator_id'].startswith('farming.') and row['value_status'] == 'no_flow'])

    def test_altered_cell_fails(self):
        copied = [dict(row) for row in self.rows]
        find(copied, 'electricity.imports', 2020)['value'] = '1'
        with self.assertRaisesRegex(ValueError, 'published'):
            prepare.validate(copied)
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(altered(self.rows, 'electricity.imports', 2020, '1'))
        relabelled = [dict(row) for row in self.rows]
        find(relabelled, 'electricity.imports', 2020)['source_label'] = 'Exports | Electricity (GWh)'
        with self.assertRaisesRegex(ValueError, 'source cell'):
            prepare.validate(relabelled)

    def test_missing_extra_and_duplicate_rows_fail(self):
        with self.assertRaisesRegex(ValueError, 'Coverage'):
            prepare.validate(self.rows[1:])
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            prepare.validate(self.rows + [dict(self.rows[0])])
        extra = dict(find(self.rows, 'electricity.production.hydro', 2020), indicator_id='electricity.production.wind', year=2015)
        with self.assertRaisesRegex(ValueError, 'Coverage'):
            prepare.validate(self.rows + [extra])

    def test_balance_identity_fails_when_violated(self):
        for year in prepare.balance_years():
            prepare.check_energy_balance(year)
        last = prepare.balance_years()[-1]
        sheet, columns = prepare.read_ktoe(last)
        broken = copy.deepcopy(sheet)
        broken[prepare.find_row(sheet, 'imports')][columns['natural_gas']]['value'] += Decimal('1')
        with self.assertRaisesRegex(ValueError, 'Balance identity'):
            prepare.check_energy_balance(last, broken, columns)
        for delta in ('0.45', '-0.45'):  # a coal stock change that supply does not reflect, whichever way the printed rounding leans
            broken = copy.deepcopy(sheet)
            broken[prepare.find_row(sheet, 'stock changes')][columns['coal']]['value'] += Decimal(delta)
            with self.assertRaisesRegex(ValueError, 'Balance identity'):
                prepare.check_energy_balance(last, broken, columns)

    def test_total_column_fails_when_violated(self):
        for indicator_id in ('energy.supply.coal', 'energy.imports.natural_gas', 'energy.final_fuel.electricity'):
            current = Decimal(find(self.rows, indicator_id, 2022)['value'])
            with self.assertRaisesRegex(ValueError, 'Total column'):
                prepare.validate(altered(self.rows, indicator_id, 2022, str(current + 1)))

    def test_final_sum_fails_when_violated(self):
        with self.assertRaisesRegex(ValueError, 'Final consumption'):
            prepare.validate(altered(self.rows, 'energy.final.transport', 2019, str(Decimal(find(self.rows, 'energy.final.transport', 2019)['value']) + 2)))
        with self.assertRaisesRegex(ValueError, 'Final consumption'):
            prepare.validate(altered(self.rows, 'electricity.final.households', 2019, str(Decimal(find(self.rows, 'electricity.final.households', 2019)['value']) + 2)))

    def test_electricity_production_sum(self):
        with self.assertRaisesRegex(ValueError, 'Electricity production'):
            prepare.validate(altered(self.rows, 'electricity.production.thermal', 2021, str(Decimal(find(self.rows, 'electricity.production.thermal', 2021)['value']) + 1)))
        # 2013-2015 have no wind row: it counts as 0 inside this check only, and no wind row is stored
        for year in (2013, 2014, 2015):
            total = Decimal(find(self.rows, 'electricity.production.total', year)['value'])
            parts = sum(Decimal(find(self.rows, f'electricity.production.{kind}', year)['value']) for kind in ('thermal', 'hydro'))
            self.assertLessEqual(abs(total - parts), Decimal('0.5'))

    def test_food_ratio_plausible(self):
        with self.assertRaisesRegex(ValueError, 'Self-sufficiency ratio'):
            prepare.validate(altered(self.rows, 'food.self_sufficiency.wheat', 2020, '40'))
        flows = prepare.food_flows()
        self.assertEqual(len(flows), 144)
        gap = abs(Decimal(find(self.rows, 'food.self_sufficiency.sheep_goat_meat', 2017)['value']) -
                  prepare.implied_ratio(*flows[('sheep_goat_meat', 2017)]))
        self.assertGreater(gap, 5)  # a gap this size is plausible but not explained
        self.assertLessEqual(gap, 10)

    def test_spot_values(self):
        expected = [('energy.supply.total', 2024, '5914.5'), ('energy.imports.total', 2024, '5099'),
                    ('electricity.production.total', 2024, '14234.1'), ('food.self_sufficiency.wheat', 2025, '19'),
                    ('food.self_sufficiency.sheep_goat_meat', 2018, '345')]
        for indicator_id, year, value in expected:
            self.assertEqual(find(self.rows, indicator_id, year)['value'], value, f'{indicator_id} {year}')
        self.assertEqual(find(self.rows, 'energy.imports.total', 2024)['published_value'], '5099.0')
        self.assertEqual(find(self.rows, 'energy.imports.coal', 2024)['value'], '138.69999999999999')  # the exact stored token
        self.assertEqual(find(self.rows, 'energy.imports.coal', 2024)['published_value'], '138.7')
        # Food ratios follow their own cell's number format ("0" or "General"), so 2024-2025 publish as whole numbers
        self.assertEqual(find(self.rows, 'food.self_sufficiency.wheat', 2025)['published_value'], '19')
        self.assertEqual(find(self.rows, 'food.self_sufficiency.wheat', 2023)['published_value'], '22')
        for indicator_id, year, value, published in [('food.self_sufficiency.meat', 2024, '47.1', '47'), ('food.self_sufficiency.milk', 2025, '68.400000000000006', '68'),
                                                     ('food.self_sufficiency.eggs', 2024, '96.5', '97')]:
            row = find(self.rows, indicator_id, year)
            self.assertEqual((row['value'], row['published_value'], row['source_number_format']), (value, published, '0'))

    def test_wind_starts_2016(self):
        wind = [row['year'] for row in self.rows if row['indicator_id'] == 'electricity.production.wind']
        self.assertEqual(sorted(wind), list(range(2016, prepare.balance_years()[-1] + 1)))
        for indicator in ('electricity.production.thermal', 'electricity.production.hydro'):
            self.assertEqual(min(row['year'] for row in self.rows if row['indicator_id'] == indicator), 2013)

    def test_losses_label_changes_are_kept(self):
        labels = {row['year']: row['source_label'] for row in self.rows if row['indicator_id'] == 'electricity.losses'}
        self.assertEqual({year for year, label in labels.items() if label.startswith('Distribution Losses')}, {2016, 2017, 2018})
        self.assertTrue(all(label.startswith(('Losses', 'LOSSES')) for year, label in labels.items() if year not in (2016, 2017, 2018)))

    def test_dash_is_no_flow(self):
        self.assertEqual(prepare.cell_value({'kind': 's', 'value': '-'}), ('0', 'no_flow'))
        self.assertEqual(prepare.cell_value({'kind': 's', 'value': '- '}), ('0', 'no_flow'))  # 2013-2015 workbooks add a non-breaking space
        self.assertEqual(prepare.cell_value({'kind': 'n', 'value': Decimal('138.69999999999999')}), ('138.69999999999999', 'published'))
        dashes = [row for row in self.rows if row['value_status'] == 'no_flow']
        self.assertEqual(Counter(row['value'] for row in dashes), {'0': len(dashes)})
        for row in dashes:
            self.assertIn(prepare.reread(row['source_id'], row['source_sheet'], row['source_cell'])['value'].strip('  '), '-')
        report = prepare.build(check=True)
        self.assertEqual(report['no_flow_count'], len(dashes))
        self.assertEqual(len(report['no_flow_cells']), len(dashes))

    def test_ellipsis_fails(self):
        for text in ('…', '… '):
            with self.assertRaisesRegex(ValueError, 'Ellipsis'):
                prepare.cell_value({'kind': 's', 'value': text})
        with self.assertRaisesRegex(ValueError, 'Unexpected'):
            prepare.cell_value({'kind': 's', 'value': 'n/a'})
        with self.assertRaisesRegex(ValueError, 'Unexpected'):
            prepare.cell_value(None)
        # The 2013 electricity workbook really contains an ellipsis (Non-ferrous metals); no served cell may be one
        sheet = prepare.read_named(prepare.ROOT / 'official/energy-balance-2013-electricity.xlsx', 'GWh&TJ')
        cells = [cell for row in sheet.values() for cell in row.values() if cell['kind'] == 's' and prepare.clean(cell['value']) == '…']
        self.assertTrue(cells)
        served = {(row['source_id'], row['source_cell']) for row in self.rows}
        self.assertFalse([cell for cell in cells if ('geostat_energy_balance_2013_electricity', cell['cell']) in served])

    def test_self_closing_cell(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'book.xlsx'
            rows = ('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="0"/><c r="C1"><v>7.5</v></c></row>'
                    '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>1</v></c><c r="C2" s="0"/></row>')
            workbook(path, [('GWH&amp;TJ', 'rId1', 'sheet1.xml', rows)], strings=['Production', 'Imports'])
            sheet = prepare.read_named(path, 'GWh&TJ')
        self.assertEqual({column: str(cell['value']) for column, cell in sheet[1].items()}, {'A': 'Production', 'C': '7.5'})
        self.assertEqual({column: str(cell['value']) for column, cell in sheet[2].items()}, {'A': 'Imports', 'B': '1'})
        with self.assertRaisesRegex(ValueError, 'Unexpected'):
            prepare.cell_value(sheet[1].get('B'))  # an empty cell is absent, never read as a value

    def test_sheet_order_from_rels(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'book.xlsx'
            # The workbook lists TJ first, but its relationship points at the second part; KTOE points at the first.
            workbook(path, [('TJ', 'rId2', 'sheet2.xml', '<row r="1"><c r="A1"><v>2</v></c></row>'),
                            ('KTOE', 'rId1', 'sheet1.xml', '<row r="1"><c r="A1"><v>1</v></c></row>')])
            self.assertEqual(str(prepare.read_named(path, 'ktoe')[1]['A']['value']), '1')
            self.assertEqual(str(prepare.read_named(path, 'tj')[1]['A']['value']), '2')
            with self.assertRaisesRegex(ValueError, 'sheet'):
                prepare.read_named(path, 'GWh&TJ')

    def test_real_workbooks_resolve_sheets_by_case_insensitive_name(self):
        names = {prepare.sheet_name(prepare.ROOT / f'official/energy-balance-{year}-electricity.xlsx', 'GWh&TJ') for year in prepare.balance_years()}
        self.assertEqual(names, {'GWh&TJ', 'GWH&TJ'})
        food = prepare.sheet_names(prepare.ROOT / 'official/food-balance-sheets.xlsx')
        self.assertEqual(sorted(food), sorted(prepare.FOODS.values()))

    def test_labels_are_found_by_text(self):
        sheet, columns = prepare.read_ktoe(2013)  # 2013 header says "Geothermal, solar etc." and rows sit one line higher
        self.assertEqual(prepare.find_row(sheet, 'domestic supply'), 11)
        self.assertEqual(columns['wind_solar_geothermal'], 'H')
        sheet, columns = prepare.read_ktoe(2024)
        self.assertEqual(prepare.find_row(sheet, 'domestic supply'), 12)
        first = prepare.find_row(sheet, 'residential', after='final consumption')
        self.assertEqual(first, 62)
        self.assertEqual(prepare.norm('   Mining and quarrying1'), 'mining and quarrying')
        self.assertEqual(prepare.norm('Iron and steel[1]'), 'iron and steel')
        self.assertEqual(prepare.norm('Transformation Sector - Production'), prepare.norm('Transformation Sector-Production'))
        self.assertEqual(prepare.norm('Self-sufficiency ratio,%'), prepare.norm('Self-sufficiency ratio, %'))
        with self.assertRaisesRegex(ValueError, 'row'):
            prepare.find_row(sheet, 'no such row')

    def test_committed_outputs_reproduce(self):
        prepare.build(check=True)


class YearsComeFromTheFilesTests(unittest.TestCase):
    """No year, count or edition date is in the recipe: the files and balance-years.csv say what is served."""

    @classmethod
    def setUpClass(cls):
        cls.rows = prepare.extract()

    def test_balance_years_are_the_rows_of_balance_years_csv(self):
        with open(prepare.ROOT / 'balance-years.csv', encoding='utf-8-sig', newline='') as handle:
            listed = [int(row['year']) for row in csv.DictReader(handle)]
        self.assertEqual(prepare.balance_years(), listed)
        self.assertEqual(listed, list(range(prepare.FIRST_BALANCE_YEAR, listed[-1] + 1)))
        energy = {row['year'] for row in self.rows if row['indicator_id'].startswith('energy.')}
        self.assertEqual(energy, set(listed))

    def test_each_series_runs_to_the_last_year_its_file_prints(self):
        last = {}
        for row in self.rows:
            last[row['indicator_id']] = max(last.get(row['indicator_id'], 0), row['year'])
        self.assertEqual(set(last.values()), {prepare.balance_years()[-1], prepare.food_years()[-1], *(prepare.farming_last(key) for key in prepare.FARMING_SHEETS)})
        for indicator_id, (first, final) in prepare.coverage().items():
            self.assertEqual(final, last[indicator_id], indicator_id)

    def test_balance_years_must_be_a_run_from_the_first_year(self):
        header = 'year,category_page_en,category_page_ka,aggregated_file,electricity_file\n'
        row = lambda year, page=82: (f'{year},https://www.geostat.ge/en/modules/categories/{page},https://www.geostat.ge/ka/modules/categories/{page},'
                                     f'official/energy-balance-{year}-aggregated.xlsx,official/energy-balance-{year}-electricity.xlsx\n')
        self.assertEqual([r['year'] for r in prepare.read_balance_years(header + row(2013) + row(2014, 83))], ['2013', '2014'])
        with self.assertRaisesRegex(ValueError, 'balance-years.csv.*2013'):
            prepare.read_balance_years(header + row(2014, 83))
        with self.assertRaisesRegex(ValueError, 'balance-years.csv.*2014'):
            prepare.read_balance_years(header + row(2013) + row(2015, 84))
        with self.assertRaisesRegex(ValueError, 'balance-years.csv.*category page'):
            prepare.read_balance_years(header + row(2013).replace('categories/82', 'category/82'))
        with self.assertRaisesRegex(ValueError, 'balance-years.csv.*official/energy-balance-2013-aggregated.xlsx'):
            prepare.read_balance_years(header + row(2013).replace('official/energy-balance-2013-aggregated.xlsx', 'official/other.xlsx'))

    def test_year_headings_are_plain_years_with_an_optional_star(self):
        row = {'A': {'kind': 's', 'value': 'Indicators'}, 'B': {'kind': 'n', 'value': Decimal(2025)}, 'C': {'kind': 's', 'value': '2026*'},
               'D': {'kind': 's', 'value': '2027 January-March'}, 'E': {'kind': 's', 'value': 'I 27'}, 'F': {'kind': 's', 'value': '2027 Q1'}}
        self.assertEqual(prepare._year_cells(row), {'B': (2025, False), 'C': (2026, True)})

    def test_a_year_without_a_following_part_year_run_must_be_contiguous(self):
        sheet = {5: {'A': {'kind': 's', 'value': 'Indicators'}, **{column: {'kind': 'n', 'value': Decimal(year)} for column, year in zip('BCDEF', (2014, 2015, 2017, 2018, 2019))}}}
        with self.assertRaisesRegex(ValueError, 'not a run of years.*2016'):
            prepare.food_year_run(sheet, 'Wheat')

    def test_balance_workbook_title_names_its_year(self):
        sheet = {1: {'A': {'kind': 's', 'value': 'AGGREGATED ENERGY BALANCE OF GEORGIA, 2024'}}}
        prepare.check_title(sheet, 'aggregated energy balance of georgia', 2024, 'x.xlsx')
        with self.assertRaisesRegex(ValueError, 'x.xlsx.*names 2024, not 2025'):
            prepare.check_title(sheet, 'aggregated energy balance of georgia', 2025, 'x.xlsx')
        with self.assertRaisesRegex(ValueError, 'x.xlsx.*no title'):
            prepare.check_title({1: {'A': {'kind': 's', 'value': 'Something else'}}}, 'aggregated energy balance of georgia', 2025, 'x.xlsx')

    def test_a_preliminary_note_marks_a_balance_workbook(self):
        plain = {1: {'A': {'kind': 's', 'value': 'Production'}}}
        noted = {1: {'A': {'kind': 's', 'value': 'Production'}}, 90: {'A': {'kind': 's', 'value': '* Preliminary data.'}}}
        self.assertFalse(prepare.has_preliminary_note(plain))
        self.assertTrue(prepare.has_preliminary_note(noted))
        self.assertFalse(any(row['value_status'] == 'preliminary' for row in self.rows if row['indicator_id'].startswith(('energy.', 'electricity.'))))

    def test_prose_containing_the_word_preliminary_is_not_a_note(self):
        prose = {1: {'A': {'kind': 's', 'value': 'Production'}}, 90: {'A': {'kind': 's', 'value': 'Figures for earlier years were preliminary at the time.'}}}
        self.assertFalse(prepare.has_preliminary_note(prose))
        starred = {1: {'A': {'kind': 'inlineStr', 'value': '* Provisional data. Final data follow.'}}}
        self.assertTrue(prepare.has_preliminary_note(starred))

    def test_the_wind_row_label_is_pinned_to_its_years(self):
        wind, wind_and_solar = 'wind electricity plants', 'wind and solar electricity plants'
        self.assertEqual(prepare._labels_for(prepare.WIND_LABELS, 2024), {wind})
        self.assertEqual(prepare._labels_for(prepare.WIND_LABELS, 2025), {wind_and_solar})
        self.assertEqual(prepare._labels_for(prepare.WIND_LABELS, 2016), {wind})

    def test_a_year_before_2025_carrying_the_wind_and_solar_label_stops_the_run(self):
        sheet = {3: {'A': {'kind': 's', 'value': 'Transformation sector-production'}},
                 4: {'A': {'kind': 's', 'value': 'Wind and Solar Electricity Plants'}}}
        for year, label in ((2024, 'Wind Electricity Plants'), (2025, 'Wind and Solar Electricity Plants')):
            sheet[4]['A']['value'] = label
            self.assertEqual(prepare.find_row(sheet, prepare._labels_for(prepare.WIND_LABELS, year), after='transformation sector-production'), 4)
        sheet[4]['A']['value'] = 'Wind and Solar Electricity Plants'
        with self.assertRaisesRegex(ValueError, 'Expected row'):
            prepare.find_row(sheet, prepare._labels_for(prepare.WIND_LABELS, 2024), after='transformation sector-production')
        sheet[4]['A']['value'] = 'Wind Electricity Plants'
        with self.assertRaisesRegex(ValueError, 'Expected row'):
            prepare.find_row(sheet, prepare._labels_for(prepare.WIND_LABELS, 2025), after='transformation sector-production')

    def test_a_file_that_is_not_the_one_its_archive_row_describes_stops_the_run(self):
        text, archived = prepare.archive_rows()
        path = f'{prepare.PACKAGE}/official/food-balance-sheets.xlsx'
        wrong = {**archived, path: {**archived[path], 'sha256': '0' * 64}}
        with mock.patch.object(prepare, 'archive_rows', return_value=(text, wrong)):
            with self.assertRaisesRegex(ValueError, 'food-balance-sheets.xlsx is not the file its source-archives row describes'):
                prepare.manifest()
        missing = {key: value for key, value in archived.items() if key != path}
        with mock.patch.object(prepare, 'archive_rows', return_value=(text, missing)):
            with self.assertRaisesRegex(ValueError, 'food-balance-sheets.xlsx has no source-archives row'):
                prepare.manifest()

    def test_urls_and_retrieval_dates_come_from_the_archive_rows(self):
        _, archived = prepare.archive_rows()
        for record in prepare.manifest():
            row = archived[f'{prepare.PACKAGE}/{record["local_file"]}']
            self.assertEqual((record['retrieved_at'], record['sha256'].lower(), record['bytes']), (row['retrieved_at'], row['sha256'], int(row['byte_size'])))
            self.assertTrue(record['resolved_file_url'] == row['official_url_or_archive_url'], record['source_id'])

    def test_a_year_the_food_file_has_before_the_farm_tables_is_listed_not_checked(self):
        rows = [row for row in self.rows if not (row['indicator_id'].startswith('farming.') and row['year'] == prepare.farming_last('annual_crops'))]
        pending = prepare.food_production_pending(rows)
        self.assertEqual(pending, {prepare.farming_last('annual_crops')})
        self.assertEqual(prepare.food_production_pending(self.rows), set())

    def test_the_committed_report_lists_what_it_did_not_cross_check(self):
        report = prepare.build(check=True)
        self.assertEqual(report['food_production_pending_years'], [])
        self.assertEqual(report['primary_observation_count'], len(self.rows))
        self.assertEqual(report['retrieved_at']['energy and food'], max(row['retrieved_at'] for row in prepare.manifest() if 'farming' not in row['source_id'] and 'agriculture' not in row['source_id']))


if __name__ == '__main__':
    unittest.main()
