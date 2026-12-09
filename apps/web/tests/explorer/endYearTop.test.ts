import { expect, test } from "vitest";
import { endYearTop, remainderValue } from "../../lib/explorer/endYearTop";

const items = [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }, { id: "c", name: "Gamma" }, { id: "d", name: "Delta" }, { id: "e", name: "Epsilon" }];
const values: Record<string, number | null> = { a: 10, b: 30, c: 30, d: 0, e: null };
const top = (count: number) => endYearTop(items, id => values[id], count, item => item.name, "en").map(item => item.id);

test("picks the largest end-year values first, at most `count`", () => {
  expect(top(1)).toEqual(["b"]);
  expect(top(10)).toEqual(["b", "c", "a"]);
});

test("breaks ties by label", () => {
  expect(top(2)).toEqual(["b", "c"]);
  expect(endYearTop(items, id => values[id], 2, item => (item.id === "b" ? "Zeta" : item.name), "en").map(item => item.id)).toEqual(["c", "b"]);
});

test("never names a zero or missing value", () => {
  expect(top(5)).not.toContain("d");
  expect(top(5)).not.toContain("e");
});

test("a caller can keep zeros", () => {
  expect(endYearTop(items, id => values[id], 5, item => item.name, "en", () => true).map(item => item.id)).toEqual(["b", "c", "a", "d"]);
});

test("the remainder is the total less the named values that exist", () => {
  expect(remainderValue(3429.8, [850.5, null, 20])).toBeCloseTo(2559.3, 6);
  expect(remainderValue(null, [1])).toBeNull();
});
