import path from "node:path";
import { prepareTradeServicesData } from "../lib/data/tradeServices/prepareTradeServices";
import { runAsCli } from "../lib/runAsCli";

export async function main(args: readonly string[]) {
  const mode = args.includes("--write") ? "write" : "check";
  const report = await prepareTradeServicesData(path.resolve(process.cwd(), "../.."), mode);
  // The recorded publisher discrepancies are listed on every run, so a new one is seen, not only counted.
  console.log(JSON.stringify({ status: report.status, scope: report.scope, years: `${report.years[0]}-${report.years.at(-1)}`, observations: report.primaryObservations + report.derivedObservations, outsideScopeHolds: report.outsideScopeHolds.map(hold => `${hold.check} ${hold.flow} ${hold.year} ${hold.item_id}`) }));
}

runAsCli(import.meta.url, main);
