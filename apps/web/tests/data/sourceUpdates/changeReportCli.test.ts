import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { changeReport } from "../../../scripts/change-report";

const HEADER = "﻿series_id,period,value,last_reviewed_at\n";
let repo = "";
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });

async function makeRepo(files: Record<string, string>) {
  repo = await mkdtemp(path.join(tmpdir(), "change-report-"));
  await mkdir(path.join(repo, "data/imports"), { recursive: true });
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(repo, "data/imports", name), text);
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
}
afterEach(async () => { if (repo) await rm(repo, { recursive: true, force: true }); });

test("compares the working tree with the base and passes when nothing was removed", async () => {
  await makeRepo({ "a.csv": `${HEADER}cpi,2026-09,5.5,x\n`, "b.csv": `${HEADER}gdp,2025,1,x\n` });
  await writeFile(path.join(repo, "data/imports/a.csv"), `${HEADER}cpi,2026-09,5.5,y\ncpi,2026-10,5.8,y\n`);
  const out = path.join(repo, "report.md");
  const result = await changeReport(repo, "HEAD", out);
  expect(result.ok).toBe(true);
  const md = await readFile(out, "utf8");
  expect(md).toMatch(/a\.csv: 1 row added \(2026-10\)/);
  expect(md).not.toMatch(/b\.csv/);
});

test("a deleted file or a removed row fails", async () => {
  await makeRepo({ "a.csv": `${HEADER}cpi,2026-09,5.5,x\ncpi,2026-10,5.8,x\n`, "b.csv": `${HEADER}gdp,2025,1,x\n` });
  await writeFile(path.join(repo, "data/imports/a.csv"), `${HEADER}cpi,2026-10,5.8,x\n`);
  await rm(path.join(repo, "data/imports/b.csv"));
  const result = await changeReport(repo, "HEAD", null);
  expect(result.ok).toBe(false);
  expect(result.markdown).toMatch(/STOP[\s\S]*a\.csv: 1 row removed[\s\S]*b\.csv: the whole file was removed/);
});

test("an unknown base is an error", async () => {
  await makeRepo({ "a.csv": `${HEADER}cpi,2026-09,5.5,x\n` });
  await expect(changeReport(repo, "no-such-ref", null)).rejects.toThrow(/no-such-ref/);
});

test("writes the report into a folder that does not exist yet, from any folder inside the repository", async () => {
  await makeRepo({ "a.csv": `${HEADER}cpi,2026-09,5.5,x\n` });
  await writeFile(path.join(repo, "data/imports/a.csv"), `${HEADER}cpi,2026-09,5.5,x\ncpi,2026-10,5.8,x\n`);
  const out = path.join(repo, "data/reports/updates/2026-12-10.md");
  const result = await changeReport(path.join(repo, "data"), "HEAD", out);
  expect(result.ok).toBe(true);
  expect(await readFile(out, "utf8")).toMatch(/a\.csv: 1 row added/);
});

test("the command exits 1 on a stop and 2 when it cannot run", async () => {
  await makeRepo({ "a.csv": `${HEADER}cpi,2026-09,5.5,x\ncpi,2026-10,5.8,x\n` });
  await writeFile(path.join(repo, "data/imports/a.csv"), `${HEADER}cpi,2026-10,5.8,x\n`);
  const script = path.resolve(__dirname, "../../../scripts/change-report.ts");
  const tsx = path.resolve(__dirname, "../../../node_modules/.bin/tsx");
  const run = (...args: string[]) => spawnSync(tsx, [script, ...args], { cwd: repo, encoding: "utf8" });
  const stop = run("--base", "HEAD");
  expect(stop.status).toBe(1);
  expect(stop.stdout).toMatch(/STOP/);
  expect(run("--base", "no-such-ref").status).toBe(2);
}, 30_000);
