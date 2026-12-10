import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { run, runInBackground } from "./recipeFixtures";

// The recipe tests run the research packages' Python; without it they stop with one message naming what to install.
const originalPath = process.env.PATH;
const temporary: string[] = [];
afterEach(async () => {
  process.env.PATH = originalPath;
  await Promise.all(temporary.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});
async function pathOf(python?: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "python-check-"));
  temporary.push(dir);
  if (python) await fs.writeFile(path.join(dir, "python3"), python, { mode: 0o755 });
  process.env.PATH = dir;
  return dir;
}

test("a missing python3 stops the recipe tests with what to install", async () => {
  const dir = await pathOf();
  expect(() => run("python3", ["-c", "pass"], dir)).toThrow(/python3 3\.12 or later with openpyxl[\s\S]*pip install openpyxl==3\.1\.5/);
  await expect(runInBackground("python3", ["-c", "pass"], dir)).rejects.toThrow(/python3 3\.12 or later with openpyxl/);
});

test.skipIf(process.platform === "win32")("a python3 without openpyxl stops the recipe tests with what to install", async () => {
  const dir = await pathOf("#!/bin/sh\necho \"ModuleNotFoundError: No module named 'openpyxl'\" >&2\nexit 1\n");
  expect(() => run("python3", ["-c", "pass"], dir)).toThrow(/python3 3\.12 or later with openpyxl[\s\S]*No module named 'openpyxl'/);
});
