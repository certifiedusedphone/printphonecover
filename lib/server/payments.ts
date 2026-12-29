import "server-only";
import type Stripe from "stripe";
import { stripe } from "./stripe";
import { db } from "./db";
import { setStatus, notifyCart } from "./orders";

/** Marks pending orders Paid if their Stripe Checkout session was paid. Handles a single case or a
 *  whole cart (every case in the cart is its own order, paid in one session). Safe to call many times. */
export async function applyPaidSession(session: Stripe.Checkout.Session, note = "Paid through Stripe") {
  const orderId = session.metadata?.order_id;
  const cartId = session.metadata?.cart_id;
  if (!orderId || session.payment_status !== "paid") return false;

  const q = db().from("orders").select("id,status,variant_id,subtotal_cents,shipping_cents,cart_position");
  const { data: rows } = cartId ? await q.eq("cart_id", cartId).order("cart_position") : await q.eq("id", orderId);
  const pending = (rows ?? []).filter((o) => o.status === "pending");
  if (!pending.length) return false;

  const intent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  const tax = session.total_details?.amount_tax ?? 0;

  if (!cartId) {
    const o = pending[0];
    await setStatus(o.id, "paid", { stripe_payment_intent: intent, tax_cents: tax, total_cents: session.amount_total ?? undefined }, note);
    if (o.variant_id) await db().rpc("decrement_stock", { v_id: o.variant_id });
    return true;
  }

  // Split the tax across the cases by price, so each case's total (and refund) is right.
  const all = rows ?? [];
  const subtotal = all.reduce((t, o) => t + o.subtotal_cents, 0) || 1;
  let given = 0;
  const share = new Map<string, number>();
  all.forEach((o, i) => {
    const t = i === all.length - 1 ? tax - given : Math.round((tax * o.subtotal_cents) / subtotal);
    given += t; share.set(o.id, t);
  });

  const updated: Record<string, unknown>[] = [];
  for (const o of pending) {
    const t = share.get(o.id) ?? 0;
    updated.push(await setStatus(o.id, "paid", {
      stripe_payment_intent: intent, tax_cents: t, total_cents: o.subtotal_cents + o.shipping_cents + t,
    }, `${note} (${all.length} cases in one payment)`, { quiet: true }));
    if (o.variant_id) await db().rpc("decrement_stock", { v_id: o.variant_id });
  }
  await notifyCart(updated, "paid");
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
