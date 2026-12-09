import { expect, test } from "vitest";
import { main } from "../../../scripts/check-source-updates";

test("an unknown --dataset is an error, not an empty report", async () => {
  await expect(main(["--out", "/tmp/never-written", "--dataset", "no-such-dataset"])).rejects.toThrow(/no-such-dataset/);
});
