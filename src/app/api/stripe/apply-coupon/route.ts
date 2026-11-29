import { NextResponse } from "next/server";
import { registrationClosedResponse } from "@/lib/registration-guard";
import {
  applyScholarshipToPayment,
  clearScholarshipFromPayment,
} from "@/lib/stripe-coupon";
import { getStripe } from "@/lib/stripe";

type ApplyCouponBody = {
  code?: string;
  paymentIntentId?: string;
  clear?: boolean;
};

export async function POST(request: Request) {
  const closed = registrationClosedResponse();
  if (closed) return closed;

  const stripe = getStripe();
  if (!stripe) {
    return NextResponse.json(
      { error: "Scholarship codes are temporarily unavailable." },
      { status: 503 },
    );
  }

  let body: ApplyCouponBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const paymentIntentId = body.paymentIntentId?.trim() ?? "";
  if (!paymentIntentId) {
    return NextResponse.json(
      { error: "The payment form is still loading. Please try the code again in a moment." },
      { status: 400 },
    );
  }

  try {
    if (body.clear) {
      const cleared = await clearScholarshipFromPayment(stripe, paymentIntentId);
      if (!cleared.ok) {
        return NextResponse.json({ error: cleared.error }, { status: 409 });
      }
      return NextResponse.json({ cleared: true });
    }

    const result = await applyScholarshipToPayment(stripe, paymentIntentId, body.code ?? "");
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json({
      code: result.lookup.code,
      amountDueCents: result.lookup.amountDueCents,
      discountCents: result.lookup.discountCents,
      paymentUpdated: result.paymentUpdated,
    });
  } catch (error) {
    console.error("Scholarship code lookup failed:", error);
    return NextResponse.json(
      { error: "Unable to check this scholarship code. Please try again." },
      { status: 502 },
    );
  }
}
