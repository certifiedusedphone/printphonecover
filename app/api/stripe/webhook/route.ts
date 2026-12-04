import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { stripe, cryptoProvider } from "@/lib/server/stripe";
import { applyPaidSession } from "@/lib/server/payments";

// In Stripe → Developers → Webhooks, send these events to https://printphonecover.com/api/stripe/webhook:
// checkout.session.completed, checkout.session.async_payment_succeeded
export async function POST(req: Request) {
  const sig = req.headers.get("stripe-signature");
  const raw = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe().webhooks.constructEventAsync(raw, sig || "", process.env.STRIPE_WEBHOOK_SECRET || "", undefined, cryptoProvider);
  } catch (e) {
    return NextResponse.json({ error: "Bad signature" }, { status: 400 });
  }

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    await applyPaidSession(event.data.object as Stripe.Checkout.Session);
  }
  return NextResponse.json({ received: true });
}
