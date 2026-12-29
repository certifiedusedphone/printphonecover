import { NextResponse } from "next/server";
import { db, BUCKET } from "@/lib/server/db";
import { newOrderNumber, newToken } from "@/lib/server/orders";
import { SHIPPING, type Address, type ShippingKey } from "@/lib/shipping";

type Item = { variantId: string; design: unknown };
type Body = {
  /** Several cases in one payment. Older clients send a single variantId + design instead. */
  items?: Item[];
  variantId?: string;
  design?: unknown;
  email: string;
  phone?: string;
  address: Address;
  addressVerified: boolean;
  shipping: ShippingKey;
  fulfillment?: "ship" | "pickup";
  pickupLocationId?: string;
};

// Step 1 of checkout: create one pending order per case (grouped by cart_id when there are several)
// and hand back signed upload URLs so the browser uploads each print file and preview straight to storage.
export async function POST(req: Request) {
  try { return await create(req); } catch (e) {
    console.error("Order create failed:", (e as Error).message);
    return NextResponse.json({ error: "Could not create the order. Please try again." }, { status: 500 });
  }
}

async function create(req: Request) {
  const b = (await req.json()) as Body;
  const pickup = b.fulfillment === "pickup";
  const ship = pickup ? { cents: 0 } : SHIPPING[b.shipping];
  let a = b.address;
  if (!ship) return NextResponse.json({ error: "Choose a shipping option." }, { status: 400 });
  if (!b.email || !/^\S+@\S+\.\S+$/.test(b.email)) return NextResponse.json({ error: "Enter a valid email." }, { status: 400 });

  const s = db();
  let loc: { id: string; name: string; line1: string; line2: string | null; city: string; state: string; zip: string } | null = null;
  if (pickup) {
    if (!a?.name?.trim()) return NextResponse.json({ error: "Enter the name for pickup." }, { status: 400 });
    if (!b.phone?.trim()) return NextResponse.json({ error: "Enter a phone number so we can reach you about pickup." }, { status: 400 });
    const { data } = await s.from("locations").select("id,name,line1,line2,city,state,zip").eq("id", b.pickupLocationId ?? "").eq("active", true).eq("pickup", true).maybeSingle();
    if (!data) return NextResponse.json({ error: "That pickup location isn't available. Please choose another." }, { status: 400 });
    loc = data;
    // The order's address fields hold the pickup location, so labels and lists show where it goes.
    a = { name: a.name, line1: loc.line1, line2: loc.line2 ?? "", city: loc.city, state: loc.state, zip: loc.zip };
  } else if (!a?.name || !a.line1 || !a.city || !/^[A-Z]{2}$/.test(a.state) || !/^\d{5}(-\d{4})?$/.test(a.zip)) {
    return NextResponse.json({ error: "Please check the shipping address." }, { status: 400 });
  }

  const items: Item[] = b.items?.length ? b.items : b.variantId ? [{ variantId: b.variantId, design: b.design }] : [];
  if (!items.length) return NextResponse.json({ error: "Your cart is empty." }, { status: 400 });
  if (items.length > 10) return NextResponse.json({ error: "Up to 10 cases per order. Please split it into two orders." }, { status: 400 });

  const ids = [...new Set(items.map((i) => i.variantId))];
  const { data: vs, error } = await s.from("variants").select("id,price_cents,stock,active,devices(name),products(name,code)").in("id", ids);
  if (error) { console.error(error); return NextResponse.json({ error: "Could not create the order. Please try again." }, { status: 500 }); }
  type V = { id: string; price_cents: number; stock: number; active: boolean; devices: unknown; products: unknown };
  const byId = new Map<string, V>(((vs ?? []) as unknown as V[]).map((v): [string, V] => [v.id, v]));
  for (const id of ids) {
    const v = byId.get(id);
    const label = v ? `${(v.products as { name: string }).name} for ${(v.devices as { name: string }).name}` : "One of the cases";
    if (!v || !v.active) return NextResponse.json({ error: `${label} is no longer available. Remove it from your cart.` }, { status: 400 });
    const want = items.filter((i) => i.variantId === id).length;
    if (v.stock < want) return NextResponse.json({ error: v.stock <= 0 ? `${label} is out of stock right now.` : `Only ${v.stock} left of ${label}.` }, { status: 409 });
  }

  const multi = items.length > 1;
  const cartId = multi ? crypto.randomUUID() : null;
  const baseNumber = newOrderNumber();
  const common = {
    status: "pending", email: b.email.trim().toLowerCase(), phone: b.phone?.trim() || null,
    ship_name: a.name.trim(), ship_line1: a.line1.trim(), ship_line2: a.line2?.trim() || null,
    ship_city: a.city.trim(), ship_state: a.state, ship_zip: a.zip,
    address_verified: pickup ? true : !!b.addressVerified, shipping_method: pickup ? "pickup" : b.shipping,
    fulfillment: pickup ? "pickup" : "ship", pickup_location_id: loc?.id ?? null, pickup_location_name: loc?.name ?? null,
  };
  const orders = items.map((it, i) => {
    const v = byId.get(it.variantId)!;
    const device = v.devices as { name: string }, product = v.products as { name: string; code: string };
    const id = crypto.randomUUID();
    const shipCents = i === 0 ? ship.cents : 0; // shipping is charged once per cart
    return {
      ...common, id, token: newToken(),
      number: multi ? `${baseNumber}-${i + 1}` : baseNumber,
      ...(multi ? { cart_id: cartId, cart_position: i + 1, cart_size: items.length } : {}),
      variant_id: v.id, device_name: device.name, product_name: `${product.code} ${product.name}`,
      subtotal_cents: v.price_cents, shipping_cents: shipCents, total_cents: v.price_cents + shipCents,
      design: it.design ?? null,
      print_path: `${id}/print.png`, preview_path: `${id}/preview.jpg`,
    };
  });
  const ins = await s.from("orders").insert(orders);
  if (ins.error) {
    console.error(ins.error);
    const msg = multi && /cart_/.test(ins.error.message) ? "Multi-case orders aren't switched on yet. Please order one case at a time for now." : "Could not create the order. Please try again.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }

  const out: { orderId: string; token: string; uploads: { print: { path: string; token: string }; preview: { path: string; token: string } } }[] = [];
  for (const o of orders) {
    const [p1, p2] = await Promise.all([
      s.storage.from(BUCKET).createSignedUploadUrl(o.print_path),
      s.storage.from(BUCKET).createSignedUploadUrl(o.preview_path),
    ]);
    if (p1.error || p2.error) return NextResponse.json({ error: "Could not prepare the upload. Please try again." }, { status: 500 });
    out.push({ orderId: o.id, token: o.token, uploads: { print: { path: o.print_path, token: p1.data.token }, preview: { path: o.preview_path, token: p2.data.token } } });
  }
  // The first case leads the cart: checkout and the customer's order page use its id + token.
  return NextResponse.json({ orderId: out[0].orderId, token: out[0].token, uploads: out[0].uploads, orders: out });
}
