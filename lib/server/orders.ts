import "server-only";
import { db } from "./db";
import { emails } from "./email";
import { getSettings } from "./settings";
import type { OrderStatus } from "@/lib/shipping";

const stampColumn: Partial<Record<OrderStatus, string>> = {
  paid: "paid_at", printing: "printing_at", shipped: "shipped_at", delivered: "delivered_at",
};

/** Moves an order to a new status, records the event and sends the matching email. */
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function setStatus(orderId: string, status: OrderStatus, extra: Record<string, unknown> = {}, note?: string, opts: { quiet?: boolean } = {}) {
  const patch: Record<string, unknown> = { status, ...extra };
  const col = stampColumn[status]; if (col) patch[col] = new Date().toISOString();
  const { data: order, error } = await db().from("orders").update(patch).eq("id", orderId).select("*").single();
  if (error) throw error;
  await db().from("order_events").insert({ order_id: orderId, status, note: note ?? null });
  if (opts.quiet) return order;
  // Amazon/TikTok buyers are contacted only through the marketplace, never by our emails.
  const skipEmail = (order.channel && order.channel !== "web") || !order.email;
  if (!skipEmail) try {
    if (status === "paid") await emails.paid(order);
    if (status === "shipped") await emails.shipped(order);
    if (status === "delivered") await emails.delivered(order);
    if (status === "refunded") await emails.refunded(order);
  } catch (e) { console.error("email error", e); }
  // Tell the shop about every new paid website order.
  if (status === "paid" && (!order.channel || order.channel === "web")) try {
    const to = process.env.NOTIFY_EMAIL || (await getSettings()).contact_email;
    if (to) await emails.newOrderAlert(order, to);
  } catch (e) { console.error("alert email error", e); }
  return order;
}

/** All orders paid together with this one (just [o] for a single-case order), in cart order. */
export async function cartOrders(o: Row): Promise<Row[]> {
  if (!o.cart_id) return [o];
  const { data } = await db().from("orders").select("*").eq("cart_id", o.cart_id).order("cart_position");
  return data?.length ? data : [o];
}

/** Moves several orders of one cart together and sends ONE email for the whole cart. */
export async function setStatusMany(ids: string[], status: OrderStatus, extra: Record<string, unknown> = {}, note?: string) {
  if (ids.length === 1) return [await setStatus(ids[0], status, extra, note)];
  const out: Row[] = [];
  for (const id of ids) out.push(await setStatus(id, status, extra, note, { quiet: true }));
  await notifyCart(out, status);
  return out;
}

/** One customer email (and one shop alert when paid) for a cart that changed status together. */
export async function notifyCart(orders: Row[], status: OrderStatus) {
  if (!orders.length) return;
  const sorted = [...orders].sort((a, b) => (a.cart_position ?? 0) - (b.cart_position ?? 0));
  const lead = sorted[0];
  const web = !lead.channel || lead.channel === "web";
  if (web && lead.email) try {
    if (status === "paid") await emails.cartPaid(sorted);
    if (status === "shipped") await emails.cartShipped(sorted);
    if (status === "delivered") await emails.cartDelivered(sorted);
  } catch (e) { console.error("email error", e); }
  if (status === "paid" && web) try {
    const to = process.env.NOTIFY_EMAIL || (await getSettings()).contact_email;
    if (to) await emails.cartAlert(sorted, to);
  } catch (e) { console.error("alert email error", e); }
}

/** Order number customers see for a cart: PPC-261229-1234 (cases are -1, -2, … in the admin). */
export const cartNumber = (o: { number: string; cart_size?: number | null }) => ((o.cart_size ?? 1) > 1 ? o.number.replace(/-\d+$/, "") : o.number);

export function newOrderNumber() {
  const d = new Date();
  const ymd = String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, "0") + String(d.getUTCDate()).padStart(2, "0");
  return `PPC-${ymd}-${Math.floor(1000 + Math.random() * 9000)}`;
}

export function newToken() {
  const b = new Uint8Array(18); crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
