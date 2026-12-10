import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { compareCsv, isStop, renderChangeReport } from "../lib/data/sourceUpdates/changeReport";
import { runAsCli } from "../lib/runAsCli";

const IMPORTS = "data/imports";

/**
 * Compares every `data/imports/*.csv` in the working tree with its version at `base`; `ok` is false on a stop (a row
 * or file removed, or a file that cannot be compared). `dir` is any folder inside the repository.
 */
export async function changeReport(dir: string, base: string, out: string | null): Promise<{ ok: boolean; markdown: string }> {
  const run = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  const root = run(dir, "rev-parse", "--show-toplevel").trim();
  const git = (...args: string[]) => run(root, ...args);
  try {
    git("rev-parse", "--verify", `${base}^{commit}`);
  } catch {
    throw new Error(`Unknown base: ${base}`);
  }
  const atBase = git("ls-tree", "-z", "--name-only", `${base}:${IMPORTS}`).split("\0").filter((name) => name.endsWith(".csv"));
  const now = (await readdir(path.join(root, IMPORTS))).filter((name) => name.endsWith(".csv"));
  const changes = [];
  for (const name of [...new Set([...atBase, ...now])].sort()) {
    const before = atBase.includes(name) ? git("show", `${base}:${IMPORTS}/${name}`) : null;
    const after = now.includes(name) ? await readFile(path.join(root, IMPORTS, name), "utf8") : null;
    changes.push(compareCsv(name, before, after));
  }
  const markdown = renderChangeReport(changes, `Change report — ${IMPORTS} against ${base}`);
  if (out) {
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, markdown, "utf8");
  }
  const ok = !changes.some(isStop);
  return { ok, markdown };
}

/**
 * `npm run data:change-report -- --base <git ref> [--out <file>]`: what a refresh changed in what the site shows
 * (spec docs/superpowers/specs/2026-12-09-automatic-data-updates-design.md §5.4). Exits 1 on a stop (an official row
 * or file removed, or a file that cannot be compared) and 2 when the report itself could not be made.
 */
export async function main(args: readonly string[]) {
  const value = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  try {
    const base = value("--base");
    if (!base) throw new Error("Usage: change-report.ts --base <git ref> [--out <file>]");
    const result = await changeReport(process.cwd(), base, value("--out") ?? null);
    if (!value("--out")) process.stdout.write(result.markdown);
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error);
    process.exitCode = 2;
  }
}

runAsCli(import.meta.url, main);
