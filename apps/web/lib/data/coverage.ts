export function inclusiveYears(startYear: number, endYear: number): number[] {
  return Array.from({ length: endYear - startYear + 1 }, (_, index) => startYear + index);
}

/**
 * The years a check compares two tables in (two workbooks, or a workbook and another topic's served file): every year either
 * carries from the later of their first years to the earlier of their last years. One table may start later or run ahead at
 * the end (Geostat updates one before the other), but no shared year, or a year inside that span that only one carries, stops.
 */
export function sharedYears(label: string, first: Iterable<number>, second: Iterable<number>): number[] {
  const [a, b] = [[...new Set(first)], [...new Set(second)]];
  const [start, end] = [Math.max(Math.min(...a), Math.min(...b)), Math.min(Math.max(...a), Math.max(...b))];
  const years = [...new Set([...a, ...b])].filter(year => year >= start && year <= end).sort((x, y) => x - y);
  const missing = years.filter(year => !a.includes(year) || !b.includes(year));
  if (years.length === 0 || missing.length > 0) {
    throw new Error(`${label}: the two tables ${years.length === 0 ? "share no year" : `differ in years they carry: ${missing.join(", ")}`}`);
  }
  return years;
}

export const APP_START_YEAR = 2004;
export const APP_END_YEAR = 2025;
export const REVENUE_START_YEAR = 2005;

export const EXPENDITURE_SOURCE_YEARS = inclusiveYears(APP_START_YEAR, APP_END_YEAR);
export const EXPENDITURE_DETAILED_YEARS = inclusiveYears(APP_START_YEAR, APP_END_YEAR);
export const EXPENDITURE_YEARS = [...EXPENDITURE_DETAILED_YEARS];

// Years with an approved budget-law plan (basis "planned"), read from the separate
// *-2026-planned.csv files beside the actuals. A year stays listed after its actuals
// arrive: actual wins in every reader, and the admin generator stops using its plan
// rows once its execution rows exist (2026-budget-plan-methodology.md section 9).
export const PLANNED_BUDGET_YEARS = [2026];

export const REVENUE_SOURCE_YEARS = inclusiveYears(REVENUE_START_YEAR, APP_END_YEAR);
// The 2004 annual report provides ten comparable consolidated revenue-and-grants
// categories but not the Form #1 increase-in-liabilities row.
export const REVENUE_PARTIAL_YEARS = [2004];
export const REVENUE_DETAILED_YEARS = inclusiveYears(2005, APP_END_YEAR);
export const REVENUE_YEARS = [...REVENUE_PARTIAL_YEARS, ...REVENUE_DETAILED_YEARS].sort((a, b) => a - b);

// Ministries (organizational) coverage. 2017-2025 is the confirmed baseline.
// 2013 is a drop-in (its workbook is the full tavi 6 actuals table).
// 2014 actuals are recovered from the 2015 workbook's col_4; 2005 is an AcadNusx
// ministry-totals year (see extractOlderMinistryYears). Group C years are extracted from
// the official annual-execution-report PDFs (see extractAnnualReportYears). 2006-2011 are
// legacy AcadNusx reports. 2004 is a reviewed ministry-total handoff from the complete annex.
export const ADMIN_SPENDING_YEARS = inclusiveYears(2004, APP_END_YEAR);

// Municipal coverage. 2015 is the first year the archived portal publishes a
// complete twelve-month functional series for the 69-unit raw package; the
// public serving layer intentionally excludes five occupied-territory municipal
// bodies and serves 64. Earlier years have no comparable source. See
// docs/data-methodology/municipal-functional-annual-2015-2025.md.
export const MUNICIPAL_START_YEAR = 2015;
export const MUNICIPAL_YEARS = inclusiveYears(MUNICIPAL_START_YEAR, APP_END_YEAR);
