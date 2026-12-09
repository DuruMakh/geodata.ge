import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { z } from "zod";
import { LIVE_METHODOLOGY_IDS, type MethodologyDatasetId } from "../../methodology/types";

/**
 * The update register (`data/methodology/update-schedule.csv`): for every methodology dataset, who publishes it, how
 * often and when, how the daily check finds its files and which recipe rebuilds it. Spec:
 * docs/superpowers/specs/2026-12-09-automatic-data-updates-design.md §5.1.
 */
export type UpdateRegisterRow = {
  dataset_id: MethodologyDatasetId;
  topic_en: string;
  topic_ka: string;
  publisher: "geostat" | "nbg" | "mof" | "treasury" | "pension_agency" | "ssa" | "imf" | "world_bank" | "mixed";
  frequency: "monthly" | "quarterly" | "annual" | "irregular" | "closed";
  site_granularity: "annual" | "monthly";
  usual_release: string;
  calendar_match: string[];
  discovery: "geostat_category" | "stable_url" | "device_browser" | "manual";
  category_pages: string[];
  recipe: string[];
  handling: "auto_prepare" | "notify_only";
  notes: string;
};

const list = z.string().transform(value => value.split(";").map(item => item.trim()).filter(Boolean));
const rowSchema = z.object({
  dataset_id: z.enum(LIVE_METHODOLOGY_IDS),
  topic_en: z.string().min(1),
  topic_ka: z.string().min(1),
  publisher: z.enum(["geostat", "nbg", "mof", "treasury", "pension_agency", "ssa", "imf", "world_bank", "mixed"]),
  frequency: z.enum(["monthly", "quarterly", "annual", "irregular", "closed"]),
  site_granularity: z.enum(["annual", "monthly"]),
  usual_release: z.string().min(1),
  calendar_match: list,
  discovery: z.enum(["geostat_category", "stable_url", "device_browser", "manual"]),
  category_pages: list,
  recipe: list,
  handling: z.enum(["auto_prepare", "notify_only"]),
  notes: z.string(),
});

const CATEGORY_PAGE = /^https:\/\/www\.geostat\.ge\/(en|ka)\/modules\/categories\/\d+(\/\S*)?$/;

export async function readUpdateRegister(repositoryRoot: string): Promise<UpdateRegisterRow[]> {
  const csv = await readFile(path.join(repositoryRoot, "data", "methodology", "update-schedule.csv"), "utf8");
  const records = parse(csv, { bom: true, columns: true, skip_empty_lines: true, trim: true }) as unknown[];
  return records.map((record, index) => {
    const parsed = rowSchema.safeParse(record);
    if (!parsed.success) {
      throw new Error(`Invalid update register row ${index + 1}: ${parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
    }
    return parsed.data;
  });
}

/** Throws one error listing every problem: a missing or repeated dataset, an unknown recipe, a bad category page. */
export function validateUpdateRegister(rows: readonly UpdateRegisterRow[], npmScripts: Readonly<Record<string, string>>): void {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.dataset_id)) problems.push(`${row.dataset_id}: listed twice`);
    seen.add(row.dataset_id);
    if (row.recipe.length === 0) problems.push(`${row.dataset_id}: no recipe`);
    for (const script of row.recipe) if (!(script in npmScripts)) problems.push(`${row.dataset_id}: recipe ${script} is not an npm script`);
    if (row.discovery === "geostat_category" && row.category_pages.length === 0) problems.push(`${row.dataset_id}: geostat_category needs at least one category page`);
    for (const page of row.category_pages) if (!CATEGORY_PAGE.test(page)) problems.push(`${row.dataset_id}: ${page} is not a Geostat category page`);
  }
  for (const id of LIVE_METHODOLOGY_IDS) if (!seen.has(id)) problems.push(`${id}: missing from the register`);
  if (problems.length) throw new Error(`Update register is invalid:\n${problems.join("\n")}`);
}
