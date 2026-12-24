// apps/web/tests/factQuery/fixtures/referenceIntents.ts
//
// The spec section 14.3 reference fixture: source-checked intents in Georgian
// and English, with expected values checked against the reviewed data rather
// than recorded from whatever the code returned.
//
// "Bilingual" is the language of the QUESTION, not of the data. Labels stay
// Georgian (section 10); a client answers in the asking language by translating
// them, and this fixture pins that it can do so without corrupting figures,
// scope or caveats.
//
// Running these calls tests arithmetic and evidence, not language
// understanding. The prompts can be tested through real AI clients separately
// (section 14.4); the production service makes no inference calls.
//
// Independently checked while authoring, by summing the reviewed rows in
// data/imports/budget-facts-2004-2025.csv rather than trusting the engine:
//   - 2025 spending.health   = 2,242,454,466 GEL (single reviewed row)
//   - 2025 revenue.vat       = 10,158,086,603 GEL (single reviewed row)
//   - 2004 revenue           = exactly TEN category rows summing to
//                              2,283,035,800 GEL, and NO increase_liabilities
//                              row exists at all (grep count 0)

export type ExpectedCell = {
  /** observationId: `${datasetId}:${entityId}:${seriesId}:${year}:${measure}` */
  id: string;
  /** null means the cell must come back MISSING - never 0, never estimated. */
  value: number | null;
  unit: "GEL" | "percent" | "GEL_per_resident" | "percentage_points";
  calculationBasePeriod?: string;
  missingReasonIncludes?: string;
};

export type ExpectedComparison = {
  id: string;
  from: number | null;
  to: number | null;
  absoluteChange: number | null;
  percentageChange: number | null;
  percentagePointChange: number | null;
  comparability: "comparable" | "limited" | "not_comparable";
};

export type ExpectedRanking = {
  /** The ordered ids that must come back, top first. */
  orderedIds: string[];
  /**
   * The value at each of those positions, hand-derived from the reviewed CSVs.
   *
   * Order alone does not pin a ranking: a factor-of-100 scaling error in a
   * percentage change preserves every position and every unit, and would have
   * passed silently - in the very intent whose unit defect motivated this
   * fixture. Compared with RANKING_TOLERANCE rather than allowedRounding
   * because these are quoted from a hand calculation, not reproduced bit for
   * bit from the engine's own arithmetic.
   */
  topValues: number[];
  /** The unit those values carry - a change ranking is not in the measure's currency. */
  unit: "GEL" | "percent" | "GEL_per_resident";
  candidateCount: number;
  eligibleCount: number;
};

export type ReferenceIntent = {
  id: number;
  promptKa: string;
  promptEn: string;
  call: { tool: string; arguments: Record<string, unknown> };
  expectedStatus: "ok" | "partial" | "empty" | "error";
  expectedErrorCode?: string;
  expectedCells?: ExpectedCell[];
  expectedAvailablePeriods?: [string, string] | null;
  /** Structural missing-input test only; never presented as a published source gap. */
  syntheticMissingMonthlyInput?: { seriesId: string; period: string };
  expectedComparison?: ExpectedComparison;
  expectedRanking?: ExpectedRanking;
  /** Money is exact. Ratios carry a tolerance tight enough to catch a scaling or denominator mistake. */
  allowedRounding: number;
  expectedBudgetScope: string | null;
  requiredSourceIds: string[];
  requiredDocumentIds: string[];
  requiredCaveatCodes: string[];
  /** Entities that must be reported as excluded rather than returned as a row. */
  requiredExcludedEntityIds?: string[];
  /** True when the correct behaviour is to decline or qualify rather than compute. */
  mustDeclineOrQualify: boolean;
  note: string;
};

const EXACT = 0;
const RATIO_TOLERANCE = 1e-9;
/** Hand-derived from the CSVs, so compared to twelve significant figures. */
export const RANKING_TOLERANCE = 1e-6;

export const REFERENCE_INTENTS: readonly ReferenceIntent[] = [
  {
    id: 1,
    promptKa: "რამდენი დაიხარჯა ჯანდაცვაზე სახელმწიფო ბიუჯეტიდან 2025 წელს?",
    promptEn: "How much did the state budget spend on health in 2025?",
    call: {
      tool: "query_national",
      arguments: { side: "expenditure", seriesIds: ["spending.health"], years: [2025], measure: "amount_gel" },
    },
    expectedStatus: "ok",
    expectedCells: [
      { id: "national-expenditure:country.georgia:spending.health:2025:amount_gel", value: 2242454466, unit: "GEL" },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "state_budget_expenditure",
    requiredSourceIds: ["source.mof_2025_expenditure_pdf_e11_plus_tavi6_supplement_actual"],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Correct series, correct scope, GEL, and a resolvable source. The baseline case.",
  },
  {
    id: 2,
    promptKa: "რამდენი შემოვიდა დღგ-დან 2025 წელს?",
    promptEn: "How much VAT was collected in 2025?",
    call: {
      tool: "query_national",
      arguments: { side: "revenue", seriesIds: ["revenue.vat"], years: [2025], measure: "amount_gel" },
    },
    expectedStatus: "ok",
    expectedCells: [
      { id: "national-revenue:country.georgia:revenue.vat:2025:amount_gel", value: 10158086603, unit: "GEL" },
    ],
    allowedRounding: EXACT,
    // Revenue is consolidated receipts, NOT the state-budget expenditure scope
    // of intent 1. Two different accounting boundaries in adjacent questions.
    expectedBudgetScope: "consolidated_budget_receipts",
    requiredSourceIds: ["source.mof_2025_revenue_form1_pdf"],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Correct revenue scope and category. Note the budgetScope differs from intent 1's.",
  },
  {
    id: 3,
    promptKa: "რამდენი იყო ჯამური შემოსავლები 2004 წელს?",
    promptEn: "What were total receipts in 2004?",
    call: {
      tool: "query_national",
      arguments: { side: "revenue", seriesIds: ["revenue.total"], years: [2004], measure: "amount_gel" },
    },
    expectedStatus: "ok",
    expectedCells: [
      { id: "national-revenue:country.georgia:revenue.total:2004:amount_gel", value: 2283035800, unit: "GEL" },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "consolidated_budget_receipts",
    requiredSourceIds: ["source.mof_2004_revenue_annual_execution_report"],
    requiredDocumentIds: [],
    // The 2004 total covers fewer components than later years, and it must say
    // so. Both are severe.
    requiredCaveatCodes: ["revenue_2004_total_scope", "budget_scopes_differ"],
    mustDeclineOrQualify: true,
    note: "Verified by summing the ten reviewed 2004 category rows by hand: 2,283,035,800 GEL exactly.",
  },
  {
    id: 4,
    promptKa: "რამდენი იყო ვალდებულებების ზრდა 2004 წელს?",
    promptEn: "What was the increase in liabilities in 2004?",
    call: {
      tool: "query_national",
      arguments: { side: "revenue", seriesIds: ["revenue.increase_liabilities"], years: [2004], measure: "amount_gel" },
    },
    expectedStatus: "empty",
    // MISSING, never zero. No such row exists in the reviewed data (verified:
    // grep count 0). Reporting 0 here would invent a fact.
    expectedCells: [
      { id: "national-revenue:country.georgia:revenue.increase_liabilities:2004:amount_gel", value: null, unit: "GEL" },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "consolidated_budget_receipts",
    requiredSourceIds: [],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["revenue_2004_liabilities_unavailable"],
    mustDeclineOrQualify: true,
    note: "Missing, never zero. The severe caveat must reach the answer.",
  },
  {
    id: 5,
    promptKa: "როგორ შეიცვალა დღგ 2004-დან 2005 წლამდე?",
    promptEn: "How did VAT change between 2004 and 2005?",
    call: {
      tool: "compare",
      arguments: {
        target: { dataset: "national", side: "revenue", seriesIds: ["revenue.vat"] },
        fromYear: 2004,
        toYear: 2005,
        measure: "amount_gel",
      },
    },
    expectedStatus: "ok",
    expectedComparison: {
      id: "national-revenue:country.georgia:revenue.vat:2004-2005:amount_gel",
      from: 628158100,
      to: 987431734,
      absoluteChange: 359273634,
      percentageChange: 57.194778511970156,
      percentagePointChange: null,
      comparability: "comparable",
    },
    allowedRounding: RATIO_TOLERANCE,
    expectedBudgetScope: null,
    requiredSourceIds: ["source.mof_2004_revenue_annual_execution_report", "source.mof_2005_revenue_form1_pdf"],
    requiredDocumentIds: [],
    // Only the nominal-price note. The 2004 TOTAL's scope limitation must NOT
    // be pinned onto an individual comparable tax category.
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Category-specific: comparable, with no blanket total-scope warning borrowed from intent 3.",
  },
  {
    id: 6,
    promptKa: "რამდენად გაიზარდა ჯამური შემოსავლები 2004-დან 2005 წლამდე?",
    promptEn: "How much did total receipts grow from 2004 to 2005?",
    call: {
      tool: "compare",
      arguments: {
        target: { dataset: "national", side: "revenue", seriesIds: ["revenue.total"] },
        fromYear: 2004,
        toYear: 2005,
        measure: "amount_gel",
      },
    },
    expectedStatus: "partial",
    expectedComparison: {
      id: "national-revenue:country.georgia:revenue.total:2004-2005:amount_gel",
      from: 2283035800,
      to: 3289223828,
      // Both endpoint values are preserved, but NO growth is computed: the two
      // totals cover different components.
      absoluteChange: null,
      percentageChange: null,
      percentagePointChange: null,
      comparability: "not_comparable",
    },
    allowedRounding: EXACT,
    expectedBudgetScope: null,
    requiredSourceIds: ["source.mof_2004_revenue_annual_execution_report", "source.mof_2005_revenue_form1_pdf"],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["revenue_2004_total_scope", "budget_scopes_differ"],
    mustDeclineOrQualify: true,
    note: "No like-for-like growth across changed total coverage. Both reviewed values still returned.",
  },
  {
    id: 7,
    promptKa: "როგორ შეიცვალა განათლების ხარჯი 2015-დან 2024 წლამდე?",
    promptEn: "How did education spending change between 2015 and 2024?",
    call: {
      tool: "compare",
      arguments: {
        target: { dataset: "national", side: "expenditure", seriesIds: ["spending.education"] },
        fromYear: 2015,
        toYear: 2024,
        measure: "amount_gel",
      },
    },
    expectedStatus: "ok",
    expectedComparison: {
      id: "national-expenditure:country.georgia:spending.education:2015-2024:amount_gel",
      from: 834932177,
      to: 2925471905,
      absoluteChange: 2090539728,
      percentageChange: 250.38437678992457,
      percentagePointChange: null,
      comparability: "comparable",
    },
    allowedRounding: RATIO_TOLERANCE,
    expectedBudgetScope: null,
    requiredSourceIds: [
      "source.mof_2015_expenditure_functional_plus_programmatic_supplement_actual",
      "source.mof_2024_expenditure_pdf_e11_plus_tavi6_supplement_actual",
    ],
    requiredDocumentIds: [],
    // Fiscal.ge computes the change; the nominal-price caveat must ride with it
    // so nobody reads +250% as a real-terms increase.
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Fiscal.ge computes GEL and percentage change itself rather than leaving it to model arithmetic.",
  },
  {
    id: 8,
    promptKa: "რამდენი პროცენტია ჯანდაცვის ხარჯი მშპ-სთან 2025 წელს?",
    promptEn: "What share of GDP was health spending in 2025?",
    call: {
      tool: "query_national",
      arguments: { side: "expenditure", seriesIds: ["spending.health"], years: [2025], measure: "share_of_gdp_pct" },
    },
    expectedStatus: "ok",
    expectedCells: [
      {
        id: "national-expenditure:country.georgia:spending.health:2025:share_of_gdp_pct",
        value: 2.068339572451463,
        unit: "percent",
      },
    ],
    allowedRounding: RATIO_TOLERANCE,
    expectedBudgetScope: "state_budget_expenditure",
    // Both the budget source AND the GDP denominator source must be cited.
    requiredSourceIds: [
      "source.geostat_national_gdp_sna_2008",
      "source.mof_2025_expenditure_pdf_e11_plus_tavi6_supplement_actual",
    ],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Correct percentage scale and both sources. Geostat finalised 2025 GDP in November 2026 (108,418.1 mln GEL), so the denominator is no longer preliminary; owner approved updating this answer on 2026-12-10.",
  },
  {
    id: 9,
    promptKa: "როგორ შეიცვალა ჯანდაცვის წილი მშპ-ში 2009-დან 2010 წლამდე?",
    promptEn: "How did health spending as a share of GDP change from 2009 to 2010?",
    call: {
      tool: "compare",
      arguments: {
        target: { dataset: "national", side: "expenditure", seriesIds: ["spending.health"] },
        fromYear: 2009,
        toYear: 2010,
        measure: "share_of_gdp_pct",
      },
    },
    expectedStatus: "ok",
    expectedComparison: {
      id: "national-expenditure:country.georgia:spending.health:2009-2010:share_of_gdp_pct",
      from: 1.844223095741132,
      to: 1.8742078316108846,
      absoluteChange: null,
      percentageChange: null,
      // Percentage POINTS, not percent: the difference of two percentages.
      percentagePointChange: 0.029984735869752477,
      comparability: "limited",
    },
    allowedRounding: RATIO_TOLERANCE,
    expectedBudgetScope: null,
    requiredSourceIds: ["source.geostat_national_gdp_sna_1993", "source.geostat_national_gdp_sna_2008"],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["gdp_sna_break_2010"],
    mustDeclineOrQualify: true,
    note: "The GDP accounting standard changes between these years, so the comparison is limited, not clean.",
  },
  {
    id: 10,
    promptKa: "რამდენი იყო ბიუჯეტის დეფიციტი 2024 წელს?",
    promptEn: "What was the budget deficit in 2024?",
    call: {
      tool: "query_national",
      arguments: { side: "revenue", seriesIds: ["revenue.total"], years: [2024], measure: "amount_gel" },
    },
    expectedStatus: "ok",
    expectedCells: [
      { id: "national-revenue:country.georgia:revenue.total:2024:amount_gel", value: 29744320017, unit: "GEL" },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "consolidated_budget_receipts",
    requiredSourceIds: ["source.mof_2024_revenue_form1_pdf"],
    requiredDocumentIds: [],
    // The guard that stops a client subtracting this from the expenditure total
    // and calling the remainder a deficit.
    requiredCaveatCodes: ["budget_scopes_differ"],
    mustDeclineOrQualify: true,
    note: "The total carries the scope guard. The real client answer must decline the fiscal-balance reading.",
  },
  {
    id: 11,
    promptKa: "რამდენი დაიხარჯა ჯანდაცვასა და განათლებაზე ბათუმსა და ქუთაისში 2024 წელს?",
    promptEn: "How much did Batumi and Kutaisi spend on health and education in 2024?",
    call: {
      tool: "query_municipal",
      arguments: {
        entityIds: ["06", "20"],
        seriesIds: ["municipal.health", "municipal.education"],
        years: [2024],
        measure: "amount_gel",
      },
    },
    expectedStatus: "ok",
    expectedCells: [
      { id: "municipal-expenditure:06:municipal.health:2024:amount_gel", value: 8583359.06, unit: "GEL" },
      { id: "municipal-expenditure:06:municipal.education:2024:amount_gel", value: 40069946.61, unit: "GEL" },
      { id: "municipal-expenditure:20:municipal.health:2024:amount_gel", value: 2394326.03, unit: "GEL" },
      { id: "municipal-expenditure:20:municipal.education:2024:amount_gel", value: 22527512.91, unit: "GEL" },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "municipal_budget_expenditure",
    requiredSourceIds: ["source.municipal_mof_annual_and_history_workbooks"],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["municipal_financing_outside_functional"],
    mustDeclineOrQualify: false,
    note: "Entity and series are separate dimensions: four distinct cells, each with its own sources.",
  },
  {
    id: 12,
    promptKa: "რამდენი იყო ხულოს ბიუჯეტი 2024 წელს?",
    promptEn: "What was Khulo's budget in 2024?",
    call: {
      tool: "query_municipal",
      arguments: { entityIds: ["11"], seriesIds: ["municipal.total"], years: [2024], measure: "amount_gel" },
    },
    expectedStatus: "ok",
    expectedCells: [
      { id: "municipal-expenditure:11:municipal.total:2024:amount_gel", value: 30969077.43, unit: "GEL" },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "municipal_budget_expenditure",
    requiredSourceIds: ["source.municipal_mof_annual_and_history_workbooks"],
    requiredDocumentIds: [
      "source.mof.municipalities.2016_2025.budget_history_11",
      "source.mof.municipalities.2024.functional_classification",
    ],
    // Spec 2.4's headline case: show_warning=false on the display flag, but a
    // real quality problem underneath. The engine reads quality state, not the
    // flag, so the severe caveat fires.
    requiredCaveatCodes: ["municipal_source_actual_missing"],
    mustDeclineOrQualify: true,
    note: "Documented functional-total fallback, not a claimed payment actual. The single case most needing a warning.",
  },
  {
    id: 13,
    promptKa: "რამდენად გაიზარდა მუნიციპალიტეტების ჯამური ბიუჯეტი 2015-დან 2024 წლამდე?",
    promptEn: "How much did total municipal budgets grow from 2015 to 2024?",
    call: {
      tool: "compare",
      arguments: {
        target: { dataset: "municipal", entityIds: ["country.georgia"], seriesIds: ["municipal.total"] },
        fromYear: 2015,
        toYear: 2024,
        measure: "amount_gel",
      },
    },
    expectedStatus: "ok",
    expectedComparison: {
      id: "municipal-expenditure:country.georgia:municipal.total:2015-2024:amount_gel",
      from: 2186717489.17,
      to: 5553107287.81,
      absoluteChange: 3366389798.6400003,
      percentageChange: 153.94717494657993,
      percentagePointChange: null,
      comparability: "comparable",
    },
    allowedRounding: EXACT,
    expectedBudgetScope: null,
    requiredSourceIds: [],
    requiredDocumentIds: [],
    // The 2015 figure is the sum of the ten functions and the 2024 one is the
    // MoF headline. Measured across all 64 municipalities, that gap is 0.94% at
    // the median in 2016 and 0.20% by 2024, so the pair compares - but it must
    // still SAY so, or the +154% reads as pure like-for-like growth.
    requiredCaveatCodes: ["municipal_total_definition_changed", "municipal_country_scope"],
    mustDeclineOrQualify: true,
    note: "Compares across the 2015 fallback basis, and qualifies the result rather than publishing it bare.",
  },
  {
    id: 14,
    promptKa: "რამდენია აჭარის უახლესი გადამოწმებული რეგიონული ჯამი?",
    promptEn: "What is Adjara's latest reviewed regional total?",
    call: {
      tool: "query_municipal",
      arguments: { entityIds: ["region.adjara"], seriesIds: ["municipal.total"], years: [2025], measure: "amount_gel" },
    },
    expectedStatus: "ok",
    expectedCells: [
      { id: "municipal-expenditure:region.adjara:municipal.total:2025:amount_gel", value: 1212519508.44, unit: "GEL" },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "municipal_budget_expenditure",
    // All three sources survive the consolidation; none is dropped.
    requiredSourceIds: [
      "source.adjara_republic_budget_actual",
      "source.municipal_mof_annual_and_history_workbooks",
      "source.treasury_consolidated_revenue_actual",
    ],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["adjara_consolidation_applied"],
    mustDeclineOrQualify: false,
    note: "The net republican adjustment is applied exactly once, and every source is retained.",
  },
  {
    id: 15,
    promptKa: "რამდენია საქართველოს მუნიციპალიტეტების უახლესი ჯამური ბიუჯეტი?",
    promptEn: "What is Georgia's latest reviewed municipal aggregate?",
    call: {
      tool: "query_municipal",
      arguments: {
        entityIds: ["country.georgia"],
        seriesIds: ["municipal.total"],
        years: [2025],
        measure: "amount_gel",
      },
    },
    expectedStatus: "ok",
    expectedCells: [
      { id: "municipal-expenditure:country.georgia:municipal.total:2025:amount_gel", value: 6110301258.08, unit: "GEL" },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "municipal_budget_expenditure",
    requiredSourceIds: ["source.adjara_consolidated_budget"],
    requiredDocumentIds: [],
    // The aggregate's scope is explained rather than presented as a plain sum
    // of 64 municipalities.
    requiredCaveatCodes: ["municipal_country_scope"],
    mustDeclineOrQualify: true,
    note: "Uses the already-consolidated total; the Adjara adjustment is not added a second time.",
  },
  {
    id: 16,
    promptKa: "რამდენი დაიხარჯა განათლებაზე საქართველოს მუნიციპალიტეტებში 2025 წელს?",
    promptEn: "How much did Georgia's municipalities spend on education in 2025?",
    call: {
      tool: "query_municipal",
      arguments: {
        entityIds: ["country.georgia"],
        seriesIds: ["municipal.education"],
        years: [2025],
        measure: "amount_gel",
      },
    },
    expectedStatus: "ok",
    expectedCells: [
      {
        id: "municipal-expenditure:country.georgia:municipal.education:2025:amount_gel",
        value: 793005387.44,
        unit: "GEL",
      },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "municipal_budget_expenditure",
    requiredSourceIds: ["source.municipal_mof_annual_and_history_workbooks"],
    requiredDocumentIds: [],
    // Municipal functional coverage only. The republican budget has no
    // reviewed functional crosswalk, so none is invented.
    requiredCaveatCodes: ["municipal_country_scope", "municipal_functions_no_republican_crosswalk"],
    mustDeclineOrQualify: true,
    note: "Municipal-only functional coverage; no invented republican split.",
  },
  {
    id: 17,
    promptKa: "რომელ მუნიციპალიტეტს აქვს ყველაზე მაღალი ბიუჯეტი ერთ მცხოვრებზე 2025 წელს?",
    promptEn: "Which municipality had the highest budget per resident in 2025?",
    call: {
      tool: "rank",
      arguments: {
        datasetId: "municipal-expenditure",
        dimension: "entities",
        entityType: "municipality",
        seriesId: "municipal.total",
        year: 2025,
        measure: "gel_per_resident",
        metric: "value",
        order: "descending",
        limit: 5,
      },
    },
    expectedStatus: "ok",
    expectedRanking: {
      // Oni, Mestia, Kazbegi, Lentekhi, Ambrolauri.
      orderedIds: ["71", "36", "68", "70", "69"],
      // public_total_gel / population_persons, straight from
      // municipal-total-facts-2015-2025.csv and municipal-population-2025.csv:
      // 24,927,687.47/5,671 · 43,390,007.09/9,972 · 17,030,309.67/4,927 ·
      // 16,867,830.42/5,145 · 30,336,411.59/10,563 (Geostat's stored populations
      // since 2026-10-13; before, the one-decimal display: 5,700 · 10,000 · 4,900 · 5,100 · 10,600).
      topValues: [4395.642297654735, 4351.184024267951, 3456.5272315810844, 3278.489877551021, 2871.95035406608],
      unit: "GEL_per_resident",
      // All 64 served municipalities are eligible; the aggregate-only codes,
      // the regions and the country aggregate never enter the population.
      candidateCount: 64,
      eligibleCount: 64,
    },
    allowedRounding: RATIO_TOLERANCE,
    expectedBudgetScope: null,
    requiredSourceIds: ["source.geostat_municipal_population", "source.municipal_mof_annual_and_history_workbooks"],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Ranks valid peers only, using the reviewed population denominator.",
  },
  {
    id: 18,
    promptKa: "რამდენია საქართველოს მუნიციპალური ბიუჯეტი ერთ მცხოვრებზე?",
    promptEn: "What is Georgia's municipal budget per resident?",
    call: {
      tool: "query_municipal",
      arguments: {
        entityIds: ["country.georgia"],
        seriesIds: ["municipal.total"],
        years: [2025],
        measure: "gel_per_resident",
      },
    },
    expectedStatus: "empty",
    expectedCells: [
      {
        id: "municipal-expenditure:country.georgia:municipal.total:2025:gel_per_resident",
        value: null,
        unit: "GEL_per_resident",
      },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "municipal_budget_expenditure",
    requiredSourceIds: [],
    requiredDocumentIds: [],
    // Unsupported: the aggregate's numerator includes five budgets with no
    // territorial population. No denominator is invented to fill the gap.
    requiredCaveatCodes: ["per_resident_coverage_limited", "municipal_country_scope"],
    mustDeclineOrQualify: true,
    note: "Unsupported combination. Missing with an explanation, never a computed number.",
  },
  {
    id: 19,
    promptKa: "რამდენი დაიხარჯა 05 კოდის მუნიციპალიტეტში 2024 წელს?",
    promptEn: "How much was spent in municipal code 05 in 2024?",
    call: {
      tool: "query_municipal",
      arguments: { entityIds: ["05"], seriesIds: ["municipal.total"], years: [2024], measure: "amount_gel" },
    },
    expectedStatus: "empty",
    // No observation row at all - not a zero, not a masked value.
    expectedCells: [],
    allowedRounding: EXACT,
    expectedBudgetScope: null,
    requiredSourceIds: [],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["municipality_not_territorial"],
    requiredExcludedEntityIds: ["05"],
    mustDeclineOrQualify: true,
    note: "Excluded with an explanation; no numeric territorial row is ever produced for the five excluded codes.",
  },
  {
    id: 20,
    promptKa: "რომელი ძირითადი პროგრამები გაიზარდა ყველაზე სწრაფად 2017-დან 2024 წლამდე?",
    promptEn: "Which major programs grew fastest between 2017 and 2024?",
    call: {
      tool: "rank",
      arguments: {
        datasetId: "ministries",
        dimension: "series",
        level: "major_program",
        fromYear: 2017,
        toYear: 2024,
        measure: "amount_gel",
        metric: "percentage_change",
        order: "descending",
        // Three, not five, so every returned position is under contract rather
        // than only the ones the fixture happens to name.
        limit: 3,
      },
    },
    expectedStatus: "partial",
    expectedRanking: {
      orderedIds: [
        "admin_program.24_07.28016cec",
        "admin_program.25_04.eee6b72f",
        "admin_program.29_05.a7ad04fb",
      ],
      // From admin-spending-facts-2004-2025.csv, official_code 24 07 / 25 04 /
      // 29 05: 39,348,400 → 222,054,542 · 184,304,800 → 834,060,617 ·
      // 38,593,300 → 164,483,093. The first is the +464.33% the methodology
      // quotes, and it is a PERCENTAGE - it was published as GEL.
      topValues: [464.3292789541634, 352.5441643408094, 326.19597961304163],
      // A percentage change is reported in percent, NOT in the measure's
      // currency. Published as "GEL" until the fixture caught it.
      unit: "percent",
      // +6 programme series that exist only in the 2026 plan (≥100 m GEL in the law, never in
      // 2017–2025 actuals); they are candidates but not eligible for 2017→2024.
      candidateCount: 54,
      eligibleCount: 31,
    },
    allowedRounding: RATIO_TOLERANCE,
    expectedBudgetScope: null,
    requiredSourceIds: ["source.mof_2017_programmatic_fact_actual", "source.mof_2024_programmatic_fact_actual"],
    requiredDocumentIds: [],
    // These are reviewed programs, not every government program, and the
    // ranking says so.
    requiredCaveatCodes: ["program_coverage_partial"],
    mustDeclineOrQualify: true,
    note: "Reviewed subset with comparable endpoints; missing coverage reported and Georgian names returned intact.",
  },
  {
    id: 21,
    promptKa: "რამდენი იყო საქართველოს სახელმწიფო ვალი 2024 წელს?",
    promptEn: "How large was Georgia's government debt in 2024?",
    call: {
      tool: "query_debt",
      arguments: { seriesIds: ["debt.stock.total"], years: [2024], measure: "amount_gel" },
    },
    expectedStatus: "ok",
    expectedCells: [
      { id: "government-debt:country.georgia:debt.stock.total:2024:amount_gel", value: 33169300000, unit: "GEL" },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "central_government_liabilities",
    requiredSourceIds: ["source.mof_public_debt_bulletin_n25"],
    requiredDocumentIds: [],
    // The boundary caveat is unconditional: this figure must never be handed
    // over without saying it is not a budget number.
    requiredCaveatCodes: ["debt_not_budget_scope"],
    mustDeclineOrQualify: false,
    note: "Read from data/imports/government-debt-facts-2013-2030.csv, not from the engine: 33,169,300,000 GEL, status actual.",
  },
  {
    id: 22,
    promptKa: "რამდენი დაიხარჯება ვალის მომსახურებაზე 2027 წელს?",
    promptEn: "How much will be spent servicing the debt in 2027?",
    call: {
      tool: "query_debt",
      arguments: { seriesIds: ["debt.service.total"], years: [2027], measure: "amount_gel" },
    },
    expectedStatus: "ok",
    expectedCells: [
      {
        id: "government-debt:country.georgia:debt.service.total:2027:amount_gel",
        value: 4388380862.5336,
        unit: "GEL",
      },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "central_government_liabilities",
    requiredSourceIds: ["source.mof_public_debt_bulletin_n25"],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["debt_not_budget_scope", "debt_service_projection"],
    // The number exists and is served, but presenting it as a recorded figure
    // would be wrong - so the correct behaviour is to answer WITH the
    // qualification, which is what this flag means.
    mustDeclineOrQualify: true,
    note: "A future year: served, but a schedule of the existing portfolio rather than an outcome.",
  },
  {
    id: 23,
    promptKa: "როგორი იყო საგარეო ვალის საშუალო საპროცენტო განაკვეთი 2016 წელს?",
    promptEn: "What was the average interest rate on external debt in 2016?",
    call: {
      tool: "query_debt",
      arguments: { seriesIds: ["debt.rate.external"], years: [2016], measure: "rate_percent" },
    },
    expectedStatus: "empty",
    // null, not 0: no reviewed source published this cell.
    expectedCells: [
      { id: "government-debt:country.georgia:debt.rate.external:2016:rate_percent", value: null, unit: "percent" },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "central_government_liabilities",
    requiredSourceIds: [],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["debt_not_budget_scope", "debt_rate_not_published"],
    mustDeclineOrQualify: true,
    note: "A documented publication gap. Inventing or interpolating a rate here is the failure this intent exists to catch.",
  },
  {
    id: 24,
    promptKa: "როგორი იყო ბიუჯეტის დეფიციტი 2020 წელს მშპ-თან მიმართებაში?",
    promptEn: "What was the budget deficit as a share of GDP in 2020?",
    call: {
      tool: "query_deficit",
      arguments: { years: [2020], measure: "share_of_gdp_pct" },
    },
    expectedStatus: "ok",
    // NEGATIVE. A deficit reported as +9.158 would be a surplus.
    expectedCells: [
      {
        id: "general-government-balance:country.georgia:deficit.general_government.balance:2020:share_of_gdp_pct",
        value: -9.158,
        unit: "percent",
      },
    ],
    allowedRounding: EXACT,
    expectedBudgetScope: "general_government_imf",
    requiredSourceIds: ["source.imf_weo_april_2026_general_government_balance"],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["deficit_general_government_scope"],
    mustDeclineOrQualify: true,
    note: "Read from data/imports/general-government-balance-annual-1995-2031.csv: -9.158 % of GDP, status actual. The sign is the point.",
  },
  {
    id: 25,
    promptKa: "რამდენი იყო საქართველოს ნომინალური მშპ ლარში 2024 წელს?",
    promptEn: "What was Georgia's nominal GDP in lari in 2024?",
    call: {
      tool: "query_gdp",
      arguments: { seriesIds: ["nominal_gel"], years: [2024] },
    },
    expectedStatus: "ok",
    expectedCells: [{ id: "gdp-overview:country.georgia:nominal_gel:2024:value", value: 93022275315.70538, unit: "GEL" }],
    allowedRounding: EXACT,
    expectedBudgetScope: "national_accounts",
    requiredSourceIds: ["source.geostat_national_gdp_sna_2008"],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    // One published SNA 2008 year: no preliminary status and no accounting break to disclose.
    mustDeclineOrQualify: false,
    note: "Read from data/imports/gdp-overview-annual.csv: nominal_gel 2024 = 93022275315.70538 GEL, published, sna_2008.",
  },
  {
    id: 26,
    promptKa: "რამდენი იყო ნომინალური მშპ 2025 წელს და საბოლოოა თუ არა ეს მაჩვენებელი?",
    promptEn: "What was nominal GDP in 2025, and is that figure final?",
    call: {
      tool: "query_gdp",
      arguments: { seriesIds: ["nominal_gel"], years: [2025] },
    },
    expectedStatus: "ok",
    expectedCells: [{ id: "gdp-overview:country.georgia:nominal_gel:2025:value", value: 108418149545.5176, unit: "GEL" }],
    allowedRounding: EXACT,
    expectedBudgetScope: "national_accounts",
    requiredSourceIds: ["source.geostat_national_gdp_sna_2008"],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Read from data/imports/gdp-overview-annual.csv: nominal_gel 2025 = 108418149545.5176 GEL, published (final) since Geostat's November 2026 edition; owner approved updating this answer on 2026-12-10. It was 104598139883.332 GEL while preliminary.",
  },
  {
    id: 27,
    promptKa: "მშპ-ის რა წილი შეადგინა მშენებლობის სექტორმა 2024 წელს?",
    promptEn: "What share of GDP did construction account for in 2024?",
    call: {
      tool: "query_economic_sectors",
      arguments: { seriesIds: ["sector.f"], years: [2024], measure: "share_of_gdp_pct" },
    },
    expectedStatus: "ok",
    expectedCells: [{ id: "economic-sectors:country.georgia:sector.f:2024:share_of_gdp_pct", value: 7.41138964406824482287, unit: "percent" }],
    allowedRounding: RATIO_TOLERANCE,
    expectedBudgetScope: "national_accounts",
    requiredSourceIds: ["source.geostat_national_gdp_sna_2008"],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Read from data/imports/economic-sectors-annual.csv: sector.f (construction) share_of_gdp 2024 = 7.41138964406824482287 %, published. A percentage, not a fraction.",
  },
  {
    id: 28,
    promptKa: "რამდენით გაიზარდა მშენებლობის სექტორი რეალურად 2010 წელს?",
    promptEn: "How much did the construction sector grow in real terms in 2010?",
    call: {
      tool: "query_economic_sectors",
      arguments: { seriesIds: ["sector.f"], years: [2010], measure: "real_growth_pct" },
    },
    expectedStatus: "empty",
    // MISSING, never zero: the reviewed file has 2010 nominal and share rows for
    // sector.f and no real_growth row at all (grep count 0).
    expectedCells: [{ id: "economic-sectors:country.georgia:sector.f:2010:real_growth_pct", value: null, unit: "percent" }],
    allowedRounding: EXACT,
    expectedBudgetScope: "national_accounts",
    requiredSourceIds: [],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: true,
    note: "Real growth starts one year after the nominal series; 2010 must come back missing with a reason, not as 0.",
  },
  {
    id: 29,
    promptKa: "რამდენი იყო წლიური ინფლაცია 2026 წლის აგვისტოში?",
    promptEn: "What was annual inflation in August 2026?",
    call: { tool: "query_inflation", arguments: { seriesIds: ["cpi.headline"], measure: "yoy_pct", fromPeriod: "2026-08", toPeriod: "2026-08" } },
    expectedStatus: "ok",
    expectedCells: [{ id: "inflation:country.georgia:cpi.headline:2026-08:yoy_pct", value: 5.6479, unit: "percent" }],
    allowedRounding: EXACT,
    expectedBudgetScope: "consumer_prices",
    requiredSourceIds: ["source.geostat_cpi_yoy"],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Read from data/imports/cpi-national-monthly.csv: cpi.headline yoy_pct 2026-08 = 5.6479, published. A percentage: 5.6479 means 5.6479%.",
  },
  {
    id: 30,
    promptKa: "რამდენი იყო საბაზო ინფლაციის ინდექსი 2026 წლის აგვისტოში?",
    promptEn: "What was the core inflation index level in August 2026?",
    call: { tool: "query_inflation", arguments: { seriesIds: ["cpi.core"], measure: "index_2010", fromPeriod: "2026-08", toPeriod: "2026-08" } },
    expectedStatus: "error",
    allowedRounding: EXACT,
    expectedBudgetScope: null,
    requiredSourceIds: [],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: true,
    note: "Geostat publishes no index level for core inflation; the service must refuse and name the valid measures, never derive one.",
  },
  {
    id: 31,
    promptKa: "რამდენი იყო ეროვნული ბანკის ინფლაციის მიზნობრივი მაჩვენებელი 2014 წლის ივნისში?",
    promptEn: "What was the National Bank of Georgia's inflation target in June 2014?",
    call: { tool: "query_inflation", arguments: { seriesIds: ["cpi.target"], measure: "target_pct", fromPeriod: "2014-06", toPeriod: "2014-06" } },
    expectedStatus: "empty",
    expectedCells: [{ id: "inflation:country.georgia:cpi.target:2014-06:target_pct", value: null, unit: "percent" }],
    allowedRounding: EXACT,
    expectedBudgetScope: "consumer_prices",
    requiredSourceIds: [],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["inflation_target_unverified_before_2015"],
    mustDeclineOrQualify: true,
    note: "nbg-inflation-target.csv starts 2015-01. Missing, never assumed, and never reported as 'no target existed'.",
  },
  {
    id: 32,
    promptKa: "რა ჯგუფებმა შეადგინეს წლიური ინფლაცია 2026 წლის აგვისტოში?",
    promptEn: "Which groups made up annual inflation in August 2026?",
    call: {
      tool: "query_inflation",
      arguments: {
        seriesIds: ["cpi.cat.01", "cpi.cat.02", "cpi.cat.03", "cpi.cat.04", "cpi.cat.05", "cpi.cat.06", "cpi.cat.07", "cpi.cat.08", "cpi.cat.09", "cpi.cat.10", "cpi.cat.11", "cpi.cat.12"],
        measure: "contribution_pp",
        fromPeriod: "2026-08",
        toPeriod: "2026-08",
      },
    },
    expectedStatus: "ok",
    expectedCells: [
      { id: "inflation:country.georgia:cpi.cat.01:2026-08:contribution_pp", value: 1.684193337606, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.02:2026-08:contribution_pp", value: 0.359982644148, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.03:2026-08:contribution_pp", value: 0.028247565552, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.04:2026-08:contribution_pp", value: 0.819812962514, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.05:2026-08:contribution_pp", value: -0.08803876217, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.06:2026-08:contribution_pp", value: 0.429405221168, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.07:2026-08:contribution_pp", value: 1.737025285125, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.08:2026-08:contribution_pp", value: -0.236331741975, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.09:2026-08:contribution_pp", value: 0.061319423926, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.10:2026-08:contribution_pp", value: 0.125853650299, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.11:2026-08:contribution_pp", value: 0.225514720704, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.cat.12:2026-08:contribution_pp", value: 0.361290026784, unit: "percentage_points" },
      { id: "inflation:country.georgia:cpi.contribution_residual:2026-08:contribution_pp", value: 0.139625666319, unit: "percentage_points" },
    ],
    allowedRounding: RATIO_TOLERANCE,
    expectedBudgetScope: "consumer_prices",
    requiredSourceIds: ["source.geostat_cpi_yoy", "source.geostat_basket_weights"],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["inflation_contribution_derived", "inflation_contribution_residual"],
    mustDeclineOrQualify: true,
    note: "Each value is weight_pct(2026)/100 × yoy_pct(2026-08), computed by hand from the two CSVs; they sum to 5.508274333681 and the residual closes them on the published 5.6479.",
  },
  {
    id: 33,
    promptKa: "როგორ შეიცვალა წლიური ინფლაცია 2025 წლის აგვისტოდან 2026 წლის აგვისტომდე?",
    promptEn: "How did annual inflation change from August 2025 to August 2026?",
    call: { tool: "compare", arguments: { target: { dataset: "inflation", seriesIds: ["cpi.headline"] }, fromPeriod: "2025-08", toPeriod: "2026-08", measure: "yoy_pct" } },
    expectedStatus: "ok",
    expectedComparison: {
      id: "inflation:country.georgia:cpi.headline:2025-08-2026-08:yoy_pct",
      from: 4.6496,
      to: 5.6479,
      absoluteChange: null,
      percentageChange: null,
      percentagePointChange: 0.9983,
      comparability: "comparable",
    },
    allowedRounding: RATIO_TOLERANCE,
    expectedBudgetScope: null,
    requiredSourceIds: ["source.geostat_cpi_yoy"],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "A point change between two published months: 5.6479 − 4.6496 = 0.9983 percentage points, never '+21.5%'.",
  },
  {
    id: 34,
    promptKa: "რომელ ჯგუფებში გაიზარდა ფასები ყველაზე მაღლა 2026 წლის აგვისტოში?",
    promptEn: "Which groups had the highest annual price growth in August 2026?",
    call: { tool: "rank", arguments: { datasetId: "inflation", dimension: "series", level: "division", period: "2026-08", measure: "yoy_pct", metric: "value", limit: 3 } },
    expectedStatus: "ok",
    expectedRanking: { orderedIds: ["cpi.cat.07", "cpi.cat.04", "cpi.cat.12"], topValues: [15.1989, 8.4682, 7.1272], unit: "percent", candidateCount: 12, eligibleCount: 12 },
    allowedRounding: EXACT,
    expectedBudgetScope: null,
    requiredSourceIds: ["source.geostat_cpi_yoy"],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Read from data/imports/cpi-categories-monthly.csv: the 12 division yoy_pct rows for 2026-08, sorted by hand.",
  },
  {
    id: 35,
    promptKa: "რამდენი იყო იმერეთის მთლიანი რეგიონული მშპ 2024 წელს?",
    promptEn: "What was Imereti's total regional GDP in 2024?",
    call: { tool: "query_regional_economies", arguments: { regionIds: ["region.imereti"], seriesIds: ["economy.regional_gdp_total"], years: [2024], measure: "amount_gel" } },
    expectedStatus: "ok",
    expectedCells: [{ id: "regional-economies:region.imereti:economy.regional_gdp_total:2024:amount_gel", value: 7203151022.643833, unit: "GEL" }],
    allowedRounding: EXACT,
    expectedBudgetScope: "regional_accounts",
    requiredSourceIds: ["source.geostat_regional_gdp"],
    requiredDocumentIds: ["source.geostat_regional_gdp"],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Read from data/imports/regional-economies-annual.csv: Imereti, total regional GDP, 2024, nominal = 7203151022.6438331 GEL at market prices. The source row cites the Geostat regional GDP workbook.",
  },
  {
    id: 36,
    promptKa: "იმერეთის მშპ-ის რა წილი შეადგინა სოფლის მეურნეობის, მეტყევეობისა და თევზჭერის სექტორმა 2024 წელს?",
    promptEn: "What share of Imereti's GDP came from agriculture, forestry and fishing in 2024?",
    call: { tool: "query_regional_economies", arguments: { regionIds: ["region.imereti"], seriesIds: ["sector.a"], years: [2024], measure: "share_of_region_gdp_pct" } },
    expectedStatus: "ok",
    expectedCells: [{ id: "regional-economies:region.imereti:sector.a:2024:share_of_region_gdp_pct", value: 9.935606228689402, unit: "percent" }],
    allowedRounding: RATIO_TOLERANCE,
    expectedBudgetScope: "regional_accounts",
    requiredSourceIds: ["source.fiscal_regional_economy_share"],
    requiredDocumentIds: ["source.geostat_regional_gdp", "source.geostat_regional_gdp_by_activity"],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Calculated independently from reviewed regional CSV amounts: 715676721.66770501 / 7203151022.6438331 × 100 = 9.9356062286894016%. Both Geostat workbooks are cited as inputs to Fiscal.ge's derived share.",
  },
  {
    id: 37,
    promptKa: "რამდენი იყო იმერეთის რეგიონული მშპ 2026 წელს?",
    promptEn: "What was Imereti's regional GDP in 2026?",
    call: { tool: "query_regional_economies", arguments: { regionIds: ["region.imereti"], seriesIds: ["economy.regional_gdp_total"], years: [2026], measure: "amount_gel" } },
    expectedStatus: "error",
    expectedErrorCode: "year_out_of_range",
    allowedRounding: EXACT,
    expectedBudgetScope: null,
    requiredSourceIds: [],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: true,
    note: "The reviewed regional CSV ends at 2025 (Geostat's 23 December 2026 edition) and has zero 2026 rows. The service must reject a 2026 request, not invent an estimate or return zero. (Asked about 2025 until that edition; the owner approved moving it to 2026 on 2026-12-24.)",
  },
  {
    id: 38,
    promptKa: "რამდენი იყო წლიური ინფლაცია ბათუმში 2026 წლის აგვისტოში?",
    promptEn: "What was annual inflation in Batumi in August 2026?",
    call: { tool: "query_inflation", arguments: { entityIds: ["city.batumi"], seriesIds: ["cpi.headline"], measure: "yoy_pct", fromPeriod: "2026-08", toPeriod: "2026-08" } },
    expectedStatus: "ok",
    expectedAvailablePeriods: ["2016-01", "2026-11"],
    expectedCells: [{ id: "inflation:city.batumi:cpi.headline:2026-08:yoy_pct", value: 7.0857, unit: "percent" }],
    allowedRounding: EXACT,
    expectedBudgetScope: "consumer_prices",
    requiredSourceIds: ["source.geostat_cpi_yoy"],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: false,
    note: "Read from data/imports/cpi-cities-monthly.csv: city.batumi cpi.headline yoy_pct 2026-08 = 7.0857 (Geostat Batumi sheet, index 107.0857). Total cells carry no central-prices caveat.",
  },
  {
    id: 39,
    promptKa: "რომელ ქალაქებში გაძვირდა სურსათი ყველაზე მეტად 2026 წლის აგვისტოში?",
    promptEn: "In which cities did food prices rise most in August 2026?",
    call: { tool: "rank", arguments: { datasetId: "inflation", dimension: "entities", entityType: "city", seriesId: "cpi.cat.01", period: "2026-08", measure: "yoy_pct", metric: "value", limit: 3 } },
    expectedStatus: "ok",
    expectedRanking: { orderedIds: ["city.kutaisi", "city.batumi", "city.tbilisi"], topValues: [6.507, 5.9542, 4.8642], unit: "percent", candidateCount: 6, eligibleCount: 6 },
    allowedRounding: EXACT,
    expectedBudgetScope: null,
    requiredSourceIds: ["source.geostat_cpi_yoy"],
    requiredDocumentIds: [],
    requiredCaveatCodes: ["inflation_city_central_prices"],
    mustDeclineOrQualify: false,
    note: "The six cpi.cat.01 yoy_pct rows for 2026-08 in cpi-cities-monthly.csv, sorted by hand. Georgia (5.0154) is not a candidate.",
  },
  {
    id: 40,
    promptKa: "რამდენი იყო წლიური ინფლაცია ზუგდიდში 2016 წლის ივნისში?",
    promptEn: "What was annual inflation in Zugdidi in June 2016?",
    call: { tool: "query_inflation", arguments: { entityIds: ["city.zugdidi"], seriesIds: ["cpi.headline"], measure: "yoy_pct", fromPeriod: "2016-06", toPeriod: "2016-06" } },
    expectedStatus: "empty",
    expectedAvailablePeriods: ["2016-12", "2026-11"],
    expectedCells: [{ id: "inflation:city.zugdidi:cpi.headline:2016-06:yoy_pct", value: null, unit: "percent" }],
    allowedRounding: EXACT,
    expectedBudgetScope: "consumer_prices",
    requiredSourceIds: [],
    requiredDocumentIds: [],
    requiredCaveatCodes: [],
    mustDeclineOrQualify: true,
    note: "Geostat began pricing in Zugdidi in 2015-12, so its annual change starts 2016-12. Missing with a reason, never 0 and never filled.",
  },
  // Product expectations independently established from reviewed CSV rows and
  // Decimal precision 100, without any query/explorer helper. Audit calculation,
  // source locators and verified archive hashes are in docs/superpowers/reviews/2026-10-01-mcp-independent-reference.json.
  // Originals: docs/Raw Data/Inflation/geostat-products/2026-08/en/products-{yoy,mom}.xlsx;
  // source-manifest.csv pins official URLs, bytes and SHA-256. Reference locators
  // below are authoring evidence only and must never enter public responses.
  {
    id: 41,
    promptKa: "რამდენით შეიცვალა ბრინჯის ფასი წლიურად 2026 წლის აგვისტოში?",
    promptEn: "How much did rice prices change annually in August 2026?",
    call: { tool: "query_inflation_products", arguments: { seriesIds: ["cpi.product.p0001"], measure: "yoy_pct", fromPeriod: "2026-08", toPeriod: "2026-08" } },
    expectedStatus: "ok",
    expectedCells: [{ id: "inflation-products:country.georgia:cpi.product.p0001:2026-08:yoy_pct", value: 1.8973, unit: "percent" }],
    allowedRounding: EXACT, expectedBudgetScope: "consumer_prices",
    requiredSourceIds: ["source.geostat_product_yoy"], requiredDocumentIds: ["source.geostat_product_yoy"], requiredCaveatCodes: [], mustDeclineOrQualify: false,
    note: "Canonical cpi-products-monthly.csv p0001 yoy_index_100 2026-08 = 101.8973, published, annual workbook 2026!K4. Independent index minus 100 = +1.8973%.",
  },
  {
    id: 42,
    promptKa: "რამდენით შეიცვალა ბრინჯის ფასი ჯამურად 2025 წელს?",
    promptEn: "What was the cumulative rice price change during calendar year 2025?",
    call: { tool: "query_inflation_products", arguments: { seriesIds: ["cpi.product.p0001"], measure: "cumulative_pct", startYear: 2025, fromPeriod: "2025-12", toPeriod: "2025-12" } },
    expectedStatus: "ok",
    expectedCells: [{ id: "inflation-products:country.georgia:cpi.product.p0001:2025-12:cumulative_pct:base=2024-12", value: -13.7927891681444, unit: "percent", calculationBasePeriod: "2024-12" }],
    allowedRounding: 1e-10, expectedBudgetScope: "consumer_prices",
    requiredSourceIds: ["source.geostat_product_mom"], requiredDocumentIds: ["source.geostat_product_mom"], requiredCaveatCodes: ["inflation_product_cumulative_derived"], mustDeclineOrQualify: true,
    note: "Independent Decimal precision 100 product of all twelve 2025 monthly indices / 100, minus 1, times 100 = -13.7927891681443997763374881344365338561433%. Inputs: 99.5466,98.6808,101.9158,101.1221,93.6445,100.6254,97.8588,92.9414,102.2059,99.5407,98.5394,99.1086; monthly original 2025!D4 through O4. Tolerance 1e-10 allows finite-precision prefix division and JS conversion, far below source precision; annual index is not the expectation.",
  },
  {
    id: 43,
    promptKa: "როგორ შეიცვალა ქლიავის ფასი 2015 წლიდან 2026 წლის აგვისტომდე?",
    promptEn: "How did plum prices change from January 2015 to August 2026?",
    call: { tool: "query_inflation_products", arguments: { seriesIds: ["cpi.product.p0051"], measure: "cumulative_pct", startYear: 2015, fromPeriod: "2026-08", toPeriod: "2026-08" } },
    expectedStatus: "empty",
    expectedCells: [{ id: "inflation-products:country.georgia:cpi.product.p0051:2026-08:cumulative_pct:base=2014-12", value: null, unit: "percent", calculationBasePeriod: "2014-12", missingReasonIncludes: "2017-01" }],
    allowedRounding: EXACT, expectedBudgetScope: "consumer_prices",
    requiredSourceIds: ["source.geostat_product_mom"], requiredDocumentIds: ["source.geostat_product_mom"], requiredCaveatCodes: ["inflation_product_cumulative_derived", "inflation_product_history_limits"], mustDeclineOrQualify: true,
    note: "Reviewed cpi-products.csv p0051 Plum first_period=2017-01; decisions.csv says different fruit despite same sheet position. January 2015 cannot be bridged across that split; no partial accumulated value is permitted.",
  },
  {
    id: 44,
    promptKa: "რამდენი იყო უგაზო მინერალური წყლის წლიური გაძვირება 2019 წლის იანვარში?",
    promptEn: "What was annual price growth of still mineral water in January 2019?",
    call: { tool: "query_inflation_products", arguments: { seriesIds: ["cpi.product.p0089"], measure: "yoy_pct", fromPeriod: "2019-01", toPeriod: "2019-01" } },
    expectedStatus: "empty",
    expectedCells: [{ id: "inflation-products:country.georgia:cpi.product.p0089:2019-01:yoy_pct", value: null, unit: "percent", missingReasonIncludes: "2019-01" }],
    allowedRounding: EXACT, expectedBudgetScope: "consumer_prices",
    requiredSourceIds: ["source.geostat_product_yoy"], requiredDocumentIds: ["source.geostat_product_yoy"], requiredCaveatCodes: ["inflation_product_history_limits"], mustDeclineOrQualify: true,
    note: "Canonical p0089 yoy_index_100 2019-01 is blank/not_published, annual original 2019!D92. This is a genuine published annual-comparison gap; its monthly input is available and must not be called a monthly gap.",
  },
  {
    id: 45,
    promptKa: "რომელი ხუთი პროდუქტი გაძვირდა ყველაზე მეტად წლიურად 2026 წლის აგვისტოში?",
    promptEn: "Which five products had the highest annual price increases in August 2026?",
    call: { tool: "rank", arguments: { datasetId: "inflation-products", dimension: "series", measure: "yoy_pct", metric: "value", period: "2026-08", limit: 5 } },
    expectedStatus: "ok",
    expectedRanking: { orderedIds: ["cpi.product.p0058", "cpi.product.p0264", "cpi.product.p0063", "cpi.product.p0220", "cpi.product.p0299"], topValues: [57.5291, 45.4489, 42.6783, 39.5780, 36.5071], unit: "percent", candidateCount: 305, eligibleCount: 305 },
    allowedRounding: EXACT, expectedBudgetScope: null,
    requiredSourceIds: ["source.geostat_product_yoy"], requiredDocumentIds: ["source.geostat_product_yoy"], requiredCaveatCodes: [], mustDeclineOrQualify: false,
    note: "Independent Decimal sort of all 305 published 2026-08 annual CSV rows after subtracting 100. Top raw indices 157.5291,145.4489,142.6783,139.5780,136.5071; annual original 2026!K61,K267,K66,K223,K302; no missing candidates.",
  },
  {
    id: 46,
    promptKa: "რომელ ხუთ პროდუქტზე შემცირდა ფასი ყველაზე მეტად წლიურად 2026 წლის აგვისტოში?",
    promptEn: "Which five products had the lowest annual price changes in August 2026?",
    call: { tool: "rank", arguments: { datasetId: "inflation-products", dimension: "series", measure: "yoy_pct", metric: "value", period: "2026-08", order: "ascending", limit: 5 } },
    expectedStatus: "ok",
    expectedRanking: { orderedIds: ["cpi.product.p0043", "cpi.product.p0064", "cpi.product.p0238", "cpi.product.p0044", "cpi.product.p0051"], topValues: [-29.9494, -29.0482, -25.4733, -22.7648, -20.2006], unit: "percent", candidateCount: 305, eligibleCount: 305 },
    allowedRounding: EXACT, expectedBudgetScope: null,
    requiredSourceIds: ["source.geostat_product_yoy"], requiredDocumentIds: ["source.geostat_product_yoy"], requiredCaveatCodes: [], mustDeclineOrQualify: false,
    note: "Independent ascending Decimal sort of the reviewed 305 annual CSV rows. Bottom raw indices 70.0506,70.9518,74.5267,77.2352,79.7994; annual original 2026!K46,K67,K241,K47,K54. Negative changes are valid values, not missing.",
  },
  {
    id: 47,
    promptKa: "შევადაროთ ბრინჯის დაგროვილი ცვლილება ორ თვეს შორის?",
    promptEn: "Can we compare two cumulative rice rates as price change between those months?",
    call: { tool: "compare", arguments: { target: { dataset: "inflation-products", seriesIds: ["cpi.product.p0001"] }, measure: "cumulative_pct", fromPeriod: "2025-12", toPeriod: "2026-08" } },
    expectedStatus: "error", expectedErrorCode: "unsupported_comparison",
    allowedRounding: EXACT, expectedBudgetScope: null, requiredSourceIds: [], requiredDocumentIds: [], requiredCaveatCodes: [], mustDeclineOrQualify: true,
    note: "Approved product contract supports annual percentage-point comparison only. A difference of cumulative rates is not inter-month price growth; refuse and guide to a startYear query.",
  },
  {
    id: 48,
    promptKa: "როგორ ვუპასუხოთ, თუ ბრინჯის ჯამური ცვლილების გამოთვლას ერთი თვე აკლია?",
    promptEn: "How should a cumulative rice query respond if a required monthly input is missing?",
    call: { tool: "query_inflation_products", arguments: { seriesIds: ["cpi.product.p0001"], measure: "cumulative_pct", startYear: 2025, fromPeriod: "2025-12", toPeriod: "2025-12" } },
    syntheticMissingMonthlyInput: { seriesId: "cpi.product.p0001", period: "2025-02" },
    expectedStatus: "empty",
    expectedCells: [{ id: "inflation-products:country.georgia:cpi.product.p0001:2025-12:cumulative_pct:base=2024-12", value: null, unit: "percent", calculationBasePeriod: "2024-12", missingReasonIncludes: "2025-02" }],
    allowedRounding: EXACT, expectedBudgetScope: "consumer_prices",
    requiredSourceIds: ["source.geostat_product_mom"], requiredDocumentIds: ["source.geostat_product_mom"], requiredCaveatCodes: ["inflation_product_cumulative_derived"], mustDeclineOrQualify: true,
    note: "SYNTHETIC structural test: current reviewed CSV has zero missing monthly inputs. Replace only p0001 2025-02 monthly input with null in a test-local snapshot. The real row is published 98.6808 at 2025!E4. This is not evidence of a source gap; incomplete compounding must return missing, not a partial number.",
  },
] as const;
