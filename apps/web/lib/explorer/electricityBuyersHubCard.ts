import { ELECTRICITY_BUYERS_TOTAL_ID, type ClientElectricityBuyersData } from "../data/electricityBuyers/types";
import type { Presentation } from "../i18n/types";
import { message } from "../i18n/messages";
import { INK } from "./colors";
import { ELECTRICITY_BUYERS_SECTIONS } from "./electricityBuyers";
import { electricityBuyersCoverage } from "./electricityBuyersState";
import { formatInUnit } from "./format";
import { coverageRange } from "./coverageLabel";
import type { HubCardModel } from "./hubCards";
import { annualSeries } from "./sparkline";

/** The Energy and food hub's sixth card: all direct buyers' use, as the page's line under the title. */
export function buildElectricityBuyersHubCard(data: ClientElectricityBuyersData, presentation: Presentation): HubCardModel {
  const { years } = electricityBuyersCoverage(data);
  const headline = data.facts.filter(fact => fact.entityId === ELECTRICITY_BUYERS_TOTAL_ID).sort((a, b) => a.year - b.year);
  const last = headline.at(-1)!;
  const value = `${formatInUnit(last.value, { divisor: 1, label: "", decimals: 1 })} ${message(presentation.messages, "energyFood.unit.gwh")}`;
  const section = ELECTRICITY_BUYERS_SECTIONS[0];
  return {
    index: "06", title: message(presentation.messages, section.labelKey), description: message(presentation.messages, "energyFood.page.electricity-users.summary"),
    href: section.href, comingSoon: false, series: annualSeries(headline, years[0], years.at(-1)), seriesColor: INK,
    footer: `${last.year} · ${value} · ${years[0]}–${years.at(-1)}`,
    latest: { value, period: String(last.year), caption: message(presentation.messages, "energyFood.latest.electricity-users") },
    years: coverageRange(years[0], years.at(-1)!),
  };
}
