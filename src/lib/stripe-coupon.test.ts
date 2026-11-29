import assert from "node:assert/strict";
import { test } from "node:test";
import { discountCentsForRate, expectedPaidCents } from "./stripe-coupon";

test("a 50 percent code discounts half of a $175 registration", () => {
  const full = 17500;
  const discount = discountCentsForRate(full, { percentOff: 50, amountOff: null });
  assert.equal(discount, 8750);
  assert.equal(
    expectedPaidCents(full, {
      scholarship_code: "HALF",
      discount_cents: String(discount),
      amount_before_discount_cents: String(full),
    }),
    8750,
  );
});

test("a 100 percent code is not a card charge", () => {
  const full = 17500;
  const discount = discountCentsForRate(full, { percentOff: 100, amountOff: null });
  assert.equal(discount, full);
  assert.equal(
    expectedPaidCents(full, {
      scholarship_code: "FULL",
      discount_cents: String(discount),
      amount_before_discount_cents: String(full),
    }),
    null,
  );
});

test("a payment with no scholarship code stays at full price", () => {
  assert.equal(expectedPaidCents(35000, {}), 35000);
});
