/** One row of a topic's series-break register (`data/imports/<topic>-series-breaks.csv`), in the format the topics share. */
export type BreakRow = {
  breakId: string;
  /** Series ids on either side of the break, which no growth or change in a rate may span. */
  appliesTo: readonly string[];
  referenceDate: string;
  reason: string;
  sourceNote: string;
};
