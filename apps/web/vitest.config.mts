import { defaultExclude, defineConfig } from "vitest/config";

// dataValidateGeometry appends a byte to the tracked geometry artifact and shells out to the
// validator to prove the check is wired, then restores it. prepareMunicipalGeometry compares
// that same file byte-for-byte, so the tamper must never overlap another test file. Keeping it
// in its own group — run alone, after everything else — lets the rest of the suite parallelize.
const EXCLUSIVE_TEST = "tests/data/municipalGeometry/dataValidateGeometry.test.ts";
// These suites parse large PDFs/workbooks or build complete snapshots/publications. Running them beside
// one another can push their checks past the timeout even with four workers, so they share one
// worker isolated from the ordinary parallel group's CPU and memory load.
const HEAVY_TESTS = [
  "tests/data/tradePartners/prepareTradePartners.test.ts",
  "tests/data/tradeProducts/prepareTradeProducts.test.ts",
  "tests/data/tradeServices/prepareTradeServices.test.ts",
  // Rebuilds copies of the 435 MB trade research package (Python with openpyxl; CI installs it) about four minutes.
  "tests/data/trade/tradeRecipe.test.ts",
  "tests/data/inflation/prepareProducts.test.ts",
  "tests/data/adminSpending/olderMinistryYears.test.ts",
  "tests/data/governmentDebt/governmentDebtPackage.test.ts",
  "tests/data/realExpenditurePdf/year2004StateBudget.test.ts",
  "tests/factQuery/publications.test.ts",
  "tests/factQuery/bilingualPublications.test.ts",
  "tests/i18n/servingParity.test.ts",
  "tests/mcp/measurements.test.ts",
  "tests/data/inflation/productIdentity.test.ts",
  "tests/factQuery/bilingualEvidence.test.ts",
  "tests/factQuery/rankInflation.test.ts",
  "tests/factQuery/rankInflationProducts.test.ts",
  "tests/factQuery/caveats/engine.test.ts",
  "tests/factQuery/caveats/national.test.ts",
  "tests/factQuery/inflationProductPublications.test.ts",
  "tests/mcp/bilingualTransport.test.ts",
  "tests/mcp/outputSchema.test.ts",
] as const;

const shared = {
  environment: "node",
  pool: "forks",
  // Mutable on purpose: `shared` is `as const`, and setupFiles is typed as string[].
  setupFiles: ["./tests/setup/server-only.ts"] as string[],
  // Vitest's 5s default is a latency budget, and latency legitimately rises once files run
  // concurrently: the workbook and PDF parsers here take ~0.4-2s alone but several seconds when
  // a dozen forks compete for CPU. 30s matches the budget the heavy tests already declare
  // inline, so a real hang still fails the run rather than stalling it.
  testTimeout: 30_000,
  // `hookTimeout` is a separate budget and still defaults to 10s, so raising
  // testTimeout alone does not cover setup. Several files deliberately hoist
  // expensive shared work into `beforeAll` — that is what makes them fast — and
  // on a CI runner with a fraction of the cores this repo is developed on, that
  // work legitimately exceeds 10s: tests/factQuery/publications.test.ts passed
  // locally and timed out its hook in CI. Keep the two budgets equal so a slow
  // setup fails for being genuinely stuck, not for being on a smaller machine.
  hookTimeout: 30_000,
} as const;

export default defineConfig({
  test: {
    // Runs once per run, not per project: makes sure the shared fact-query snapshot exists and is current.
    globalSetup: ["./tests/setup/freshFactQuerySnapshot.ts"],
    projects: [
      {
        test: {
          ...shared,
          name: "parallel",
          include: ["tests/**/*.test.{ts,tsx}"],
          exclude: [...defaultExclude, EXCLUSIVE_TEST, ...HEAVY_TESTS],
          sequence: { groupOrder: 1 },
        },
      },
      {
        test: {
          ...shared,
          name: "heavy",
          include: [...HEAVY_TESTS],
          fileParallelism: false,
          sequence: { groupOrder: 0 },
        },
      },
      {
        test: {
          ...shared,
          name: "exclusive",
          include: [EXCLUSIVE_TEST],
          fileParallelism: false,
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});
