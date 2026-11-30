import { NextResponse } from "next/server";
import { MAX_PLAYERS, type RegistrationPayload } from "@/lib/registration";
import { registrationClosedResponse } from "@/lib/registration-guard";
import { registrationFingerprint } from "@/lib/registration-idempotency";
import { getClientIp } from "@/lib/client-ip";
import { redeemScholarshipCode } from "@/lib/stripe-coupon";
import { submitRegistration, validateRegistrationPayload } from "@/lib/submit-registration";
import { SPRING_SEASON, WINTER_SEASON } from "@/lib/registration-status";
import { getStripe } from "@/lib/stripe";
import { WINTER_CAP_ENABLED } from "@/lib/winter-capacity-config";
import { checkoutSessionError } from "@/lib/winter-streetball";
import {
  billableChildren,
  confirmPlaces,
  getRegistrationChildren,
  winterCapActive,
} from "@/lib/winter-capacity";
import type { EnrollmentChild } from "@/lib/winter-capacity-config";

type ScholarshipBody = {
  payload?: RegistrationPayload;
  promotionCode?: string;
};

export async function POST(request: Request) {
  const closed = registrationClosedResponse();
  if (closed) return closed;

  const stripe = getStripe();
  if (!stripe) {
    return NextResponse.json(
      { error: "Scholarship registration is temporarily unavailable." },
      { status: 503 },
    );
  }

  let body: ScholarshipBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const { payload, promotionCode } = body;
  if (!payload || !promotionCode?.trim()) {
    return NextResponse.json({ error: "Incomplete scholarship request." }, { status: 400 });
  }

  if (payload.season === SPRING_SEASON) {
    return NextResponse.json(
      { error: "Spring 2027 registration does not require a scholarship code." },
      { status: 400 },
    );
  }

  if (payload.season !== WINTER_SEASON) {
    return NextResponse.json(
      { error: "Choose Winter 2026 before applying a scholarship code." },
      { status: 400 },
    );
  }

  if (WINTER_CAP_ENABLED) {
    const sessionError = checkoutSessionError(payload.players);
    if (sessionError) {
      return NextResponse.json({ error: sessionError }, { status: 409 });
    }
  }

  const validationErrors = validateRegistrationPayload(payload, {
    requireSignature: true,
  });
  if (validationErrors) {
    return NextResponse.json(
      { error: "Please complete all required registration fields." },
      { status: 400 },
    );
  }

  const playerCount = payload.players.length;
  if (playerCount < 1 || playerCount > MAX_PLAYERS) {
    return NextResponse.json({ error: "Invalid player count." }, { status: 400 });
  }

  const parentName = `${payload.parent.firstName.trim()} ${payload.parent.lastName.trim()}`.trim();
  const fingerprint = registrationFingerprint(payload);

  // With the session cap, the code only covers children who hold a place.
  // A waitlisted child never redeems a code.
  let capacity: { registrationId: string; billableIds: string[] } | null = null;
  if (winterCapActive()) {
    try {
      const { registrationId, children } = await getRegistrationChildren(payload);
      const billable = billableChildren(children);
      if (billable.length === 0) {
        return NextResponse.json(
          { error: "No places are being held for this registration. Please go back and continue again." },
          { status: 409 },
        );
      }
      capacity = { registrationId, billableIds: billable.map((c) => c.playerId) };
    } catch (error) {
      console.error("Capacity lookup before scholarship failed:", error);
      return NextResponse.json(
        { error: "We could not confirm your places. Please try again." },
        { status: 502 },
      );
    }
  }
  const coveredCount = capacity ? capacity.billableIds.length : playerCount;

  let redeemed: Awaited<ReturnType<typeof redeemScholarshipCode>>;
  try {
    redeemed = await redeemScholarshipCode(stripe, promotionCode, coveredCount, {
      email: payload.parent.email.trim(),
      name: parentName,
      fingerprint,
      season: WINTER_SEASON,
    });
  } catch (error) {
    console.error("Scholarship code redemption failed:", error);
    return NextResponse.json(
      { error: "Unable to apply this scholarship code. Please try again." },
      { status: 502 },
    );
  }

  if (!redeemed.ok) {
    return NextResponse.json({ error: redeemed.error }, { status: 400 });
  }

  try {
    let enrollment: EnrollmentChild[] | undefined;
    if (capacity) {
      await confirmPlaces({
        playerIds: capacity.billableIds,
        paymentStatus: "scholarship",
        amountPaidCentsPerChild: 0,
      });
      enrollment = (await getRegistrationChildren(payload)).children;
    }

    await submitRegistration({ ...payload, season: WINTER_SEASON }, {
      ...(capacity ? { registrationId: capacity.registrationId, enrollment } : {}),
      paymentStatus: "scholarship",
      season: WINTER_SEASON,
      couponCode: redeemed.result.code,
      stripeInvoiceId: redeemed.result.invoiceId,
      amountPaidCents: 0,
      clientIp: getClientIp(request),
    });

    return NextResponse.json({
      ok: true,
      amountDueCents: 0,
      couponCode: redeemed.result.code,
    });
  } catch (error) {
    console.error("Scholarship registration submit failed:", error);
    return NextResponse.json(
      {
        error:
          "The scholarship code was applied, but we could not finish saving your registration. Please email info@1ball1game.org.",
      },
      { status: 502 },
    );
  }
}
