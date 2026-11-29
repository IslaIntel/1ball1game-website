"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { loadStripe } from "@stripe/stripe-js";
import {
  Elements,
  PaymentElement,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import { PaymentSection } from "@/components/register/PaymentSection";
import type { RegistrationPayload } from "@/lib/registration";
import { registrationFingerprint } from "@/lib/registration-idempotency";
import type { EnrollmentChild } from "@/lib/winter-capacity-config";

const stripePromise = loadStripe(
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "",
);

const stripeAppearance = {
  theme: "stripe" as const,
  variables: {
    colorPrimary: "#e2269d",
    colorBackground: "#ffffff",
    colorText: "#0a1138",
    colorDanger: "#b81a7e",
    fontFamily: "system-ui, sans-serif",
    borderRadius: "12px",
    spacingUnit: "4px",
  },
  rules: {
    ".Input": {
      border: "1px solid rgba(10, 17, 56, 0.15)",
      boxShadow: "none",
    },
    ".Input:focus": {
      border: "1px solid #e2269d",
      boxShadow: "none",
    },
  },
};

export type RegistrationPaymentHandle = {
  confirmPayment: (
    payload: RegistrationPayload,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  isReady: () => boolean;
};

type RegistrationPaymentProps = {
  payload: RegistrationPayload;
  totalCents: number;
  playerCount: number;
  onReadyChange?: (ready: boolean) => void;
  onAmountDueChange?: (amountDueCents: number) => void;
  onError?: (message: string) => void;
  onAlreadyPaid?: () => void;
  onWaitlist?: (children: EnrollmentChild[]) => void;
};

type PaymentFormProps = {
  onReadyChange?: (ready: boolean) => void;
  onLoadError?: (message: string) => void;
  paymentIntentId: string | null;
};

type PaymentFormHandle = RegistrationPaymentHandle & {
  refreshAmount: () => Promise<{ ok: true } | { ok: false; error: string }>;
};

const PaymentForm = forwardRef<PaymentFormHandle, PaymentFormProps>(
  function PaymentForm({ onReadyChange, onLoadError, paymentIntentId }, ref) {
    const stripe = useStripe();
    const elements = useElements();
    const processingRef = useRef(false);

    useImperativeHandle(ref, () => ({
      isReady: () => Boolean(stripe && elements && paymentIntentId),
      async refreshAmount() {
        if (!elements) {
          return { ok: false, error: "Payment form is still loading. Please wait." };
        }
        const { error } = await elements.fetchUpdates();
        if (error) {
          return {
            ok: false,
            error: error.message ?? "The payment form could not update the scholarship amount.",
          };
        }
        return { ok: true };
      },
      async confirmPayment(payload: RegistrationPayload) {
        if (!stripe || !elements || !paymentIntentId) {
          return { ok: false, error: "Payment form is still loading. Please wait." };
        }
        if (processingRef.current) {
          return { ok: false, error: "Payment is already processing." };
        }

        processingRef.current = true;
        try {
          const syncResponse = await fetch("/api/stripe/sync-registration", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ paymentIntentId, payload }),
          });
          if (!syncResponse.ok) {
            const data = (await syncResponse.json().catch(() => null)) as {
              error?: string;
            } | null;
            return {
              ok: false,
              error: data?.error ?? "Unable to save your signature and registration details.",
            };
          }

          const { error: submitError } = await elements.submit();
          if (submitError) {
            return {
              ok: false,
              error: submitError.message ?? "Please check your payment details.",
            };
          }

          const { error, paymentIntent } = await stripe.confirmPayment({
            elements,
            redirect: "if_required",
          });

          if (error) {
            return {
              ok: false,
              error: error.message ?? "Payment could not be completed.",
            };
          }

          if (paymentIntent?.status !== "succeeded") {
            return {
              ok: false,
              error: "Payment was not completed. Please try again.",
            };
          }

          return { ok: true };
        } finally {
          processingRef.current = false;
        }
      },
    }));

    return (
      <PaymentElement
        onReady={() => onReadyChange?.(true)}
        onLoadError={(event) => {
          onReadyChange?.(false);
          onLoadError?.(
            event.error?.message ||
              "The card form could not be loaded. Please try again.",
          );
        }}
        options={{
          layout: {
            type: "accordion",
            defaultCollapsed: false,
          },
          paymentMethodOrder: ["card"],
          wallets: {
            applePay: "never",
            googlePay: "never",
            link: "never",
          },
        }}
      />
    );
  },
);

export const RegistrationPayment = forwardRef<
  RegistrationPaymentHandle,
  RegistrationPaymentProps
>(function RegistrationPayment(
  { payload, totalCents, playerCount, onReadyChange, onAmountDueChange, onError, onAlreadyPaid, onWaitlist },
  ref,
) {
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [paymentIntentId, setPaymentIntentId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [elementReady, setElementReady] = useState(false);
  const [couponInput, setCouponInput] = useState("");
  const [appliedCode, setAppliedCode] = useState<string | null>(null);
  const [discountCents, setDiscountCents] = useState(0);
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponError, setCouponError] = useState("");
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [elementError, setElementError] = useState("");
  const [paymentState, setPaymentState] = useState<"form" | "processing">("form");
  const paymentFormRef = useRef<PaymentFormHandle>(null);
  const onErrorRef = useRef(onError);
  const onReadyChangeRef = useRef(onReadyChange);
  const onAlreadyPaidRef = useRef(onAlreadyPaid);
  const onWaitlistRef = useRef(onWaitlist);
  const payloadRef = useRef(payload);
  onErrorRef.current = onError;
  onReadyChangeRef.current = onReadyChange;
  onAlreadyPaidRef.current = onAlreadyPaid;
  onWaitlistRef.current = onWaitlist;
  payloadRef.current = payload;
  const fingerprint = useMemo(
    () => registrationFingerprint(payload),
    [payload],
  );
  const scholarshipApplied = Boolean(appliedCode && discountCents >= totalCents);
  const amountDueCents = Math.max(0, totalCents - discountCents);
  const scholarshipAppliedRef = useRef(scholarshipApplied);
  scholarshipAppliedRef.current = scholarshipApplied;

  useImperativeHandle(ref, () => ({
    isReady: () =>
      scholarshipApplied ||
      Boolean(clientSecret && elementReady && paymentFormRef.current?.isReady()),
    confirmPayment: async (payload: RegistrationPayload) => {
      if (scholarshipApplied && appliedCode) {
        try {
          const response = await fetch("/api/register/scholarship", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              payload,
              promotionCode: appliedCode,
            }),
          });
          const data = (await response.json().catch(() => null)) as {
            error?: string;
          } | null;
          if (!response.ok) {
            return {
              ok: false,
              error:
                data?.error ??
                "Unable to complete scholarship registration. Please try again.",
            };
          }
          return { ok: true };
        } catch {
          return {
            ok: false,
            error: "Unable to complete scholarship registration. Please try again.",
          };
        }
      }
      if (!paymentFormRef.current) {
        return { ok: false, error: "Payment form is still loading. Please wait." };
      }
      return paymentFormRef.current.confirmPayment(payload);
    },
  }));

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setClientSecret(null);
    setPaymentIntentId(null);
    setElementReady(false);
    setElementError("");
    setPaymentState("form");
    onReadyChangeRef.current?.(false);
    const requestPayload = payloadRef.current;

    async function createIntent() {
      const maxAttempts = 2;
      let lastError = "Unable to load payment form.";

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const response = await fetch("/api/stripe/create-payment-intent", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(requestPayload),
            signal: AbortSignal.timeout(20_000),
          });

          const data = (await response.json().catch(() => null)) as {
            clientSecret?: string;
            paymentIntentId?: string;
            alreadyPaid?: boolean;
            processing?: boolean;
            waitlistOnly?: boolean;
            children?: EnrollmentChild[];
            error?: string;
          } | null;

          if (cancelled) return;

          if (response.ok && data?.waitlistOnly) {
            setClientSecret(null);
            setLoading(false);
            onWaitlistRef.current?.(data.children ?? []);
            return;
          }

          if (response.ok && data?.alreadyPaid && data.paymentIntentId) {
            setClientSecret(null);
            setPaymentIntentId(data.paymentIntentId);
            setLoading(false);
            onAlreadyPaidRef.current?.();
            return;
          }

          if (response.ok && data?.processing && data.paymentIntentId) {
            setClientSecret(null);
            setPaymentIntentId(data.paymentIntentId);
            setPaymentState("processing");
            setLoading(false);
            return;
          }

          if (response.ok && data?.clientSecret && data?.paymentIntentId) {
            setClientSecret(data.clientSecret);
            setPaymentIntentId(data.paymentIntentId);
            setPaymentState("form");
            setLoading(false);
            return;
          }

          lastError = data?.error ?? "Unable to load payment form.";
          const retryable = response.status >= 500 || response.status === 429;
          if (!retryable || attempt === maxAttempts - 1) {
            if (!scholarshipAppliedRef.current) onErrorRef.current?.(lastError);
            setLoading(false);
            return;
          }
        } catch (error) {
          if (cancelled) return;
          const timedOut =
            error instanceof DOMException &&
            (error.name === "TimeoutError" || error.name === "AbortError");
          lastError = timedOut
            ? "Secure payment is taking too long. Please try again."
            : "Unable to load payment form.";
          if (timedOut || attempt === maxAttempts - 1) {
            if (!scholarshipAppliedRef.current) onErrorRef.current?.(lastError);
            setLoading(false);
            return;
          }
        }

        await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt));
        if (cancelled) return;
      }
    }

    createIntent();
    return () => {
      cancelled = true;
    };
  }, [fingerprint, setupAttempt]);

  useEffect(() => {
    onReadyChange?.(
      scholarshipApplied || Boolean(clientSecret && elementReady),
    );
  }, [clientSecret, elementReady, onReadyChange, scholarshipApplied]);

  useEffect(() => {
    onAmountDueChange?.(amountDueCents);
  }, [amountDueCents, onAmountDueChange]);

  const applyCoupon = async () => {
    setCouponError("");
    if (!paymentIntentId) {
      setCouponError("The payment form is still loading. Please try the code again in a moment.");
      return;
    }
    setCouponLoading(true);
    try {
      const response = await fetch("/api/stripe/apply-coupon", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: couponInput,
          paymentIntentId,
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        code?: string;
        discountCents?: number;
        paymentUpdated?: boolean;
        error?: string;
      } | null;
      if (!response.ok || !data?.code || data.discountCents == null) {
        setCouponError(data?.error ?? "This scholarship code is not valid.");
        return;
      }
      setAppliedCode(data.code);
      setDiscountCents(data.discountCents);
      setCouponInput(data.code);
      onError?.("");
      if (data.paymentUpdated) {
        const refreshed = await paymentFormRef.current?.refreshAmount();
        if (!refreshed || !refreshed.ok) {
          setCouponError(
            refreshed?.error ??
              "The card form could not show the new amount. Refresh the page and enter the code again.",
          );
        }
      }
    } catch {
      setCouponError("Unable to check this scholarship code. Please try again.");
    } finally {
      setCouponLoading(false);
    }
  };

  const removeCoupon = async () => {
    setCouponError("");
    if (!paymentIntentId) {
      setAppliedCode(null);
      setDiscountCents(0);
      return;
    }
    setCouponLoading(true);
    try {
      const response = await fetch("/api/stripe/apply-coupon", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentIntentId, clear: true }),
      });
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setCouponError(data?.error ?? "Unable to remove this scholarship code. Please try again.");
        return;
      }
      if (discountCents > 0 && discountCents < totalCents) {
        const refreshed = await paymentFormRef.current?.refreshAmount();
        if (refreshed && !refreshed.ok) {
          setCouponError(refreshed.error);
          return;
        }
      }
      setAppliedCode(null);
      setDiscountCents(0);
      onReadyChange?.(Boolean(clientSecret && elementReady));
    } catch {
      setCouponError("Unable to remove this scholarship code. Please try again.");
    } finally {
      setCouponLoading(false);
    }
  };

  return (
    <PaymentSection
      playerCount={playerCount}
      totalCents={totalCents}
      amountDueCents={amountDueCents}
      discountCents={discountCents}
      couponCode={appliedCode ?? undefined}
    >
      <div className="space-y-4">
        <div>
          <label
            htmlFor="scholarship-code"
            className="mb-1.5 block text-sm font-medium text-ink/80"
          >
            Scholarship code
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="scholarship-code"
              className="w-full rounded-xl border border-ink/15 bg-cloud px-4 py-3 text-ink outline-none transition-colors placeholder:text-ink/35 focus:border-magenta disabled:bg-ink/5"
              value={couponInput}
              onChange={(e) => {
                setCouponInput(e.target.value);
                if (couponError) setCouponError("");
              }}
              placeholder="Enter a one-time code"
              autoComplete="off"
              disabled={Boolean(appliedCode) || couponLoading}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (!appliedCode && couponInput.trim()) {
                    void applyCoupon();
                  }
                }
              }}
            />
            {appliedCode ? (
              <button
                type="button"
                onClick={() => void removeCoupon()}
                disabled={couponLoading}
                className="rounded-full border border-ink/20 px-5 py-3 text-sm font-semibold text-ink transition-colors hover:border-ink hover:bg-ink hover:text-paper disabled:opacity-60"
              >
                Remove
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void applyCoupon()}
                disabled={couponLoading || !couponInput.trim()}
                className="rounded-full bg-ink px-5 py-3 text-sm font-semibold text-cloud transition-colors hover:bg-magenta disabled:opacity-60"
              >
                {couponLoading ? "Checking…" : "Apply"}
              </button>
            )}
          </div>
          {couponError ? (
            <p className="mt-1.5 text-sm text-magenta-deep">{couponError}</p>
          ) : (
            <p className="mt-1.5 text-xs text-ink/50">
              Optional. A scholarship code can cover part or all of the registration fee.
            </p>
          )}
        </div>

        {scholarshipApplied ? (
          <p className="rounded-xl border border-magenta/20 bg-magenta/5 px-4 py-3 text-sm font-medium text-magenta-deep">
            Scholarship applied. No payment is due.
          </p>
        ) : appliedCode ? (
          <p className="rounded-xl border border-magenta/20 bg-magenta/5 px-4 py-3 text-sm font-medium text-magenta-deep">
            Scholarship applied. Your card will be charged the remaining balance.
          </p>
        ) : loading && !clientSecret ? (
          <p className="text-sm text-ink/50">Connecting to secure payment…</p>
        ) : paymentState === "processing" ? (
          <p className="rounded-xl border border-magenta/20 bg-magenta/5 px-4 py-3 text-sm text-ink/75">
            Your payment is processing. This page will not charge the card again.
            You can leave it open, or refresh in a few minutes for the confirmation.
          </p>
        ) : clientSecret ? (
          <div className="space-y-3">
            {elementError ? (
              <p className="text-sm text-magenta-deep">{elementError}</p>
            ) : null}
            <Elements
              stripe={stripePromise}
              options={{
                clientSecret,
                appearance: stripeAppearance,
              }}
            >
              <PaymentForm
                ref={paymentFormRef}
                paymentIntentId={paymentIntentId}
                onReadyChange={setElementReady}
                onLoadError={setElementError}
              />
            </Elements>
            {elementError ? (
              <button
                type="button"
                onClick={() => setSetupAttempt((attempt) => attempt + 1)}
                className="rounded-full border border-ink/20 px-5 py-2.5 text-sm font-semibold text-ink transition-colors hover:border-ink hover:bg-ink hover:text-paper"
              >
                Try again
              </button>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-magenta-deep">
              Payment form unavailable. Please try again, or contact info@1ball1game.org.
            </p>
            <button
              type="button"
              onClick={() => setSetupAttempt((attempt) => attempt + 1)}
              className="rounded-full border border-ink/20 px-5 py-2.5 text-sm font-semibold text-ink transition-colors hover:border-ink hover:bg-ink hover:text-paper"
            >
              Try again
            </button>
          </div>
        )}
      </div>
    </PaymentSection>
  );
});
