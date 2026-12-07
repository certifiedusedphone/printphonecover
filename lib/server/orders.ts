import "server-only";
import { db } from "./db";
import { emails } from "./email";
import { getSettings } from "./settings";
import type { OrderStatus } from "@/lib/shipping";

const stampColumn: Partial<Record<OrderStatus, string>> = {
  paid: "paid_at", printing: "printing_at", shipped: "shipped_at", delivered: "delivered_at",
};

/** Moves an order to a new status, records the event and sends the matching email. */
export async function setStatus(orderId: string, status: OrderStatus, extra: Record<string, unknown> = {}, note?: string) {
  const patch: Record<string, unknown> = { status, ...extra };
  const col = stampColumn[status]; if (col) patch[col] = new Date().toISOString();
  const { data: order, error } = await db().from("orders").update(patch).eq("id", orderId).select("*").single();
  if (error) throw error;
  await db().from("order_events").insert({ order_id: orderId, status, note: note ?? null });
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

export function newOrderNumber() {
  const d = new Date();
  const ymd = String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, "0") + String(d.getUTCDate()).padStart(2, "0");
  return `PPC-${ymd}-${Math.floor(1000 + Math.random() * 9000)}`;
}

export function newToken() {
  const b = new Uint8Array(18); crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
