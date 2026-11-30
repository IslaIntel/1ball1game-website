import { NextResponse } from "next/server";
import type { RegistrationPayload } from "@/lib/registration";
import { registrationClosedResponse } from "@/lib/registration-guard";
import { encodeRegistrationMetadata } from "@/lib/registration-metadata";
import { validateRegistrationPayload } from "@/lib/submit-registration";
import { getClientIp } from "@/lib/client-ip";
import { SPRING_SEASON, WINTER_SEASON } from "@/lib/registration-status";
import { getStripe } from "@/lib/stripe";
import { WINTER_CAP_ENABLED } from "@/lib/winter-capacity-config";
import { checkoutSessionError } from "@/lib/winter-streetball";

type SyncBody = {
  paymentIntentId: string;
  payload: RegistrationPayload;
};

export async function POST(request: Request) {
  const closed = registrationClosedResponse();
  if (closed) return closed;

  const stripe = getStripe();
  if (!stripe) {
    return NextResponse.json({ error: "Payment is unavailable." }, { status: 503 });
  }

  let body: SyncBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const { paymentIntentId, payload } = body;
  if (!paymentIntentId || !payload) {
    return NextResponse.json({ error: "Incomplete request." }, { status: 400 });
  }

  if (payload.season === SPRING_SEASON) {
    return NextResponse.json(
      { error: "Spring 2027 registration does not require payment." },
      { status: 400 },
    );
  }

  const validationErrors = validateRegistrationPayload(payload, { requireSignature: true });
  if (validationErrors) {
    return NextResponse.json(
      { error: "Please complete all required registration fields." },
      { status: 400 },
    );
  }

  if (WINTER_CAP_ENABLED && payload.season === WINTER_SEASON) {
    const sessionError = checkoutSessionError(payload.players);
    if (sessionError) {
      return NextResponse.json({ error: sessionError }, { status: 409 });
    }
  }

  const clientIp = getClientIp(request);

  try {
    await stripe.paymentIntents.update(paymentIntentId, {
      metadata: {
        player_count: String(payload.players.length),
        parent_signature: payload.parentSignature.trim(),
        client_ip: clientIp,
        ...encodeRegistrationMetadata(payload),
      },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Stripe paymentIntents.update failed:", error);
    return NextResponse.json(
      { error: "Unable to save registration details." },
      { status: 502 },
    );
  }
}
