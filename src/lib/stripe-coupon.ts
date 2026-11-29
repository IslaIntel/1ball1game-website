import type Stripe from "stripe";
import { FEE_CENTS, registrationTotalCents } from "@/lib/registration";
import { WINTER_SEASON } from "@/lib/registration-status";
import { getWinterStreetballPrice } from "@/lib/stripe-winter-product";

export type ScholarshipLookup = {
  code: string;
  couponId: string;
  promotionCodeId?: string;
  amountDueCents: number;
  discountCents: number;
  percentOff: number | null;
};

export type ScholarshipRedeemResult = ScholarshipLookup & {
  invoiceId?: string;
  customerId?: string;
  redemption: "invoice" | "deactivated";
};

function normalizeCode(raw: string) {
  return raw.trim();
}

/** Card networks reject a charge under $0.50. A partial code must leave at least that. */
export const MIN_CARD_CHARGE_CENTS = 50;

const UPDATABLE_PAYMENT_STATUSES = new Set([
  "requires_payment_method",
  "requires_confirmation",
  "requires_action",
]);

export function discountCentsForRate(
  subtotalCents: number,
  rate: { percentOff: number | null; amountOff: number | null },
) {
  if (rate.percentOff != null) {
    return Math.min(subtotalCents, Math.round(subtotalCents * (rate.percentOff / 100)));
  }
  if (rate.amountOff != null) {
    return Math.min(subtotalCents, rate.amountOff);
  }
  return 0;
}

function couponDiscountCents(coupon: Stripe.Coupon, subtotalCents: number) {
  return discountCentsForRate(subtotalCents, {
    percentOff: coupon.percent_off,
    amountOff: coupon.amount_off,
  });
}

/** The undiscounted charge stored on the payment, from the price the server chose. */
export function fullChargeCents(intent: {
  metadata: Stripe.Metadata;
}) {
  const unit = Number(intent.metadata.fee_per_player_cents);
  const billable = Number(intent.metadata.billable_count);
  const players = Number(intent.metadata.player_count);
  const count =
    Number.isInteger(billable) && billable > 0 ? billable : Number(players);
  if (!Number.isInteger(unit) || unit <= 0 || !Number.isInteger(count) || count <= 0) {
    return null;
  }
  return { unit, count, total: unit * count };
}

function couponIsRedeemable(coupon: Stripe.Coupon) {
  if (!coupon.valid) return "This scholarship code is no longer valid.";
  if (coupon.redeem_by && coupon.redeem_by * 1000 < Date.now()) {
    return "This scholarship code has expired.";
  }
  if (
    coupon.max_redemptions != null &&
    coupon.times_redeemed >= coupon.max_redemptions
  ) {
    return "This scholarship code has already been used.";
  }
  return null;
}

function promotionIsRedeemable(promo: Stripe.PromotionCode) {
  if (!promo.active) return "This scholarship code has already been used.";
  if (promo.expires_at && promo.expires_at * 1000 < Date.now()) {
    return "This scholarship code has expired.";
  }
  if (
    promo.max_redemptions != null &&
    promo.times_redeemed >= promo.max_redemptions
  ) {
    return "This scholarship code has already been used.";
  }
  const coupon = couponFromPromotion(promo);
  if (coupon && typeof coupon !== "string") {
    const couponError = couponIsRedeemable(coupon);
    if (couponError) return couponError;
  }
  return null;
}

function couponFromPromotion(promo: Stripe.PromotionCode) {
  return promo.promotion?.coupon ?? null;
}

function toLookup(
  code: string,
  coupon: Stripe.Coupon,
  subtotalCents: number,
  promotionCodeId?: string,
): ScholarshipLookup {
  const discountCents = couponDiscountCents(coupon, subtotalCents);
  return {
    code,
    couponId: coupon.id,
    promotionCodeId,
    amountDueCents: Math.max(0, subtotalCents - discountCents),
    discountCents,
    percentOff: coupon.percent_off,
  };
}

function rejectUnusableDiscount(lookup: ScholarshipLookup) {
  if (lookup.discountCents <= 0) {
    return "This scholarship code does not reduce the registration fee.";
  }
  if (lookup.amountDueCents > 0 && lookup.amountDueCents < MIN_CARD_CHARGE_CENTS) {
    return "This scholarship leaves less than the minimum card charge. Use a code that covers the full fee, or one that leaves at least $0.50.";
  }
  return null;
}

async function findPromotionCode(stripe: Stripe, code: string) {
  const listed = await stripe.promotionCodes.list({
    code,
    limit: 1,
    expand: ["data.promotion.coupon"],
  });
  return listed.data[0] ?? null;
}

export async function lookupScholarshipCode(
  stripe: Stripe,
  rawCode: string,
  playerCount: number,
  unitAmountCents = FEE_CENTS,
): Promise<{ ok: true; lookup: ScholarshipLookup } | { ok: false; error: string }> {
  const code = normalizeCode(rawCode);
  if (!code) {
    return { ok: false, error: "Enter a scholarship code." };
  }

  const subtotalCents = registrationTotalCents(playerCount, unitAmountCents);

  const promo = await findPromotionCode(stripe, code);
  if (promo) {
    const redeemError = promotionIsRedeemable(promo);
    if (redeemError) return { ok: false, error: redeemError };

    const attached = couponFromPromotion(promo);
    if (!attached) {
      return { ok: false, error: "This scholarship code is not valid." };
    }
    const coupon =
      typeof attached === "string"
        ? await stripe.coupons.retrieve(attached)
        : attached;
    const lookup = toLookup(promo.code, coupon, subtotalCents, promo.id);
    const scholarshipError = rejectUnusableDiscount(lookup);
    if (scholarshipError) return { ok: false, error: scholarshipError };
    return { ok: true, lookup };
  }

  try {
    const coupon = await stripe.coupons.retrieve(code);
    const redeemError = couponIsRedeemable(coupon);
    if (redeemError) return { ok: false, error: redeemError };
    const lookup = toLookup(coupon.id, coupon, subtotalCents);
    const scholarshipError = rejectUnusableDiscount(lookup);
    if (scholarshipError) return { ok: false, error: scholarshipError };
    return { ok: true, lookup };
  } catch {
    return { ok: false, error: "This scholarship code is not valid." };
  }
}

async function redeemViaInvoice(
  stripe: Stripe,
  lookup: ScholarshipLookup,
  context: {
    email: string;
    name: string;
    fingerprint: string;
    playerCount: number;
    season: string;
    priceId: string;
    productName: string;
  },
) {
  const customer = await stripe.customers.create({
    email: context.email,
    name: context.name,
    metadata: {
      source: "1ball1game-website-register",
      season: context.season,
      registration_fingerprint: context.fingerprint,
      scholarship: "true",
    },
  });

  await stripe.invoiceItems.create({
    customer: customer.id,
    pricing: { price: context.priceId },
    quantity: context.playerCount,
    description: `${context.productName} (${context.playerCount} player${
      context.playerCount === 1 ? "" : "s"
    })`,
  });

  const invoice = await stripe.invoices.create({
    customer: customer.id,
    collection_method: "charge_automatically",
    auto_advance: false,
    pending_invoice_items_behavior: "include",
    discounts: lookup.promotionCodeId
      ? [{ promotion_code: lookup.promotionCodeId }]
      : [{ coupon: lookup.couponId }],
    metadata: {
      source: "1ball1game-website-register",
      season: context.season,
      scholarship: "true",
      registration_fingerprint: context.fingerprint,
      coupon_code: lookup.code,
      player_count: String(context.playerCount),
    },
  });

  if (!invoice.id) {
    throw new Error("Stripe did not return an invoice id.");
  }

  const finalized = await stripe.invoices.finalizeInvoice(invoice.id);
  if ((finalized.amount_due ?? 0) > 0) {
    throw new Error("Scholarship code did not reduce the balance to $0.");
  }

  if (finalized.status !== "paid") {
    await stripe.invoices.pay(invoice.id, { paid_out_of_band: true });
  }

  return {
    invoiceId: finalized.id,
    customerId: customer.id,
  };
}

function chargeLineItems(
  intent: Stripe.PaymentIntent,
  charge: { unit: number; count: number },
  discountCents: number,
): Stripe.PaymentIntentUpdateParams.AmountDetails {
  const line: Stripe.PaymentIntentUpdateParams.AmountDetails.LineItem = {
    product_name: intent.description || "Winter Indoor Streetball",
    quantity: charge.count,
    unit_cost: charge.unit,
  };
  if (discountCents > 0) line.discount_amount = discountCents;
  return { line_items: [line] };
}

function scholarshipMetadata(lookup: ScholarshipLookup, fullAmount: number) {
  return {
    scholarship_code: lookup.code,
    scholarship_coupon_id: lookup.couponId,
    scholarship_promotion_code_id: lookup.promotionCodeId ?? "",
    discount_cents: String(lookup.discountCents),
    amount_before_discount_cents: String(fullAmount),
  };
}

/**
 * A partial code lowers the card charge. A code that covers the whole fee is
 * left for the scholarship registration path, which does not charge the card.
 */
export async function applyScholarshipToPayment(
  stripe: Stripe,
  paymentIntentId: string,
  rawCode: string,
): Promise<
  | { ok: true; lookup: ScholarshipLookup; paymentUpdated: boolean }
  | { ok: false; error: string }
> {
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
  if (!UPDATABLE_PAYMENT_STATUSES.has(intent.status)) {
    return {
      ok: false,
      error: "This payment can no longer be updated. Refresh the page and try the code again.",
    };
  }

  const charge = fullChargeCents(intent);
  if (!charge) {
    return { ok: false, error: "Unable to apply this scholarship code. Please try again." };
  }

  const found = await lookupScholarshipCode(stripe, rawCode, 1, charge.total);
  if (!found.ok) return found;

  const { lookup } = found;
  if (lookup.amountDueCents === 0) {
    return { ok: true, lookup, paymentUpdated: false };
  }

  await stripe.paymentIntents.update(paymentIntentId, {
    amount: lookup.amountDueCents,
    amount_details: chargeLineItems(intent, charge, lookup.discountCents),
    metadata: scholarshipMetadata(lookup, charge.total),
  });
  return { ok: true, lookup, paymentUpdated: true };
}

/** Put the card charge back to the full fee after a partial code is removed. */
export async function clearScholarshipFromPayment(
  stripe: Stripe,
  paymentIntentId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
  if (!UPDATABLE_PAYMENT_STATUSES.has(intent.status)) {
    return {
      ok: false,
      error: "This payment can no longer be updated. Refresh the page and try again.",
    };
  }
  const charge = fullChargeCents(intent);
  if (!charge) {
    return { ok: false, error: "Unable to remove this scholarship code. Please try again." };
  }

  await stripe.paymentIntents.update(paymentIntentId, {
    amount: charge.total,
    amount_details: chargeLineItems(intent, charge, 0),
    metadata: {
      scholarship_code: "",
      scholarship_coupon_id: "",
      scholarship_promotion_code_id: "",
      discount_cents: "",
      amount_before_discount_cents: "",
    },
  });
  return { ok: true };
}

/** The card charge after a partial scholarship stored on the payment. Full price when no code is stored. */
export function expectedPaidCents(fullAmount: number, metadata: Stripe.Metadata) {
  if (!metadata.scholarship_code) return fullAmount;
  const discount = Number(metadata.discount_cents);
  const before = Number(metadata.amount_before_discount_cents);
  if (before !== fullAmount) return null;
  if (!Number.isInteger(discount) || discount <= 0 || discount >= fullAmount) return null;
  return fullAmount - discount;
}

export async function scholarshipDiscountMatches(
  stripe: Stripe,
  metadata: Stripe.Metadata,
  fullAmount: number,
) {
  const couponId = metadata.scholarship_coupon_id;
  const discount = Number(metadata.discount_cents);
  if (!couponId || !Number.isInteger(discount)) return false;
  const coupon = await stripe.coupons.retrieve(couponId);
  return couponDiscountCents(coupon, fullAmount) === discount;
}

/** A one-time promotion code cannot be used again after the discounted card payment succeeds. */
export async function retireScholarshipPromotion(stripe: Stripe, promotionCodeId: string) {
  if (!promotionCodeId) return;
  const promo = await stripe.promotionCodes.retrieve(promotionCodeId);
  if (!promo.active) return;
  await stripe.promotionCodes.update(promotionCodeId, { active: false });
}

async function deactivateOneUseCode(stripe: Stripe, lookup: ScholarshipLookup) {
  if (lookup.promotionCodeId) {
    await stripe.promotionCodes.update(lookup.promotionCodeId, { active: false });
    return;
  }
  throw new Error("Unable to mark this scholarship code as used.");
}

export async function redeemScholarshipCode(
  stripe: Stripe,
  rawCode: string,
  playerCount: number,
  context: {
    email: string;
    name: string;
    fingerprint: string;
    season?: string;
  },
): Promise<
  { ok: true; result: ScholarshipRedeemResult } | { ok: false; error: string }
> {
  const price = await getWinterStreetballPrice(stripe);
  const found = await lookupScholarshipCode(
    stripe,
    rawCode,
    playerCount,
    price.unitAmount,
  );
  if (!found.ok) return found;

  const { lookup } = found;
  if (lookup.amountDueCents > 0) {
    return {
      ok: false,
      error: "This scholarship covers part of the fee. Pay the remaining balance by card.",
    };
  }
  try {
    const redeemed = await redeemViaInvoice(stripe, lookup, {
      ...context,
      playerCount,
      season: context.season || WINTER_SEASON,
      priceId: price.priceId,
      productName: price.productName,
    });
    return {
      ok: true,
      result: {
        ...lookup,
        ...redeemed,
        redemption: "invoice",
      },
    };
  } catch (error) {
    console.error("Stripe invoice scholarship redemption failed:", error);
    try {
      await deactivateOneUseCode(stripe, lookup);
      return {
        ok: true,
        result: {
          ...lookup,
          redemption: "deactivated",
        },
      };
    } catch (fallbackError) {
      console.error("Scholarship code deactivation failed:", fallbackError);
      return {
        ok: false,
        error:
          "Unable to apply this scholarship code. Please try again or contact info@1ball1game.org.",
      };
    }
  }
}
