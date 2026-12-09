import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { INFLATION_PRODUCTS_RAW_ROOT, latestProductVintage, readVerifiedProductFiles } from "../../../lib/data/inflation/productSourceFiles";

const vintageDir = path.join(INFLATION_PRODUCTS_RAW_ROOT, "2026-11");
const expected = {
  "en/mom": [504084, "b35724db174a137ef40d8400f78b9a95ebd1ccefcf3113f45614d9aa3efae722"],
  "ka/mom": [499198, "09c60e4e040a9b82a812c7db7c813a23ec005dfe268aef454a3cbd776e0cd336"],
  "en/yoy": [514723, "b108b6b89b5a861dbb1809268505fe31cd5f1261d4059c5e729ef96e00c6f6c1"],
  "ka/yoy": [512509, "8ba07c416fb9ecfe051d6f0cdc5ae4797081f9b02e0978cec3746c30fc734cf8"],
} as const;

async function withCopy(run: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "product-sources-"));
  try {
    await fs.cp(vintageDir, dir, { recursive: true });
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

describe("Geostat product source package", () => {
  it("verifies the four original files against the approved inventory", async () => {
    expect(await latestProductVintage()).toBe("2026-11");
    const files = await readVerifiedProductFiles(vintageDir);
    expect(files).toHaveLength(4);
    expect(files.map((file) => `${file.language}/${file.file_role}`).sort()).toEqual(Object.keys(expected).sort());
    for (const file of files) {
      const [bytes, hash] = expected[`${file.language}/${file.file_role}` as keyof typeof expected];
      expect(file.content.length).toBe(bytes);
      expect(createHash("sha256").update(file.content).digest("hex")).toBe(hash);
      expect(file.sha256).toBe(hash);
    }
  });

  it("rejects a changed workbook", async () => {
    await withCopy(async (dir) => {
      await fs.appendFile(path.join(dir, "en/products-mom.xlsx"), "changed");
      await expect(readVerifiedProductFiles(dir)).rejects.toThrow(/hash mismatch/);
    });
  });

  it("rejects a duplicate role and language", async () => {
    await withCopy(async (dir) => {
      const manifest = path.join(dir, "source-manifest.csv");
      const lines = (await fs.readFile(manifest, "utf8")).trimEnd().split(/\r?\n/);
      await fs.writeFile(manifest, `${lines.join("\n")}\n${lines[1]}\n`);
      await expect(readVerifiedProductFiles(dir)).rejects.toThrow(/exactly one/);
    });
  });

  it("rejects a manifest path outside the package", async () => {
    await withCopy(async (dir) => {
      const manifest = path.join(dir, "source-manifest.csv");
      const text = await fs.readFile(manifest, "utf8");
      await fs.writeFile(manifest, text.replace("en/products-mom.xlsx", "../escape.xlsx"));
      await expect(readVerifiedProductFiles(dir)).rejects.toThrow(/outside its package/);
    });
  });

  it("rejects a linked folder inside the package", async () => {
    await withCopy(async (dir) => {
      const original = path.join(dir, "en");
      const moved = path.join(dir, "linked-en");
      await fs.rename(original, moved);
      await fs.symlink(moved, original, "junction");
      await expect(readVerifiedProductFiles(dir)).rejects.toThrow(/symlink/);
    });
  });
});
