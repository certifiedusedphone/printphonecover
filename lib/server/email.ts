import "server-only";
import { money } from "@/lib/shipping";

// Order emails through Resend. If RESEND_API_KEY is missing, emails are skipped (logged).
async function send(to: string, subject: string, html: string) {
  const key = process.env.RESEND_API_KEY, from = process.env.EMAIL_FROM;
  if (!key || !from) { console.warn("Email skipped (Resend not configured):", subject); return; }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject, html }),
  });
  if (!res.ok) console.error("Email failed", res.status, await res.text());
}

type O = { id: string; number: string; token: string; email: string; ship_name: string; device_name: string; product_name: string; total_cents: number; tracking_url?: string | null; tracking_code?: string | null; carrier?: string | null;
  fulfillment?: string | null; pickup_location_name?: string | null; ship_line1?: string; ship_line2?: string | null; ship_city?: string; ship_state?: string; ship_zip?: string };
const place = (o: O) => `${o.pickup_location_name ?? "our store"}, ${o.ship_line1}${o.ship_line2 ? `, ${o.ship_line2}` : ""}, ${o.ship_city}, ${o.ship_state} ${o.ship_zip}`;

const site = () => process.env.NEXT_PUBLIC_SITE_URL || "https://printphonecover.com";
const link = (o: O) => `${site()}/order/${o.id}?t=${o.token}`;
const wrap = (body: string) => `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#17141C;line-height:1.5">
<p style="font-weight:bold;font-size:18px">PrintPhoneCover</p>${body}
<p style="color:#675F70;font-size:13px">Questions? Just reply to this email.</p></div>`;

const sum = (os: O[]) => os.reduce((t, o) => t + o.total_cents, 0);
const base = (o: O & { cart_size?: number | null }) => ((o.cart_size ?? 1) > 1 ? o.number.replace(/-\d+$/, "") : o.number);
const items = (os: O[]) => `<ul style="padding-left:18px">${os.map((o) => `<li><b>${o.product_name}</b> for ${o.device_name}</li>`).join("")}</ul>`;
const shipTo = (o: O) => o.fulfillment === "pickup" ? `Pickup at ${place(o)}` : `Ship to ${o.ship_line1}${o.ship_line2 ? `, ${o.ship_line2}` : ""}, ${o.ship_city}, ${o.ship_state} ${o.ship_zip}`;

export const emails = {
  cartAlert: (os: (O & { phone?: string | null })[], to: string) => send(to, `New order ${base(os[0])} – ${os.length} cases, ${money(sum(os))}`, wrap(
    `<p><b>New paid order with ${os.length} cases!</b></p>${items(os)}
     <p>Total: ${money(sum(os))}</p>
     <p>Customer: ${os[0].ship_name}<br>${os[0].email}${os[0].phone ? `<br>${os[0].phone}` : ""}</p>
     <p>${shipTo(os[0])}</p>
     <p><a href="${site()}/admin/orders/${os[0].id}">Open in admin</a></p>`)),
  cartPaid: (os: O[]) => send(os[0].email, `Order ${base(os[0])} confirmed`, wrap(
    `<p>Hi ${os[0].ship_name.split(" ")[0]}, thanks for your order of ${os.length} cases!</p>${items(os)}
     <p>Total: ${money(sum(os))}</p>
     <p>${os[0].fulfillment === "pickup" ? `We print your cases and email you when they're ready to pick up at ${place(os[0])}.` : "We print your cases and send them together in one package. You'll get another email with tracking when it ships."}</p>
     <p><a href="${link(os[0])}">View your order</a></p>`)),
  cartShipped: (os: O[]) => os[0].fulfillment === "pickup" ? send(os[0].email, `Order ${base(os[0])} is ready for pickup`, wrap(
    `<p>Your ${os.length} custom cases are ready!</p>${items(os)}
     <p>Pick them up at <b>${place(os[0])}</b>.</p>
     <p>Show order number <b>${base(os[0])}</b> when you arrive.</p>
     <p><a href="${link(os[0])}">View your order</a></p>`)) : send(os[0].email, `Order ${base(os[0])} has shipped`, wrap(
    `<p>Your ${os.length} custom cases are on their way in one package.</p>${items(os)}
     <p>${os[0].carrier ?? "USPS"} tracking: <a href="${os[0].tracking_url}">${os[0].tracking_code}</a></p>
     <p><a href="${link(os[0])}">View your order</a></p>`)),
  cartDelivered: (os: O[]) => send(os[0].email, os[0].fulfillment === "pickup" ? `Order ${base(os[0])} picked up` : `Order ${base(os[0])} was delivered`, wrap(
    `<p>${os[0].fulfillment === "pickup" ? "Thanks for picking up your order." : "The carrier shows your package as delivered."} Enjoy your new cases!</p>
     <p><a href="${link(os[0])}">View your order</a></p>`)),
  newOrderAlert: (o: O & { phone?: string | null }, to: string) => send(to, `New order ${o.number} – ${money(o.total_cents)}`, wrap(
    `<p><b>New paid order!</b></p>
     <p><b>${o.product_name}</b> for ${o.device_name}<br>Total: ${money(o.total_cents)}</p>
     <p>Customer: ${o.ship_name}<br>${o.email}${o.phone ? `<br>${o.phone}` : ""}</p>
     <p>${o.fulfillment === "pickup" ? `Pickup at ${place(o)}` : `Ship to ${o.ship_line1}${o.ship_line2 ? `, ${o.ship_line2}` : ""}, ${o.ship_city}, ${o.ship_state} ${o.ship_zip}`}</p>
     <p><a href="${site()}/admin/orders/${o.id}">Open in admin</a></p>`)),
  paid: (o: O) => send(o.email, `Order ${o.number} confirmed`, wrap(
    `<p>Hi ${o.ship_name.split(" ")[0]}, thanks for your order!</p>
     <p><b>${o.product_name}</b> for ${o.device_name}<br>Total: ${money(o.total_cents)}</p>
     <p>${o.fulfillment === "pickup" ? `We print your case and email you when it's ready to pick up at ${place(o)}.` : "We print your case and send you another email with tracking when it ships."}</p>
     <p><a href="${link(o)}">View your order</a></p>`)),
  shipped: (o: O) => o.fulfillment === "pickup" ? send(o.email, `Order ${o.number} is ready for pickup`, wrap(
    `<p>Your custom case is ready!</p>
     <p>Pick it up at <b>${place(o)}</b>.</p>
     <p>Show order number <b>${o.number}</b> when you arrive.</p>
     <p><a href="${link(o)}">View your order</a></p>`)) : send(o.email, `Order ${o.number} has shipped`, wrap(
    `<p>Your custom case is on its way.</p>
     <p>${o.carrier ?? "USPS"} tracking: <a href="${o.tracking_url}">${o.tracking_code}</a></p>
     <p><a href="${link(o)}">View your order</a></p>`)),
  refunded: (o: O) => send(o.email, `Order ${o.number} refunded`, wrap(
    `<p>Hi ${o.ship_name.split(" ")[0]}, we've refunded ${money(o.total_cents)} for your ${o.device_name} case to your original payment method.</p>
     <p>It can take 5–10 business days to show on your statement.</p>`)),
  delivered: (o: O) => send(o.email, o.fulfillment === "pickup" ? `Order ${o.number} picked up` : `Order ${o.number} was delivered`, wrap(
    `<p>${o.fulfillment === "pickup" ? "Thanks for picking up your order." : "The carrier shows your package as delivered."} Enjoy your new case!</p>
     <p><a href="${link(o)}">View your order</a></p>`)),
};
