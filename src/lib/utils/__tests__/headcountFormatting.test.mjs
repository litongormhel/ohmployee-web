import test from "node:test";
import assert from "node:assert/strict";
import { computeAnchorHcShare, formatHeadcountValue } from "../headcountFormatting.ts";

test("computeAnchorHcShare: N=3 assigns 0.34 to Anchor and 0.33 to members, summing to exact 1.00", () => {
  const shares = [1, 2, 3].map((r) => computeAnchorHcShare(r, 3));
  assert.deepEqual(shares, [0.34, 0.33, 0.33]);
  const total = shares.reduce((a, b) => a + b, 0);
  assert.equal(formatHeadcountValue(total), "1");
});

test("computeAnchorHcShare: exact 1.00 sum and max 0.01 spread for N in [1,2,3,4,5,6,7,9,39]", () => {
  for (const n of [1, 2, 3, 4, 5, 6, 7, 9, 39]) {
    const shares = Array.from({ length: n }, (_, i) => computeAnchorHcShare(i + 1, n));
    const sumCents = shares.reduce((acc, s) => acc + Math.round(s * 100), 0);
    assert.equal(sumCents, 100, `Expected sumCents=100 for N=${n}, got ${sumCents}`);

    const minShare = Math.min(...shares);
    const maxShare = Math.max(...shares);
    assert.ok(
      Math.round((maxShare - minShare) * 100) <= 1,
      `Expected spread <= 0.01 for N=${n}, got ${maxShare - minShare}`
    );
    assert.equal(shares[0], maxShare, `Expected Anchor (rank 1) to get max share for N=${n}`);
  }
});

test("ACTISERVE Store View totals: 0.34 + 0.33 + 0.33 roving + stationary/vacancy/pipeline = exact 7 / 1 / 1 / 1 / 4", () => {
  const rows = [
    { req: 1, act: 0, pipe: 0, leave: 0, vac: 1 }, // Puregold Abuyog
    { req: 0.33, act: 0, pipe: 0, leave: 0.33, vac: 0 }, // Puregold Bulacan
    { req: 0.33, act: 0, pipe: 0, leave: 0.33, vac: 0 }, // Puregold Pili
    { req: 0.34, act: 0, pipe: 0, leave: 0.34, vac: 0 }, // Puregold QC (Anchor)
    { req: 1, act: 0, pipe: 1, leave: 0, vac: 0 }, // Robinsons Galleria
    { req: 3, act: 0, pipe: 0, leave: 0, vac: 3 }, // SM Aurora
    { req: 0.34, act: 0.34, pipe: 0, leave: 0, vac: 0 }, // Store 1 (Anchor)
    { req: 0.33, act: 0.33, pipe: 0, leave: 0, vac: 0 }, // Store 2
    { req: 0.33, act: 0.33, pipe: 0, leave: 0, vac: 0 }, // Store 3
  ];

  const sum = (key) => rows.reduce((acc, r) => acc + r[key], 0);
  assert.equal(formatHeadcountValue(sum("req")), "7");
  assert.equal(formatHeadcountValue(sum("act")), "1");
  assert.equal(formatHeadcountValue(sum("pipe")), "1");
  assert.equal(formatHeadcountValue(sum("leave")), "1");
  assert.equal(formatHeadcountValue(sum("vac")), "4");
});

test("formatHeadcountValue: handles partial roving subsets, integers, and IEEE-754 dust", () => {
  assert.equal(formatHeadcountValue(0), "0");
  assert.equal(formatHeadcountValue(0.34), "0.34");
  assert.equal(formatHeadcountValue(0.33), "0.33");
  assert.equal(formatHeadcountValue(0.34 + 0.33), "0.67");
  assert.equal(formatHeadcountValue(0.33 + 0.33), "0.66");
  assert.equal(formatHeadcountValue(0.34 + 0.33 + 0.33), "1");
  assert.equal(formatHeadcountValue(0.5), "0.5");
  assert.equal(formatHeadcountValue(6.9999999999), "7");
  assert.equal(formatHeadcountValue(1.0000000001), "1");
  assert.equal(formatHeadcountValue(null), "0");
});
