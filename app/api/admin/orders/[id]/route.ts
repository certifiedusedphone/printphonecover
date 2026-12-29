import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { setStatus, setStatusMany, cartOrders } from "@/lib/server/orders";
import { getRates, buyRate } from "@/lib/server/easypost";
import { adminDenied } from "@/lib/server/require-admin";
import { syncPayment } from "@/lib/server/payments";
import { stripe } from "@/lib/server/stripe";
import { money } from "@/lib/shipping";
import type Stripe from "stripe";

type Action =
  | { action: "check_payment" }
  | { action: "refund" }
  | { action: "printing" }
  | { action: "ready_pickup" }
  | { action: "confirm_marketplace" }
  | { action: "get_rates" }
  | { action: "buy_rate"; shipment_id: string; rate_id: string }
  | { action: "manual_ship"; tracking_code: string }
  | { action: "delivered" }
  | { action: "cancel" }
  | { action: "reopen" };

/** Works out the carrier from a tracking number typed in by hand. */
function trackingFor(code: string) {
  const c = code.toUpperCase();
  if (c.startsWith("1Z")) return { carrier: "UPS", tracking_code: c, tracking_url: `https://www.ups.com/track?tracknum=${c}` };
  if (/^\d{12}$|^\d{15}$/.test(c)) return { carrier: "FedEx", tracking_code: c, tracking_url: `https://www.fedex.com/fedextrack/?trknbr=${c}` };
  return { carrier: "USPS", tracking_code: c, tracking_url: `https://tools.usps.com/go/TrackConfirmAction?tLabels=${c}` };
}

export async function POST(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const denied = await adminDenied(); if (denied) return denied;
  const body = (await req.json()) as Action;
  const { data: o } = await db().from("orders").select("*").eq("id", params.id).single();
  if (!o) return NextResponse.json({ error: "Order not found." }, { status: 404 });
  // Cases paid together ship together: shipping steps move every active case in the cart.
  const cart = await cartOrders(o);
  const active = cart.filter((c) => !["cancelled", "refunded"].includes(c.status));
  const toShip = () => {
    const waiting = active.filter((c) => c.status !== "paid" && c.status !== "printing");
    if (waiting.length) throw new Error(`Case ${waiting.map((c) => c.number).join(", ")} isn't ready to ship (${waiting.map((c) => c.status).join(", ")}).`);
    return active.map((c) => c.id);
  };

  try {
    switch (body.action) {
      case "check_payment": {
        if (o.status !== "pending") throw new Error("This order is already past Pending.");
        if (!o.stripe_session_id) throw new Error("The customer never reached the Stripe payment page.");
        const paid = await syncPayment(o, "Payment confirmed with Stripe by admin");
        if (!paid) throw new Error("Stripe says this order was not paid yet (the customer may have left checkout).");
        break;
      }
      case "refund": {
        if (!["paid", "printing", "shipped", "delivered"].includes(o.status)) throw new Error("Only paid orders can be refunded.");
        if (!o.stripe_payment_intent) throw new Error("This order wasn't paid through Stripe. Refund it on Amazon or TikTok.");
        // Make sure the database knows the "refunded" status before any money moves.
        const { error: statusMissing } = await db().from("orders").select("id").eq("status", "refunded").limit(1);
        if (statusMissing) throw new Error("Refunds aren't set up yet: run supabase/refunds.sql in the Supabase SQL Editor first. Nothing was refunded.");
        const pi = await stripe().paymentIntents.retrieve(o.stripe_payment_intent, { expand: ["latest_charge"] });
        const charge = pi.latest_charge as Stripe.Charge | null;
        const left = charge ? charge.amount - charge.amount_refunded : 0;
        // In a multi-case order only this case's share goes back; the other cases stay paid.
        const amount = Math.min(left, o.total_cents);
        let note = "Already refunded in Stripe";
        if (amount > 0) {
          await stripe().refunds.create(
            { payment_intent: pi.id, amount, reason: "requested_by_customer", metadata: { order_id: o.id, order_number: o.number } },
            { idempotencyKey: `refund-${o.id}` },
          );
          note = `Refunded ${money(amount)} to the customer's card in Stripe`;
        }
        await setStatus(o.id, "refunded", {}, note);
        break;
      }
      case "printing":
        if (o.status !== "paid") throw new Error("Only paid orders can move to Printing.");
        await setStatus(o.id, "printing", {}, "Sent to machine");
        break;
      case "confirm_marketplace": {
        if (!o.channel || o.channel === "web" || o.status !== "pending") throw new Error("Only new marketplace orders can be confirmed.");
        const { data: files } = await db().storage.from("orders").list(o.id);
        if (!files?.some((f) => f.name === "print.png")) throw new Error("The print file didn't upload. Try again.");
        await setStatus(o.id, "paid", {}, `${o.channel === "amazon" ? "Amazon" : "TikTok"} order ${o.channel_order_id} entered by admin`);
        if (o.variant_id) await db().rpc("decrement_stock", { v_id: o.variant_id });
        break;
      }
      case "ready_pickup":
        if (o.fulfillment !== "pickup") throw new Error("This order ships by mail.");
        if (o.status !== "printing" && o.status !== "paid") throw new Error("Print the case first.");
        await setStatusMany(toShip(), "shipped", {}, `Ready for pickup at ${o.pickup_location_name ?? "store"}`);
        break;
      case "get_rates": {
        if (o.fulfillment === "pickup") throw new Error("This is a pickup order. Use Ready for pickup.");
        if (o.status !== "printing" && o.status !== "paid") throw new Error("Print the case before buying a label.");
        const n = toShip().length;
        const r = await getRates({ name: o.ship_name, line1: o.ship_line1, line2: o.ship_line2 ?? "", city: o.ship_city, state: o.ship_state, zip: o.ship_zip, email: o.email, phone: o.phone }, n);
        if (!r.rates.length) throw new Error(`No carrier returned a rate. ${r.notes.join(" ")}`.trim());
        return NextResponse.json({ ok: true, ...r });
      }
      case "buy_rate": {
        if (o.fulfillment === "pickup") throw new Error("This is a pickup order. Use Ready for pickup.");
        if (o.status !== "printing" && o.status !== "paid") throw new Error("Print the case before buying a label.");
        if (o.tracking_code) throw new Error("A label was already bought for this order.");
        if (!body.shipment_id || !body.rate_id) throw new Error("Pick a rate first.");
        const ids = toShip();
        const label = await buyRate(body.shipment_id, body.rate_id);
        await setStatusMany(ids, "shipped", {
          easypost_shipment_id: label.shipmentId, carrier: label.carrier, tracking_code: label.trackingCode,
          tracking_url: label.trackingUrl, label_url: label.labelUrl,
        }, `${label.carrier} ${label.service} label, cost ${(label.costCents / 100).toFixed(2)}${ids.length > 1 ? ` (one package, ${ids.length} cases)` : ""}`);
        return NextResponse.json({ ok: true, labelUrl: label.labelUrl });
      }
      case "manual_ship": {
        const code = (body.tracking_code || "").replace(/\s/g, "");
        if (!code) throw new Error("Enter a tracking number.");
        await setStatusMany(toShip(), "shipped", {
          ...trackingFor(code),
        }, `Shipped with a ${trackingFor(code).carrier} label bought outside the site`);
        break;
      }
      case "delivered":
        if (o.status !== "shipped") throw new Error("Only shipped or ready orders can be completed.");
        await setStatusMany(active.filter((c) => c.status === "shipped").map((c) => c.id), "delivered", {}, o.fulfillment === "pickup" ? "Picked up by customer" : "Marked delivered by admin");
        break;
      case "cancel":
        if (o.status === "shipped" || o.status === "delivered") throw new Error("This order already shipped.");
        await setStatus(o.id, "cancelled", {}, o.status === "pending" ? "Cancelled before payment" : "Cancelled by admin — refund in Stripe");
        break;
      case "reopen":
        if (o.status !== "printing") throw new Error("Only Printing orders can go back to Paid.");
        await setStatus(o.id, "paid", {}, "Moved back to Paid (reprint)");
        break;
      default:
        throw new Error("Unknown action.");
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
