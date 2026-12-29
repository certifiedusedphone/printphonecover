import { notFound } from "next/navigation";
import Link from "next/link";
import { db, signedUrl } from "@/lib/server/db";
import { syncPayment } from "@/lib/server/payments";
import { Logo } from "@/components/Logo";
import { ClearCart } from "@/components/ClearCart";
import { cartOrders, cartNumber } from "@/lib/server/orders";
import { money, STATUS_LABEL, type OrderStatus } from "@/lib/shipping";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your order – PrintPhoneCover", robots: { index: false, follow: false } };

const FLOW: OrderStatus[] = ["pending", "paid", "printing", "shipped", "delivered"];

export default async function OrderPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ t?: string; paid?: string }> }) {
  const [params, searchParams] = await Promise.all([props.params, props.searchParams]);
  let { data: o } = await db().from("orders").select("*").eq("id", params.id).maybeSingle();
  if (!o || o.token !== searchParams.t) notFound();
  if ((await syncPayment(o))) ({ data: o } = await db().from("orders").select("*").eq("id", params.id).maybeSingle());
  if (!o) notFound();
  const cart = await cartOrders(o);
  const multi = cart.length > 1;
  const cases = await Promise.all(cart.map(async (c) => ({ ...c, preview: await signedUrl(c.preview_path) })));
  const preview = cases.find((c) => c.id === o!.id)?.preview ?? null;
  const total = cart.reduce((t, c) => t + c.total_cents, 0);
  const shipped = cart.find((c) => c.tracking_code);
  // Stripe redirects here right after payment; the webhook may land a few seconds later.
  const justPaid = searchParams.paid === "1" && o.status === "pending";
  const shown: OrderStatus = justPaid ? "paid" : o.status;
  const reached = FLOW.indexOf(shown);
  const pickup = o.fulfillment === "pickup";
  const where = `${o.ship_line1}${o.ship_line2 ? `, ${o.ship_line2}` : ""}, ${o.ship_city}, ${o.ship_state} ${o.ship_zip}`;

  return (
    <>
      <header className="top"><div className="wrap top-in"><Logo /><Link className="btn-ghost" href="/design">Design another</Link></div></header>
      <main className="wrap page" style={{ maxWidth: 860 }}>
        <div className="pane-head">
          {searchParams.paid === "1" && <ClearCart />}
          <span className="eyebrow">Order {cartNumber(o)}{multi ? ` · ${cart.length} cases` : ""}</span>
          <h1 style={{ fontSize: 32 }}>{shown === "refunded" ? "This order was refunded" : shown === "cancelled" ? "This order was cancelled" : shown === "pending" ? "Waiting for payment" : shown === "delivered" ? (pickup ? (multi ? "Picked up. Enjoy your cases!" : "Picked up. Enjoy your case!") : "Delivered") : pickup && shown === "shipped" ? (multi ? "Your cases are ready for pickup" : "Your case is ready for pickup") : multi ? "Thanks! Your cases are in the works." : "Thanks! Your case is in the works."}</h1>
          {justPaid && <p>Payment received. A confirmation email is on its way to {o.email}.</p>}
        </div>
        {shown !== "cancelled" && shown !== "refunded" && (
          <ol className="track" aria-label="Order status">
            {FLOW.map((s, i) => <li key={s} className={i <= reached ? "on" : ""}>{pickup && s === "shipped" ? "Ready" : pickup && s === "delivered" ? "Picked up" : STATUS_LABEL[s]}</li>)}
          </ol>
        )}
        {multi && (
          <div className="box">
            <div className="cart-grid">
              {cases.map((c) => (
                <figure key={c.id}>
                  {c.preview ? <img src={c.preview} alt={`Case for ${c.device_name}`} /> : <div />}
                  <figcaption><b>{c.device_name}</b><br /><span className="note">{c.product_name}</span>{c.status === "refunded" || c.status === "cancelled" ? <><br /><span className={`status ${c.status}`}>{STATUS_LABEL[c.status as OrderStatus]}</span></> : null}</figcaption>
                </figure>
              ))}
            </div>
          </div>
        )}
        <div className={multi ? "box" : "box split"}>
          {!multi && (preview ? <img src={preview} alt="Your case design" /> : <div />)}
          <dl className="specs-list">
            {!multi && <><dt>Case</dt><dd>{o.product_name}</dd>
            <dt>Phone</dt><dd>{o.device_name}</dd></>}
            {pickup ? (<>
              <dt>Pick up at</dt><dd><b>{o.pickup_location_name}</b><br />{where}<br /><a href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(where)}`} target="_blank" rel="noreferrer">Directions</a></dd>
              <dt>Name</dt><dd>{o.ship_name}</dd>
            </>) : (<>
              <dt>Ship to</dt><dd>{o.ship_name}<br />{o.ship_line1}{o.ship_line2 ? `, ${o.ship_line2}` : ""}<br />{o.ship_city}, {o.ship_state} {o.ship_zip}</dd>
            </>)}
            <dt>Total</dt><dd>{money(total)}</dd>
            {shipped && (<><dt>Tracking</dt><dd><a href={shipped.tracking_url ?? "#"} target="_blank" rel="noreferrer">{shipped.carrier ?? "USPS"} {shipped.tracking_code}</a></dd></>)}
          </dl>
        </div>
        <p className="note">Bookmark this page to check your order. We also email you when {multi ? "they" : "it"} {pickup ? (multi ? "are ready for pickup" : "is ready for pickup") : multi ? "ship" : "ships"}.</p>
      </main>
    </>
  );
}
