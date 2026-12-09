import { readFile } from "node:fs/promises";
import path from "node:path";
import { readUpdateRegister, validateUpdateRegister } from "../lib/data/sourceUpdates/register";
import { runAsCli } from "../lib/runAsCli";

/** `npm run data:check-update-register`: the update register lists every dataset once, with real recipes and pages. */
export async function main(args: readonly string[]) {
  if (args.length !== 0) throw new Error("Usage: check-update-register.ts");
  const { scripts } = JSON.parse(await readFile(path.join(process.cwd(), "package.json"), "utf8")) as { scripts: Record<string, string> };
  validateUpdateRegister(await readUpdateRegister(path.resolve(process.cwd(), "../..")), scripts);
  console.log(JSON.stringify({ status: "passed", scope: "update_register" }));
}

runAsCli(import.meta.url, main);
