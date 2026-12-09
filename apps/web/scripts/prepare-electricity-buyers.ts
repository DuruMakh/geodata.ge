import path from "node:path";
import { prepareElectricityBuyersData } from "../lib/data/electricityBuyers/prepareElectricityBuyers";
import { runAsCli } from "../lib/runAsCli";

export async function main(args: readonly string[]) {
  if (args.length !== 1 || !["--write", "--check"].includes(args[0])) {
    throw new Error("Usage: prepare-electricity-buyers.ts --write | --check");
  }
  await prepareElectricityBuyersData(path.resolve(process.cwd(), "../.."), args[0] === "--write" ? "write" : "check");
  console.log(JSON.stringify({ status: "passed", scope: "annual_electricity_buyers" }));
}

runAsCli(import.meta.url, main);
