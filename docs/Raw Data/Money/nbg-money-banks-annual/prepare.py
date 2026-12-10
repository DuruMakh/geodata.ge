"""Reproduce and check the annual money, loans (in total, by borrower, purpose and region), deposits, interest-rate and bank-health research package.

Uses Python's standard library only. Never downloads sources or serves product data.
The worksheet reader and CSV writer are reused from the unemployment package, as the poverty package does.
Every row and column is located by its printed label or by the date or year in column A, never by position.

    python3 prepare.py           # rebuild every generated file
    python3 prepare.py --check   # fail if a committed generated file differs from a rebuild
"""

import argparse
from collections import defaultdict
from datetime import date, timedelta
from decimal import Context, Decimal, ROUND_HALF_UP
import functools
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys


sys.dont_write_bytecode = True  # Loading the shared reader must not write caches into the other package.
ROOT = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location(
    'unemployment_prepare', ROOT.parents[1] / 'Unemployment' / 'geostat-labour-force-annual' / 'prepare.py')
_shared = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_shared)
clean, csv_bytes, read_sheet = _shared.clean, _shared.csv_bytes, _shared.read_sheet

PAGE = 'https://nbg.gov.ge/en/statistics/statistics-data'
API = 'https://nbg.gov.ge/gw/api/ct/statistics/categories/{}/data'
FILES = ('https://nbg.gov.ge/fm/%E1%83%A1%E1%83%A2%E1%83%90%E1%83%A2%E1%83%98%E1%83%A1%E1%83%A2%E1%83%98%E1%83%99%E1%83%90/')
PUBLISHER = 'National Bank of Georgia (NBG)'
XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
# (source_id, title, URL, local file, content type). The retrieval time (the download's completion time, UTC) is the archive's
# record in source-manifest.json, which the archive refresh updates together with the file.
SOURCES = [
    ('nbg_money_aggregates', 'M2.1 Money Aggregates and Monetary Ratios', FILES + 'monetary_statistics/eng/money-aggregates-and-monetary-ratioseng.xlsx', 'official/money-aggregates-and-monetary-ratioseng.xlsx', XLSX),
    ('nbg_loans_l3_5', 'L3.5 Loans, Granted by Banks (excluding interbank loans; stocks)', FILES + 'loans/eng/loans-to-the-economy-l3-5eng.xlsx', 'official/loans-to-the-economy-l3-5eng.xlsx', XLSX),
    ('nbg_deposits_d3_17', 'D3.17 Deposits by Types (stocks)', FILES + 'deposits/eng/depositsinterest-rates-d3-17eng.xlsx', 'official/depositsinterest-rates-d3-17eng.xlsx', XLSX),
    ('nbg_deposits_individuals_d3_23', 'D3.23 Deposits of individuals (stocks)', FILES + 'deposits/eng/deposits-of-individuals-d3-23eng.xlsx', 'official/deposits-of-individuals-d3-23eng.xlsx', XLSX),
    ('nbg_deposits_legal_d3_27', 'D3.27 Deposits of Legal Entities (stocks)', FILES + 'deposits/eng/deposits-of-legal-entities-d3-27eng.xlsx', 'official/deposits-of-legal-entities-d3-27eng.xlsx', XLSX),
    ('nbg_policy_rate', 'MPR Monetary Policy Rate', FILES + 'financial_markets/eng/mpireng.xlsx', 'official/mpireng.xlsx', XLSX),
    ('nbg_loan_rates_lwir', 'LWIR Interest Rates on Loans, by Quarters and Years', FILES + 'loans/eng/annual-weighted-loans-interest-rates-lwireng.xlsx', 'official/annual-weighted-loans-interest-rates-lwireng.xlsx', XLSX),
    ('nbg_deposit_rates_dwir', 'DWIR Interest Rates on Deposits, by Quarters and Years', FILES + 'deposits/eng/annual-weighted-deposit-interest-rates-dwireng.xlsx', 'official/annual-weighted-deposit-interest-rates-dwireng.xlsx', XLSX),
    ('nbg_fsi_archive', 'FSI Financial Soundness Indicators (archive, to 2023 Q2)', FILES + 'archive/fsi/fsieng-archive.xlsx', 'official/fsieng-archive.xlsx', XLSX),
    ('nbg_fsi', 'FSI Financial Soundness Indicators (current, monthly from 2022)', FILES + 'monetary_statistics/eng/fsieng.xlsx', 'official/fsieng.xlsx', XLSX),
    ('nbg_meth_monetary_statistics', 'Methodology: monetary statistics', FILES + 'monetary_statistics/eng/monetary-statistics-meth-eng.pdf', 'official/monetary-statistics-meth-eng.pdf', 'application/pdf'),
    ('nbg_meth_loans', 'Methodology: loans', FILES + 'loans/eng/loans-meth-noteseng.pdf', 'official/loans-meth-noteseng.pdf', 'application/pdf'),
    ('nbg_meth_deposits', 'Methodology: deposits', FILES + 'deposits/eng/deposits-meth-noteseng.pdf', 'official/deposits-meth-noteseng.pdf', 'application/pdf'),
    ('nbg_meth_interest_rates', 'Methodology: interest rates', FILES + 'financial_markets/eng/interest-rates-methodology-eng.pdf', 'official/interest-rates-methodology-eng.pdf', 'application/pdf'),
    ('nbg_loans_structure_l3_10_1', 'L3.10.1 Loans to the National Economy (stocks), by borrower and type of activity', FILES + 'loans/eng/loans-structure-l3-10-1eng.xlsx', 'official/loans-structure-l3-10-1eng.xlsx', XLSX),
    ('nbg_loans_purpose_lop', 'LPR Loans by Purpose (stocks), households sheet', FILES + 'loans/eng/loans-by-lopeng.xlsx', 'official/loans-by-lopeng.xlsx', XLSX),
    ('nbg_loans_regions_lreg', 'LREG Loans by Regions (stocks), lari and foreign-currency sheets', FILES + 'loans/eng/loans-by-regions-lregeng.xlsx', 'official/loans-by-regions-lregeng.xlsx', XLSX),
    ('nbg_api_category_15', 'NBG file list, category 15 (monetary statistics)', API.format(15), 'official/api-category-15.json', 'application/json'),
    ('nbg_api_category_16', 'NBG file list, category 16 (deposits)', API.format(16), 'official/api-category-16.json', 'application/json'),
    ('nbg_api_category_17', 'NBG file list, category 17 (loans)', API.format(17), 'official/api-category-17.json', 'application/json'),
    ('nbg_api_category_19', 'NBG file list, category 19 (financial markets)', API.format(19), 'official/api-category-19.json', 'application/json'),
    ('nbg_api_category_27', 'NBG file list, category 27 (archive)', API.format(27), 'official/api-category-27.json', 'application/json'),
    ('nbg_statistics_page', 'NBG statistics page (English)', PAGE, 'official/nbg-statistics-page-2026-10-11.html', 'text/html; charset=utf-8'),
]
LOAN_DETAIL_WORKBOOKS = ('nbg_loans_structure_l3_10_1', 'nbg_loans_purpose_lop', 'nbg_loans_regions_lreg')
BASE_WORKBOOKS = tuple(source_id for source_id, *_ in SOURCES if source_id not in LOAN_DETAIL_WORKBOOKS)
FILE = {source_id: local for source_id, _, _, local, _ in SOURCES}
FIELDS = ['year', 'indicator_id', 'value', 'published_value', 'unit', 'basis', 'value_status', 'source_id', 'source_sheet', 'source_cell']
BREAK_FIELDS = ['break_id', 'applies_to', 'reference_date', 'reason', 'source_note']
# Decimals shown: NBG prints every interest rate to two decimals (cell format 0.00); every other value is rounded to one.
PLACES = {indicator: 2 for indicator in ('rates.policy', 'rates.loans_total', 'rates.loans_gel', 'rates.loans_fx',
                                          'rates.deposits_total', 'rates.deposits_gel', 'rates.deposits_fx')}

MONEY = {'money.m3': 'Money Aggregates (M3)', 'money.m2': 'Money Aggregates (M2)', 'money.m1': 'Money Aggregates (M1)',
         'money.m0': 'Money Outside Banks (M0)'}
# The starred "Monetization Coefficient * (M3)" columns are averages from the beginning of the year, so they are not used.
MONETIZATION = {'money.m3_to_gdp': 'Monetization Coefficient (M3)', 'money.m2_to_gdp': 'Monetization Coefficient (M2)'}
LOANS = {'loans.total': 'Total Loans (including overdue Loans)', 'loans.gel': 'Total Loans (including overdue Loans) in national currency',
         'loans.fx': 'Total Loans (including overdue Loans) in foreign currency'}
RATE_GROUPS = {'Total': 'total', 'National currency': 'gel', 'Foreign currency': 'fx'}
ARCHIVE_SHEET = 'FSI_Deposit_Takers_eng'
# indicator: (required group text or None, row label, archive first year, archive last year)
ARCHIVE_ROWS = {
    'banks.npl_ratio': (None, "Nonperforming loans (by IMF's methodology) to total gross loans", 2003, 2021),
    'banks.roa': (None, 'Return on Assets', 2001, 2021),
    'banks.roe': (None, 'Return on Equity', 2001, 2021),
    'banks.capital_ratio': ('(Basel III)', 'Regulatory capital to risk-weighted assets', 2014, 2021),
    'banks.tier1_ratio': ('(Basel III)', 'Regulatory Tier 1 capital to risk-weighted assets', 2014, 2021)}
CURRENT_ROWS = {
    'banks.npl_ratio': 'Nonperforming loans to total gross loans', 'banks.roa': 'Return on assets', 'banks.roe': 'Return on equity',
    'banks.capital_ratio': 'Regulatory capital to risk-weighted assets', 'banks.tier1_ratio': 'Tier 1 capital to risk-weighted assets'}
FIRST_CURRENT_FSI_YEAR = 2022
# Printed headings of L3.10.1 row 4 (a heading is matched by its start, since NBG prints "Transactions in Real Estates, Researches").
INDUSTRY_LABELS = {
    'agriculture': 'Agriculture, Forestry, Fishing', 'industry': 'Industry', 'construction': 'Construction', 'trade': 'Trade',
    'hotels_restaurants': 'Hotels and Restaurants', 'transport_communications': 'Transport and Communications',
    'financial': 'Financial Intermediation', 'real_estate': 'Transactions in Real Estate', 'education': 'Education',
    'health_social': 'Health Care and Social Services', 'other_services': 'Other Services'}
# Printed labels in column A of LPR sheet HH, repeated under "In National Currency" and under "In Foreign Currency".
PURPOSE_LABELS = {
    'consumer': 'Consumer Loans', 'home': 'Mortgage loans for real estate purchase and repair', 'sme': 'Business loans for SME',
    'large_business': 'Business loans for large enterprises', 'car': 'Auto loans', 'pawn': 'Lombard Loans', 'other': 'Other Loans'}
# Printed region labels of LREG (text before the first comma, because NC prints "Adjara, Autonomous Republic of" and FC "Adjara").
REGION_LABELS = {
    'Tbilisi': 'region_tbilisi', 'Adjara': 'region_adjara', 'Guria': 'region_guria', 'Imereti': 'region_imereti',
    'Kakheti': 'region_kakheti', 'Mtskheta-Mtianeti': 'region_mtskheta_mtianeti',
    'Racha-Lechkhumi and Kvemo Svaneti': 'region_racha_lechkhumi_kvemo_svaneti',
    'Samegrelo-Zemo Svaneti': 'region_samegrelo_zemo_svaneti', 'Samtskhe-Javakheti': 'region_samtskhe_javakheti',
    'Kvemo Kartli': 'region_kvemo_kartli', 'Shida Kartli': 'region_shida_kartli'}
AREAS = ['georgia'] + list(REGION_LABELS.values())
BORROWERS = ['borrowers.total', 'borrowers.businesses', 'borrowers.households', 'borrowers.people', 'borrowers.individual_entrepreneurs']
INDUSTRIES = [f'borrowers.industry.{industry}' for industry in INDUSTRY_LABELS]
PURPOSES = [f'households.purpose.{purpose}' for purpose in PURPOSE_LABELS]
REGIONAL = [f'loans_region.{area}.{part}' for area in AREAS for part in ('total', 'gel', 'fx')]
# The first year of each indicator, as NBG first publishes it. The last year is read from the workbooks (last_year()).
FIRST_YEARS = {
    **{indicator: 1995 for indicator in MONEY}, **{indicator: 1996 for indicator in MONETIZATION},
    'loans.total': 2002, 'loans.gel': 2002, 'loans.fx': 2002, 'loans.fx_share': 2002,
    'deposits.gel': 1996, 'deposits.fx': 1996, 'deposits.total': 1996, 'deposits.fx_share': 1996,
    'deposits.individuals': 2002, 'deposits.legal_entities': 2015,
    'rates.policy': 2008,
    **{f'rates.loans_{part}': 1996 for part in RATE_GROUPS.values()},
    **{f'rates.deposits_{part}': 1996 for part in RATE_GROUPS.values()},
    'banks.npl_ratio': 2003, 'banks.roa': 2001, 'banks.roe': 2001,
    'banks.capital_ratio': 2014, 'banks.tier1_ratio': 2014,
    # Households and individual entrepreneurs are published only from December 2015; the purpose and region tables start then too.
    **{indicator: 2003 for indicator in ('borrowers.total', 'borrowers.businesses', 'borrowers.people', *INDUSTRIES)},
    **{indicator: 2015 for indicator in ('borrowers.households', 'borrowers.individual_entrepreneurs', *PURPOSES, *REGIONAL)}}
CALCULATED = ('deposits.total', 'deposits.individuals', 'deposits.legal_entities', 'loans.fx_share', 'deposits.fx_share',
              *PURPOSES, *(f'loans_region.{area}.total' for area in AREAS))
UNITS_PERCENT_UNBOUNDED = ('banks.roa', 'banks.roe')  # May be negative, as they were in 2008.
# Values NBG shows on its statistics page and in its FSI notes, as published (one decimal; two for interest rates).
ANCHORS = {('money.m3', 2025): '57680.2', ('loans.total', 2025): '72453.0', ('rates.policy', 2025): '8.00',
           ('banks.npl_ratio', 2025): '2.5', ('deposits.fx_share', 2025): '48.6', ('loans.fx_share', 2025): '41.9',
           ('borrowers.total', 2025): '69035.7', ('borrowers.households', 2025): '37355.4',
           ('loans_region.georgia.total', 2025): '71780.2', ('loans_region.georgia.gel', 2025): '41698.7',
           ('loans_region.georgia.fx', 2025): '30081.5', ('loans_region.region_tbilisi.total', 2025): '52420.1'}
TOLERANCE = Decimal('0.01')
ROUNDING = Decimal('0.5')  # The loan tables print whole thousands of lari in million GEL, so parts add up to a total within 0.5.
CALC = Context(prec=28)
BREAKS = [
    {'break_id': 'fsi_method_2022', 'applies_to': 'banks.npl_ratio;banks.roe', 'reference_date': '2022-01-01',
     'reason': "Bank-health values to 2021 come from NBG's archive FSI file (quarterly, to 2023Q2) and values from 2022 from the "
               "current FSI file, which says it follows the 2019 FSI methodology. For 2022 the two files agree on capital, Tier 1 "
               "capital and return on assets, but give different values for bad loans (1.7% in the archive, 1.5% in the current file) "
               "and return on equity (30.2% against 24.8%). No change may be computed across this point for those two measures.",
     'source_note': 'Archive FSI_Deposit_Takers_eng, 2022Q4 (Nonperforming loans by IMF\'s methodology 1.66%, Return on Equity 30.21%) '
                    'against current FSD, December 2022 (1.51%, 24.79%). Archive note: "Calculated according to IMF methodology." '
                    'Current file note: "Note: Data is calculated according to the 2019 FSI Methodology."'},
    {'break_id': 'fsi_ifrs_2023', 'applies_to': 'banks.npl_ratio;banks.roa;banks.roe;banks.capital_ratio;banks.tier1_ratio',
     'reference_date': '2023-01-01',
     'reason': 'The current FSI file says its data were reviewed from January 2023 because of the implementation of IFRS. In that file '
               'bad loans move from 1.51% in December 2022 to 3.10% in January 2023 (2.52% in December 2023). No change may be '
               'computed across this point.',
     'source_note': 'Current FSI file, sheet FSD, cell B121: "Due to the implementation of the IFRS, data has been reviewed starting '
                    'from 2023-01." Nonperforming loans to total gross loans, row 20: O20 (2022-12) 1.51%, P20 (2023-01) 3.10%.'},
    {'break_id': 'loans_activity_2014', 'applies_to': ';'.join(INDUSTRIES), 'reference_date': '2014-06-01',
     'reason': "NBG says the changes in loans by type of economic activity since June 2014, compared with the months before, result from banks "
               "updating their clients' information about the client's economic activity. Part of an industry's change from May to June 2014 "
               "is therefore a move of existing loans between industries, not new lending. No change may be computed across this point for "
               "the industries.",
     'source_note': 'L3.10.1 Total!B283: "Note: The structural changes of loans by type of economic activities since June 2014 compared '
                    'with previous months are result of updating banks\' clients\' personal information regarding their economic activity."'},
    {'break_id': 'loans_overdue_2015', 'applies_to': ';'.join([*BORROWERS, *INDUSTRIES, *PURPOSES]), 'reference_date': '2015-12-01',
     'reason': "NBG includes overdue loan amounts in these figures from 1 December 2015. From the same month the L3.10.1 file gives "
               "Households and, inside them, Individuals and Individual entrepreneurs (its Households and Individual entrepreneur cells hold "
               "'...' and '-' before then); before it gives only Individuals (people). The household and purpose series start on the new "
               "basis. No change may be computed across this point for the series that run before it.",
     'source_note': 'L3.10.1 Total!B284: "Including overdue loan amounts since December 1, 2015." '
                    'LPR HH!A27: "Including overdue loan amounts since December 1, 2015."'},
    {'break_id': 'loans_sector_2022', 'applies_to': ';'.join(['borrowers.businesses', 'borrowers.households', 'borrowers.people',
                                                              'borrowers.individual_entrepreneurs', *INDUSTRIES,
                                                              'households.purpose.sme', 'households.purpose.large_business']),
     'reference_date': '2022-09-01',
     'reason': "From September 2022 NBG sorts borrowers into sectors using the new unified register of legal entities, classifies economic "
               "activity by NACE Rev.2, and sizes businesses by the Eurostat method, which changed how business loans and loans to small and "
               "medium businesses are determined. NBG says the update did not change the total credit portfolio of legal entities. No "
               "change may be computed across this point for the series listed.",
     'source_note': 'L3.10.1 Total!B285: "*** The unified database of legal entities registered in Georgia has been developed. Consequently, '
                    'the categorization of institutional sectors has been updated from September 2022 . Also, the reports produced by National '
                    'Bank of Georgia are presented with the updated classification of economic activity NACE.Rev2 from September 2022. In '
                    'addition, the methodology developed by Eurostat for determining the size of the enterprise was introduced, which affected '
                    'the targeting of business loans. Accordingly, from September 2022, the volumes of business loans and loans granted to '
                    'small and medium businesses were determined by a new methodology. Mentioned classification update did not affect the '
                    'volume of the total credit portfolio of legal entities." LPR HH!A28 carries the same note.'},
    {'break_id': 'loans_microbanks_2025', 'applies_to': ';'.join([*BORROWERS, *INDUSTRIES, *PURPOSES, *REGIONAL]),
     'reference_date': '2025-01-01',
     'reason': 'NBG includes microbanks in all three loan tables from January 2025, so the 2025 values cover more lenders than the years '
               'before. This is a coverage change inside the series and is not adjusted. No change may be computed across this point.',
     'source_note': 'L3.10.1 Total!B286: "The data have been updated to include microbanks from January 2025." '
                    'LPR HH!A29 and LREG NC!A21 and FC!A21 carry the same sentence.'}]

NOTE_FILES = {'L3.10.1': 'nbg_loans_structure_l3_10_1', 'LPR': 'nbg_loans_purpose_lop', 'LREG': 'nbg_loans_regions_lreg'}


def cited_breaks():
    """BREAKS with each quoted note cell at the row where the note sits in the archived file.

    NBG adds a month row to L3.10.1 Total every month, so the notes under the table move down; a quote is found by its
    text in its column, and a quote that is missing or appears twice stops the build."""
    def cite(match):
        code, name, column, quote = match.group(1), match.group(2), match.group(3), match.group(5)
        rows = [n for n, cells in sheet(NOTE_FILES[code], name).items() if text(cells.get(column)) == quote]
        if len(rows) != 1:
            raise ValueError(f'{code} {name}: the note "{quote[:40]}…" is in {len(rows)} rows of column {column}')
        return f'{code} {name}!{column}{rows[0]}: "{quote}"'
    pattern = re.compile(r'(L3\.10\.1|LPR|LREG) (\w+)!([A-Z]+)(\d+): "([^"]*)"')
    return [{**entry, 'source_note': pattern.sub(cite, entry['source_note'])} for entry in BREAKS]


DISPLAY = Context(prec=15, rounding=ROUND_HALF_UP)  # Excel shows a stored double to 15 significant digits.


def published(value, places=1):
    """Round half-up from the value as Excel displays it, so 8.4499999999999993 (shown 8.45) publishes as 8.5."""
    return str(DISPLAY.create_decimal(value).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP))


def column_number(letters):
    number = 0
    for letter in letters:
        number = number * 26 + ord(letter) - 64
    return number


@functools.lru_cache(maxsize=None)
def sheet(source_id, name):
    return read_sheet(ROOT / FILE[source_id], name)


def text(cell):
    return '' if cell is None else clean(str(cell['value']))


def to_date(cell):
    if cell is None or cell['kind'] != 'n':
        return None
    return date(1899, 12, 30) + timedelta(days=int(cell['value']))


def locate(sheet_rows, row, label, left_of=None):
    """The one column whose heading in `row` reads `label`, optionally only left of a marker heading `(row, text)`."""
    limit = None
    if left_of is not None:
        marker = [c for c, cell in sheet_rows.get(left_of[0], {}).items() if text(cell).casefold() == left_of[1].casefold()]
        if len(marker) != 1:
            raise ValueError(f'Expected one {left_of[1]!r} heading, found {len(marker)}')
        limit = column_number(marker[0])
    found = [c for c, cell in sheet_rows.get(row, {}).items()
             if text(cell).casefold() == label.casefold() and (limit is None or column_number(c) < limit)]
    if len(found) != 1:
        raise ValueError(f'Expected one {label!r} heading in row {row}, found {len(found)}')
    return found[0]


def december_rows(sheet_rows):
    """Row number of each year's 31 December in a sheet whose column A holds month-end dates."""
    rows = {}
    for number, cells in sheet_rows.items():
        day = to_date(cells.get('A'))
        if day is not None and day.month == 12:
            if day.day != 31 or day.year in rows:
                raise ValueError(f'Unexpected December row {number}: {day}')
            rows[day.year] = number
    return rows


def december_columns(sheet_rows, row):
    """Column letter of each year's December in a header row of month dates (the transposed sheets).

    A heading is the 31 December date, or the first of December when the cell prints only the month and year (format `mm-yyyy`):
    NBG's HH sheet stores its January 2021 to August 2022 headings as first-of-month dates, so December 2021 is 1 December.
    Any other December date, and a second December column in one year, is an error.
    """
    columns = {}
    for column, cell in sheet_rows.get(row, {}).items():
        day = to_date(cell)
        if day is None or day.month != 12:
            continue
        prints_day = 'd' in re.sub(r'\\.', '', str(cell.get('format', ''))).lower()
        if (day.day != 31 and not (day.day == 1 and not prints_day)) or day.year in columns:
            raise ValueError(f'Unexpected December column {column}{row}: {day}')
        columns[day.year] = column
    return columns


def row_by_label(sheet_rows, label, after=None, before=None):
    """The one row whose column-A text is `label`, optionally only below row `after` and above row `before`."""
    found = [number for number, cells in sheet_rows.items()
             if text(cells.get('A')) == label and (after is None or number > after) and (before is None or number < before)]
    if len(found) != 1:
        raise ValueError(f'Expected one {label!r} row, found {len(found)}')
    return found[0]


# Month-end sheets (dates in column A), transposed sheets (dates in row 3) and year-row sheets: every workbook a year is read from.
ROW_SHEETS = (('nbg_money_aggregates', 'Monetary Ratios-eng'), ('nbg_loans_l3_5', 'Eng'),
              ('nbg_deposits_d3_17', 'NC Dep.volume&Int.rates-eng'), ('nbg_deposits_d3_17', 'FC Dep.volume&Int.rates-eng'),
              ('nbg_deposits_individuals_d3_23', 'NC Dep.of Individuals-eng'), ('nbg_deposits_individuals_d3_23', 'FC Dep.of Individuals-eng'),
              ('nbg_deposits_legal_d3_27', 'NC'), ('nbg_deposits_legal_d3_27', 'FC'), ('nbg_loans_structure_l3_10_1', 'Total'))
COLUMN_SHEETS = (('nbg_loans_purpose_lop', 'HH'), ('nbg_loans_regions_lreg', 'NC'), ('nbg_loans_regions_lreg', 'FC'))
YEAR_ROW_SHEETS = (('nbg_loan_rates_lwir', 'loans % Annual'), ('nbg_deposit_rates_dwir', 'Dep %-Annual'))


def year_rows(sheet_rows):
    """Row number of each plain-year row (column A reads e.g. 2025) of an annual interest-rate sheet."""
    return {int(text(cells['A'])): number for number, cells in sheet_rows.items()
            if 'A' in cells and re.fullmatch(r'\d{4}', text(cells['A']))}


def fsi_december_columns(sheet_rows):
    return {to_date(cell).year: column for column, cell in sheet_rows[3].items()
            if to_date(cell) and to_date(cell).month == 12 and to_date(cell).day == 31}


@functools.lru_cache(maxsize=None)
def last_year():
    """The latest year every NBG workbook has closed: a 31 December month-end (or annual row) in each of them.

    NBG updates its files on different days, so a year enters the package only once all of them hold its December;
    the policy rate in force on that 31 December follows. The archive FSI file ends in 2023 and is not consulted.
    """
    latest = {f'{source_id}:{name}': max(december_rows(sheet(source_id, name))) for source_id, name in ROW_SHEETS}
    latest.update({f'{source_id}:{name}': max(december_columns(sheet(source_id, name), 3)) for source_id, name in COLUMN_SHEETS})
    latest.update({f'{source_id}:{name}': max(year_rows(sheet(source_id, name))) for source_id, name in YEAR_ROW_SHEETS})
    latest['nbg_fsi:FSD'] = max(fsi_december_columns(sheet('nbg_fsi', 'FSD')))
    return min(latest.values())


def coverage(indicator_id):
    """(first year, last year) of an indicator: NBG's fixed first year and the package's last closed year."""
    return FIRST_YEARS[indicator_id], last_year()


def number_at(sheet_rows, row, column, what):
    cell = sheet_rows.get(row, {}).get(column)
    if cell is None or cell['kind'] != 'n':
        raise ValueError(f'Expected a number for {what}, found {None if cell is None else cell["value"]!r}')
    return cell


def observation(indicator_id, year, cell, source_id, source_sheet, unit):
    value = format(cell['value'], 'f')
    return {'year': year, 'indicator_id': indicator_id, 'value': value,
            'published_value': published(value, PLACES.get(indicator_id, 1)), 'unit': unit, 'basis': 'actual',
            'value_status': 'official', 'source_id': source_id, 'source_sheet': source_sheet, 'source_cell': cell['cell']}


def stock_series(indicator_id, source_id, sheet_name, column_of):
    """December observations of one column of a month-end sheet, over the indicator's coverage."""
    rows = sheet(source_id, sheet_name)
    column, december = column_of(rows), december_rows(rows)
    first, last = coverage(indicator_id)
    return [observation(indicator_id, year, number_at(rows, december[year], column, f'{indicator_id}:{year}'),
                        source_id, sheet_name, 'gel_million') for year in range(first, last + 1)]


def combine(operator, left, right):
    wrap = lambda part: f'({part})' if '+' in part or '/' in part else part  # noqa: E731
    return f'{wrap(left)}{operator}{wrap(right)}'


def calculated(indicator_id, year, value, source_id, unit, sheet_ref, cell_ref):
    value = value.normalize()  # drops the trailing zeros that decimal addition keeps
    return {'year': year, 'indicator_id': indicator_id, 'value': format(value, 'f'),
            'published_value': published(value, PLACES.get(indicator_id, 1)), 'unit': unit, 'basis': 'actual',
            'value_status': 'calculated', 'source_id': source_id, 'source_sheet': sheet_ref, 'source_cell': cell_ref}


def sheet_ref(operator, left, right):
    return left if left == right else combine(operator, left, right)


def add_pair(indicator_id, source_id, lari, foreign):
    """Lari plus foreign-currency amounts, year by year, as one calculated series."""
    foreign_by_year = {row['year']: row for row in foreign}
    return [calculated(indicator_id, row['year'], CALC.add(Decimal(row['value']), Decimal(foreign_by_year[row['year']]['value'])),
                       source_id, 'gel_million', sheet_ref('+', row['source_sheet'], foreign_by_year[row['year']]['source_sheet']),
                       combine('+', row['source_cell'], foreign_by_year[row['year']]['source_cell'])) for row in lari]


def share(indicator_id, source_id, foreign, total):
    total_by_year = {row['year']: row for row in total}
    rows = []
    for row in foreign:
        whole = total_by_year[row['year']]
        value = CALC.divide(CALC.multiply(Decimal(row['value']), Decimal(100)), Decimal(whole['value']))
        rows.append(calculated(indicator_id, row['year'], value, source_id, 'percent',
                               sheet_ref('/', row['source_sheet'], whole['source_sheet']),
                               combine('/', row['source_cell'], whole['source_cell'])))
    return rows


def extract_money():
    rows = []
    source_id, name = 'nbg_money_aggregates', 'Monetary Ratios-eng'
    sheet_rows = sheet(source_id, name)
    if 'Million GEL' not in text(sheet_rows[1]['A']):
        raise ValueError('Money aggregates are not in million GEL')
    for indicator_id, label in {**MONEY, **MONETIZATION}.items():
        unit = 'percent' if indicator_id in MONETIZATION else 'gel_million'
        column, december = locate(sheet_rows, 3, label), december_rows(sheet_rows)
        first, last = coverage(indicator_id)
        rows += [observation(indicator_id, year, number_at(sheet_rows, december[year], column, f'{indicator_id}:{year}'),
                             source_id, name, unit) for year in range(first, last + 1)]
    return rows


def extract_loans():
    source_id, name = 'nbg_loans_l3_5', 'Eng'

    def column_of(label):
        def find(rows):
            column = locate(rows, 3, label)
            if not any(text(rows.get(row, {}).get(column)) == 'Total' for row in (4, 5)):
                raise ValueError(f'No "Total" sub-heading under {label!r}')
            return column
        return find

    loans = {indicator_id: stock_series(indicator_id, source_id, name, column_of(label)) for indicator_id, label in LOANS.items()}
    return [row for series in loans.values() for row in series] + share('loans.fx_share', source_id, loans['loans.fx'], loans['loans.total'])


def extract_deposits():
    rows = []
    d317 = ('NC Dep.volume&Int.rates-eng', 'FC Dep.volume&Int.rates-eng')
    source_id = 'nbg_deposits_d3_17'
    for part, name in zip(('gel', 'fx'), d317):
        sheet_rows = sheet(source_id, name)
        if text(sheet_rows[3]['B']) != 'Million GEL':
            raise ValueError('Deposits are not in million GEL')
        rows += stock_series(f'deposits.{part}', source_id, name,
                             lambda r: locate(r, 4, 'Deposits, Total', left_of=(3, 'Annual Interest Rates, %')))
    by_id = defaultdict(list)
    for row in rows:
        by_id[row['indicator_id']].append(row)
    total = add_pair('deposits.total', source_id, by_id['deposits.gel'], by_id['deposits.fx'])

    source_id = 'nbg_deposits_individuals_d3_23'
    names = ('NC Dep.of Individuals-eng', 'FC Dep.of Individuals-eng')
    parts = [stock_series('deposits.individuals', source_id, name, lambda r: locate(r, 4, 'Deposits, total', left_of=(3, 'Interest Rates, %')))
             for name in names]
    individuals = add_pair('deposits.individuals', source_id, *parts)

    source_id = 'nbg_deposits_legal_d3_27'
    parts = [stock_series('deposits.legal_entities', source_id, name, lambda r: locate(r, 3, 'Total Deposits')) for name in ('NC', 'FC')]
    legal = add_pair('deposits.legal_entities', source_id, *parts)
    fx_share = share('deposits.fx_share', 'nbg_deposits_d3_17', by_id['deposits.fx'], total)
    return rows + total + individuals + legal + fx_share


def extract_policy_rate():
    source_id, name = 'nbg_policy_rate', 'MPIR-Eng'
    sheet_rows = sheet(source_id, name)
    if [text(sheet_rows[2].get(c)) for c in 'ABC'] != ['Date of Decision', 'Date of Enforcement', 'Interest Rates, %']:
        raise ValueError('Unexpected policy rate headings')
    decisions = sorted(((to_date(cells.get('B')), number) for number, cells in sheet_rows.items() if to_date(cells.get('B'))))
    if [number for _, number in decisions] != sorted(number for _, number in decisions):
        raise ValueError('Policy rate rows are not in date order')
    rows = []
    for year in range(coverage('rates.policy')[0], coverage('rates.policy')[1] + 1):
        in_force = [number for day, number in decisions if day <= date(year, 12, 31)]
        rows.append(observation('rates.policy', year, number_at(sheet_rows, in_force[-1], 'C', f'policy rate {year}'),
                                source_id, name, 'percent'))
    return rows


def extract_interest_rates():
    rows = []
    for prefix, source_id, name in (('loans', 'nbg_loan_rates_lwir', 'loans % Annual'), ('deposits', 'nbg_deposit_rates_dwir', 'Dep %-Annual')):
        sheet_rows = sheet(source_id, name)
        years = year_rows(sheet_rows)
        for label, part in RATE_GROUPS.items():
            column = locate(sheet_rows, 3, label)
            if text(sheet_rows[4][column]).casefold() != 'total':
                raise ValueError(f'No "total" sub-heading under {label!r}')
            indicator_id = f'rates.{prefix}_{part}'
            first, last = coverage(indicator_id)
            rows += [observation(indicator_id, year, number_at(sheet_rows, years[year], column, f'{indicator_id}:{year}'),
                                 source_id, name, 'percent') for year in range(first, last + 1)]
    return rows


def archive_rows(indicator_id):
    """Row of an archive indicator, found by its group heading (carried down column B) and its label in column C."""
    sheet_rows = sheet('nbg_fsi_archive', ARCHIVE_SHEET)
    group_text, label, _, _ = ARCHIVE_ROWS[indicator_id]
    group, found = '', []
    for number in sorted(sheet_rows):
        cells = sheet_rows[number]
        if 'B' in cells:
            group = text(cells['B'])
        if text(cells.get('C')) == label and (group_text is None or group_text in group):
            found.append(number)
    if len(found) != 1:
        raise ValueError(f'Expected one archive row for {indicator_id}, found {len(found)}')
    return sheet_rows, found[0]


def archive_columns(sheet_rows, pattern):
    return {int(match.group(1)): column for column, cell in sheet_rows[3].items()
            if (match := re.fullmatch(pattern, text(cell)))}


def extract_banks():
    rows = []
    archive_quarters = lambda sheet_rows: archive_columns(sheet_rows, r'(\d{4})Q4')  # noqa: E731
    for indicator_id, (_, _, first, last) in ARCHIVE_ROWS.items():
        sheet_rows, number = archive_rows(indicator_id)
        columns = archive_quarters(sheet_rows)
        rows += [observation(indicator_id, year, number_at(sheet_rows, number, columns[year], f'archive {indicator_id}:{year}'),
                             'nbg_fsi_archive', ARCHIVE_SHEET, 'percent') for year in range(first, last + 1)]
    sheet_rows = sheet('nbg_fsi', 'FSD')
    december = fsi_december_columns(sheet_rows)
    for indicator_id, label in CURRENT_ROWS.items():
        found = [number for number, cells in sheet_rows.items() if text(cells.get('B')) == label and text(cells.get('C')) == 'Percent']
        if len(found) != 1:
            raise ValueError(f'Expected one current row for {indicator_id}, found {len(found)}')
        rows += [observation(indicator_id, year, number_at(sheet_rows, found[0], december[year], f'current {indicator_id}:{year}'),
                             'nbg_fsi', 'FSD', 'percent') for year in range(FIRST_CURRENT_FSI_YEAR, last_year() + 1)]
    return rows


def fsi_overlap():
    """The archive's 2022 quarter-4 value of each bank-health measure, to compare with the current file's December 2022."""
    overlap = {}
    for indicator_id in ARCHIVE_ROWS:
        sheet_rows, number = archive_rows(indicator_id)
        cell = number_at(sheet_rows, number, archive_columns(sheet_rows, r'(\d{4})Q4')[2022], f'archive overlap {indicator_id}')
        overlap[indicator_id] = {'value': cell['value'], 'cell': cell['cell']}
    return overlap


def check_million_gel(sheet_rows):
    if 'Million GEL' not in text(sheet_rows.get(1, {}).get('A')):
        raise ValueError('Loans are not in million GEL')


def extract_borrowers():
    """L3.10.1 `Total`: loans to the economy by borrower and, for businesses, by industry, from the December rows."""
    source_id, name = 'nbg_loans_structure_l3_10_1', 'Total'
    sheet_rows = sheet(source_id, name)
    check_million_gel(sheet_rows)
    businesses = locate(sheet_rows, 4, 'total')
    if text(sheet_rows[3].get(businesses)) != 'of which by branches:':
        raise ValueError('The "total" heading is not under "of which by branches:"')
    households = locate(sheet_rows, 3, 'Households')
    columns = {'borrowers.total': locate(sheet_rows, 3, 'Total'), 'borrowers.businesses': businesses, 'borrowers.households': households,
               'borrowers.people': locate(sheet_rows, 4, 'Individuals'),
               'borrowers.individual_entrepreneurs': locate(sheet_rows, 4, 'Individual entrepreneur')}
    for industry, label in INDUSTRY_LABELS.items():
        headings = [text(cell) for cell in sheet_rows[4].values() if text(cell).startswith(label)]
        if len(headings) != 1:
            raise ValueError(f'Expected one industry heading starting {label!r}, found {len(headings)}')
        columns[f'borrowers.industry.{industry}'] = locate(sheet_rows, 4, headings[0])
    for indicator_id in ('borrowers.people', 'borrowers.individual_entrepreneurs'):
        if column_number(columns[indicator_id]) <= column_number(households):
            raise ValueError(f'{indicator_id} is not under the Households heading')
    december, rows = december_rows(sheet_rows), []
    for indicator_id, column in columns.items():
        first, last = coverage(indicator_id)
        rows += [observation(indicator_id, year, number_at(sheet_rows, december[year], column, f'{indicator_id}:{year}'),
                             source_id, name, 'gel_million') for year in range(first, last + 1)]
    return rows


def extract_purposes():
    """LPR `HH`: each household purpose as the lari cell plus the foreign-currency cell, in the same December column."""
    source_id, name = 'nbg_loans_purpose_lop', 'HH'
    sheet_rows = sheet(source_id, name)
    check_million_gel(sheet_rows)
    columns = december_columns(sheet_rows, 3)
    lari_heading = row_by_label(sheet_rows, 'In National Currency')
    foreign_heading = row_by_label(sheet_rows, 'In Foreign Currency')
    if lari_heading >= foreign_heading:
        raise ValueError('The lari block does not come before the foreign-currency block')
    rows = []
    for purpose, label in PURPOSE_LABELS.items():
        indicator_id = f'households.purpose.{purpose}'
        first, last = coverage(indicator_id)
        parts = [[observation(indicator_id, year, number_at(sheet_rows, row, columns[year], f'{indicator_id}:{year}'),
                              source_id, name, 'gel_million') for year in range(first, last + 1)]
                 for row in (row_by_label(sheet_rows, label, after=lari_heading, before=foreign_heading),
                             row_by_label(sheet_rows, label, after=foreign_heading))]
        rows += add_pair(indicator_id, source_id, *parts)
    return rows


def extract_regions():
    """LREG `NC` and `FC`: Georgia and the 11 regions in lari and in foreign currency, and their sum as the area's total."""
    source_id = 'nbg_loans_regions_lreg'
    by_area = {}
    for part, name in (('gel', 'NC'), ('fx', 'FC')):
        sheet_rows = sheet(source_id, name)
        check_million_gel(sheet_rows)
        columns = december_columns(sheet_rows, 3)
        found = defaultdict(list)
        for number, cells in sheet_rows.items():
            if number > 3 and 'A' in cells:
                found[text(cells['A']).split(',')[0]].append(number)
        wanted = {'Total': 'georgia', **REGION_LABELS}
        for label, area in wanted.items():
            if len(found[label]) != 1:
                raise ValueError(f'Expected one {label!r} row in {name}, found {len(found[label])}')
            indicator_id = f'loans_region.{area}.{part}'
            first, last = coverage(indicator_id)
            by_area.setdefault(area, {})[part] = [
                observation(indicator_id, year, number_at(sheet_rows, found[label][0], columns[year], f'{indicator_id}:{year}'),
                            source_id, name, 'gel_million') for year in range(first, last + 1)]
        # Abkhazeti has a row but no values; it is not served.
        if len(found['Abkhazeti']) != 1 or any(sheet_rows[found['Abkhazeti'][0]].get(c, {}).get('kind') == 'n' for c in columns.values()):
            raise ValueError(f'Expected one empty Abkhazeti row in {name}')
    rows = []
    for area, parts in by_area.items():
        rows += parts['gel'] + parts['fx'] + add_pair(f'loans_region.{area}.total', source_id, parts['gel'], parts['fx'])
    return rows


def extract_loans_detail():
    return extract_borrowers() + extract_purposes() + extract_regions()


def extract():
    """Every served observation: transcribed from its original cell, or calculated from transcribed cells."""
    return (extract_money() + extract_loans() + extract_deposits() + extract_policy_rate() + extract_interest_rates()
            + extract_banks() + extract_loans_detail())


def validate(rows):
    keys, by_key = set(), {}
    for row in rows:
        key = (row['indicator_id'], row['year'])
        if key in keys:
            raise ValueError(f'Duplicate observation: {key}')
        keys.add(key)
        value = Decimal(row['value'])
        if published(value, PLACES.get(row['indicator_id'], 1)) != row['published_value']:
            raise ValueError(f'Stored and published value disagree: {key}')
        if row['unit'] == 'percent' and row['indicator_id'] not in UNITS_PERCENT_UNBOUNDED and not Decimal(0) <= value <= Decimal(100):
            raise ValueError(f'Value outside its range: {key}')
        if row['unit'] == 'gel_million' and value < 0:
            raise ValueError(f'Value outside its range: {key}')
        by_key[key] = value
    last = last_year()
    expected = {(indicator, year) for indicator, first in FIRST_YEARS.items() for year in range(first, last + 1)}
    if keys != expected:
        raise ValueError(f'Coverage mismatch: {len(expected - keys)} missing, {len(keys - expected)} extra')
    v = lambda indicator, year: by_key[(indicator, year)]  # noqa: E731
    for year in range(FIRST_YEARS['deposits.total'], last + 1):
        if CALC.add(v('deposits.gel', year), v('deposits.fx', year)) != v('deposits.total', year):
            raise ValueError(f'The calculated deposit total is not lari plus foreign currency: {year}')
    for prefix in ('loans', 'deposits'):
        for year in range(FIRST_YEARS[f'{prefix}.total'], last + 1):
            if CALC.divide(CALC.multiply(v(f'{prefix}.fx', year), Decimal(100)), v(f'{prefix}.total', year)) != v(f'{prefix}.fx_share', year):
                raise ValueError(f'The calculated {prefix} share is not foreign currency over total: {year}')
            if abs(v(f'{prefix}.gel', year) + v(f'{prefix}.fx', year) - v(f'{prefix}.total', year)) > TOLERANCE:
                raise ValueError(f'{prefix} lari plus foreign currency differs from the total: {year}')
    for year in range(FIRST_YEARS['deposits.legal_entities'], last + 1):
        if abs(v('deposits.individuals', year) + v('deposits.legal_entities', year) - v('deposits.total', year)) > TOLERANCE:
            raise ValueError(f'Deposits of people plus companies differ from all deposits: {year}')
    for year in range(FIRST_YEARS['money.m3'], last + 1):
        if not v('money.m0', year) <= v('money.m1', year) <= v('money.m2', year) <= v('money.m3', year):
            raise ValueError(f'Money aggregates out of order (M0 <= M1 <= M2 <= M3): {year}')
    for year in range(FIRST_YEARS['borrowers.total'], last + 1):
        first_part = 'borrowers.people' if year <= 2014 else 'borrowers.households'
        if abs(v('borrowers.businesses', year) + v(first_part, year) - v('borrowers.total', year)) > ROUNDING:
            raise ValueError(f'Businesses plus {first_part.split(".")[1]} differ from all loans: {year}')
        if abs(sum((v(i, year) for i in INDUSTRIES), Decimal(0)) - v('borrowers.businesses', year)) > ROUNDING:
            raise ValueError(f'The industries do not add up to businesses: {year}')
    for year in range(FIRST_YEARS['borrowers.households'], last + 1):
        if abs(v('borrowers.people', year) + v('borrowers.individual_entrepreneurs', year) - v('borrowers.households', year)) > ROUNDING:
            raise ValueError(f'Households differ from people plus individual entrepreneurs: {year}')
        for area in AREAS:
            if abs(v(f'loans_region.{area}.gel', year) + v(f'loans_region.{area}.fx', year) - v(f'loans_region.{area}.total', year)) > ROUNDING:
                raise ValueError(f'Lari plus foreign currency differs from the total of {area}: {year}')
        for part in ('gel', 'fx'):
            if abs(sum((v(f'loans_region.{area}.{part}', year) for area in AREAS[1:]), Decimal(0)) - v(f'loans_region.georgia.{part}', year)) > ROUNDING:
                raise ValueError(f'The regions do not add up to Georgia ({part}): {year}')
    overlap = {i: published(o['value'], 1) for i, o in fsi_overlap().items()}
    for indicator_id, old in overlap.items():
        new = published(v(indicator_id, 2022), 1)
        same = old == new
        if same != (indicator_id not in BREAKS[0]['applies_to'].split(';')):
            raise ValueError(f'FSI 2022 overlap disagrees with the recorded break: {indicator_id} {old} against {new}')
    for (indicator_id, year), expected_value in ANCHORS.items():
        if published(v(indicator_id, year), PLACES.get(indicator_id, 1)) != expected_value:
            raise ValueError(f'The anchor value does not match NBG: {indicator_id} {year}')


def archived_retrievals():
    """Retrieval time of each source, as the archive records it (source-manifest.json, updated with the file)."""
    records = json.loads((ROOT / 'source-manifest.json').read_text(encoding='utf-8'))
    return {record['source_id']: record['retrieved_at'] for record in records}


def manifest():
    records, retrieved = [], archived_retrievals()
    for source_id, title, url, local_file, content_type in SOURCES:
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z', retrieved.get(source_id, '')):
            raise ValueError(f'No archived retrieval time for {source_id}')
        retrieved_at = retrieved[source_id]
        data = (ROOT / local_file).read_bytes()
        records.append({'source_id': source_id, 'dataset_title': title, 'publisher': PUBLISHER, 'source_page_url': PAGE,
                        'retrieved_file_url': url, 'resolved_file_url': url, 'retrieved_at': retrieved_at,
                        'local_file': local_file, 'sha256': hashlib.sha256(data).hexdigest().upper(), 'bytes': len(data),
                        'content_type': content_type})
    return records


def build(check=False):
    rows = sorted(extract(), key=lambda r: (r['indicator_id'], r['year']))
    validate(rows)
    sources = manifest()
    coverage = defaultdict(list)
    counts = defaultdict(int)
    for row in rows:
        coverage[row['indicator_id']].append(row['year'])
        counts[row['source_id']] += 1
    coverage_rows = [{'indicator_id': i, 'first_year': min(y), 'last_year': max(y), 'observations': len(y)}
                     for i, y in sorted(coverage.items())]
    report = {
        'status': 'passed', 'retrieved_at': max(s['retrieved_at'] for s in sources if s['source_id'] in BASE_WORKBOOKS)[:10],
        'scope': 'Annual research only: money aggregates, bank loans (also by borrower, industry, household purpose and region) and deposits, '
                 'interest rates and bank-health measures; no exchange rates, monthly or quarterly values, serving or published figures '
                 'beyond the reviewed cells',
        'loan_detail_workbooks_retrieved_at': max(s['retrieved_at'] for s in sources if s['source_id'] in LOAN_DETAIL_WORKBOOKS)[:10],
        'primary_observation_count': len(rows), 'observations_by_source': dict(sorted(counts.items())),
        'imputed_values': 0, 'calculated_values': sum(r['value_status'] == 'calculated' for r in rows),
        'reconciliation_failed_count': 0,
        'checks': {
            'coverage_matches_year_ranges': True, 'published_values_are_rounded_stored_values': True,
            'lari_plus_foreign_equals_total': True, 'people_plus_companies_equals_all_deposits_from_2015': True,
            'money_aggregates_in_order': True, 'percentages_within_0_100_except_roa_roe': True,
            'businesses_plus_people_or_households_equals_all_loans': True, 'people_plus_entrepreneurs_equals_households_from_2015': True,
            'industries_add_up_to_businesses': True, 'region_lari_plus_foreign_equals_total': True,
            'regions_add_up_to_georgia_in_lari_and_foreign_currency': True,
            'fsi_2022_overlap': {i: {'archive_2022q4': published(o['value'], 1), 'archive_cell': o['cell']} for i, o in fsi_overlap().items()},
            'anchor_values': {f'{i}:{y}': p for (i, y), p in ANCHORS.items()}},
        'source_checks': [{'source_id': s['source_id'], 'sha256': s['sha256'], 'bytes': s['bytes'], 'passed': True} for s in sources],
    }
    outputs = {
        'source-manifest.csv': csv_bytes(sources, list(sources[0])),
        'source-manifest.json': (json.dumps(sources, indent=2, ensure_ascii=False) + '\n').encode('utf-8'),
        'money-banks-annual.csv': csv_bytes(rows, FIELDS),
        'money-banks-series-breaks.csv': csv_bytes(cited_breaks(), BREAK_FIELDS),
        'coverage.csv': csv_bytes(coverage_rows, list(coverage_rows[0])),
        'validation-report.json': (json.dumps(report, indent=2) + '\n').encode('utf-8'),
    }
    for name, content in outputs.items():
        target = ROOT / name
        if check:
            if not target.exists() or target.read_bytes() != content:
                raise ValueError(f'Generated file is stale: {name}')
        else:
            target.write_bytes(content)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    report = build(check=parser.parse_args().check)
    print(json.dumps({'status': report['status'], 'primary_observation_count': report['primary_observation_count']}))


if __name__ == '__main__':
    main()
