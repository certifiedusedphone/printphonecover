import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { stripe, cryptoProvider } from "@/lib/server/stripe";
import { applyPaidSession } from "@/lib/server/payments";

// In Stripe → Developers → Webhooks, send these events to https://printphonecover.com/api/stripe/webhook:
// checkout.session.completed, checkout.session.async_payment_succeeded
//
// The event is trusted in one of two ways:
//  1. its signature matches STRIPE_WEBHOOK_SECRET (several secrets may be given, comma-separated), or
//  2. if the signature doesn't match (wrong/missing secret), we fetch the same event id straight from
//     Stripe's API with our secret key. Only Stripe can return it, so a fake request can't mark orders paid.
async function readEvent(raw: string, sig: string | null): Promise<Stripe.Event | null> {
  const secrets = (process.env.STRIPE_WEBHOOK_SECRET || "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const secret of secrets) {
    try { return await stripe().webhooks.constructEventAsync(raw, sig || "", secret, undefined, cryptoProvider); }
    catch { /* try the next secret */ }
  }
  console.warn(secrets.length ? "Stripe webhook: signature did not match STRIPE_WEBHOOK_SECRET" : "Stripe webhook: STRIPE_WEBHOOK_SECRET not set");
  try {
    const id = (JSON.parse(raw) as { id?: unknown }).id;
    if (typeof id !== "string" || !id.startsWith("evt_")) return null;
    return await stripe().events.retrieve(id);
  } catch (e) {
    console.error("Stripe webhook: could not confirm event with Stripe", e);
    return null;
  }
}

export async function POST(req: Request) {
  const raw = await req.text();
  const event = await readEvent(raw, req.headers.get("stripe-signature"));
  if (!event) return NextResponse.json({ error: "Could not verify event" }, { status: 400 });

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    try {
      await applyPaidSession(event.data.object as Stripe.Checkout.Session);
    } catch (e) {
      console.error("Stripe webhook: failed to update order", e);
      return NextResponse.json({ error: "Order update failed" }, { status: 500 });
    }
  }
  return NextResponse.json({ received: true });
}

// A browser visit (GET) just confirms the endpoint is reachable.
export function GET() {
  return NextResponse.json({ ok: true, endpoint: "stripe-webhook" });
}
