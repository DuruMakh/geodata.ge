/** ESCO's direct buyers of electricity on the wholesale market, 2019–2025, in GWh (ESCO's million kWh). */
export const ELECTRICITY_BUYERS_TOTAL_ID = "electricity_buyer.total";
export const ELECTRICITY_BUYERS_YEARS = { first: 2019, last: 2025 } as const;
/** `station` rows are power plants' own use: inside ESCO's total, never named on the page. */
export type ElectricityBuyerKind = "total" | "company" | "station";
export type ElectricityBuyerEntity = { id: string; kind: ElectricityBuyerKind; labelKa: string };
/** `summed_months`: ESCO left the yearly column blank and the year is the sum of the months it printed. */
export type ElectricityBuyerValueStatus = "printed" | "summed_months";
export type ElectricityBuyerFact = {
  entityId: string; year: number; value: string; valueStatus: ElectricityBuyerValueStatus;
  sourceId: string; document: string; page: string; line: string; lastReviewedAt: string;
};
export type ElectricityBuyersData = { entities: ElectricityBuyerEntity[]; facts: ElectricityBuyerFact[] };
export type ClientElectricityBuyersData = { entities: ElectricityBuyerEntity[]; facts: { entityId: string; year: number; value: number }[] };
export type ElectricityBuyersAcceptance = {
  status: "passed"; scope: "annual_electricity_buyers"; years: { min: number; max: number }; observations: number;
  canonicalSha256: string; catalogueSha256: string; englishLabelsSha256: string; reviewedAt: string;
};

export function electricityBuyerFactKey(fact: Pick<ElectricityBuyerFact, "entityId" | "year">): string {
  return `${fact.entityId}:${fact.year}`;
}
