import "server-only";
import type Stripe from "stripe";
import { stripe } from "./stripe";
import { db } from "./db";
import { setStatus } from "./orders";

/** Marks a pending order Paid if its Stripe Checkout session was paid. Safe to call many times. */
export async function applyPaidSession(session: Stripe.Checkout.Session, note = "Paid through Stripe") {
  const orderId = session.metadata?.order_id;
  if (!orderId || session.payment_status !== "paid") return false;
  const { data: o } = await db().from("orders").select("id,status,variant_id").eq("id", orderId).single();
  if (!o || o.status !== "pending") return false;
  await setStatus(o.id, "paid", {
    stripe_payment_intent: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id,
    tax_cents: session.total_details?.amount_tax ?? 0,
    total_cents: session.amount_total ?? undefined,
  }, note);
  if (o.variant_id) await db().rpc("decrement_stock", { v_id: o.variant_id });
  return true;
}

/** Asks Stripe directly whether a pending web order was paid (works even if the webhook never arrived). */
export async function syncPayment(o: { status: string; stripe_session_id?: string | null }, note?: string) {
  if (o.status !== "pending" || !o.stripe_session_id || !process.env.STRIPE_SECRET_KEY) return false;
  try {
    const session = await stripe().checkout.sessions.retrieve(o.stripe_session_id);
    return await applyPaidSession(session, note ?? "Paid through Stripe (checked with Stripe)");
  } catch (e) { console.error("Stripe check failed", e); return false; }
}
