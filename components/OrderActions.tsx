"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export function OrderActions({ id, status, labelUrl, pickup = false, refundable = false, total = "", chosen = "", cases = 1 }: { id: string; status: string; labelUrl: string | null; pickup?: boolean; refundable?: boolean; total?: string; chosen?: string; cases?: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [manual, setManual] = useState(false);
  const [code, setCode] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmRefund, setConfirmRefund] = useState(false);
  type Rate = { id: string; carrier: string; service: string; cents: number; days: number | null };
  const [rates, setRates] = useState<{ shipmentId: string; rates: Rate[] } | null>(null);

  async function loadRates() {
    setBusy("Getting rates…"); setErr("");
    const r = await fetch(`/api/admin/orders/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "get_rates" }) });
    const j = await r.json().catch(() => ({}));
    setBusy("");
    if (!r.ok) { setErr(j.error || "Could not get rates."); return; }
    setRates({ shipmentId: j.shipmentId, rates: j.rates });
  }
  const nice = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");

  async function run(action: string, extra: Record<string, string> = {}, label = "Working…") {
    setBusy(label); setErr("");
    const r = await fetch(`/api/admin/orders/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
    const j = await r.json().catch(() => ({}));
    setBusy("");
    if (!r.ok) { setErr(j.error || "That didn't work."); return; }
    if (j.labelUrl) window.open(j.labelUrl, "_blank");
    router.refresh();
  }

  return (
    <div className="pane" style={{ gap: 10 }}>
      {err && <p className="error">{err}</p>}
      <div className="row">
        {status === "pending" && <button className="btn" disabled={!!busy} onClick={() => run("check_payment", {}, "Checking Stripe…")}>{busy || "Check payment with Stripe"}</button>}
        {status === "paid" && <button className="btn" disabled={!!busy} onClick={() => run("printing", {}, "Updating…")}>Mark as Printing</button>}
        {(status === "printing" || status === "paid") && (pickup
          ? <button className="btn" disabled={!!busy} onClick={() => run("ready_pickup", {}, "Updating…")}>Mark ready for pickup</button>
          : <button className="btn" disabled={!!busy} onClick={loadRates}>{busy === "Getting rates…" ? busy : rates ? "Refresh shipping rates" : "Get shipping rates (USPS, UPS, FedEx)"}</button>)}
        {status === "printing" && <button className="btn-ghost" disabled={!!busy} onClick={() => run("reopen")}>Back to Paid (reprint)</button>}
        {status === "shipped" && <button className={pickup ? "btn" : "btn-ghost"} disabled={!!busy} onClick={() => run("delivered")}>{pickup ? "Mark picked up" : "Mark Delivered"}</button>}
        {labelUrl && <a className="btn-ghost" href={labelUrl} target="_blank" rel="noreferrer">Print shipping label</a>}
      </div>
      {!pickup && rates && (status === "printing" || status === "paid") && (
        <div className="box" style={{ padding: 0 }}>
          <table className="table" style={{ width: "100%" }}>
            <thead><tr><th>Carrier</th><th>Service</th><th>Delivery</th><th>Price</th><th></th></tr></thead>
            <tbody>
              {rates.rates.map((r, i) => (
                <tr key={r.id}>
                  <td><b>{r.carrier}</b></td>
                  <td>{nice(r.service)}{i === 0 && <> <span className="chip">Cheapest</span></>}{chosen && r.carrier === "USPS" && r.service === chosen && <> <span className="chip">Customer paid for this</span></>}</td>
                  <td>{r.days ? `${r.days} day${r.days === 1 ? "" : "s"}` : "—"}</td>
                  <td><b>${(r.cents / 100).toFixed(2)}</b></td>
                  <td><button className="mini" disabled={!!busy} onClick={() => run("buy_rate", { shipment_id: rates.shipmentId, rate_id: r.id }, "Buying label…")}>Buy</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note" style={{ padding: "8px 12px" }}>{cases > 1 && <><b>One package for all {cases} cases</b> (rates priced for {cases} cases). </>}Buying charges your EasyPost wallet, opens the label to print, marks the order Shipped and emails the customer tracking.</p>
        </div>
      )}
      {!pickup && (status === "printing" || status === "paid") && (
        manual ? (
          <div className="row">
            <div className="field" style={{ flex: 1 }}><label htmlFor="trk">Tracking number (USPS, UPS or FedEx label bought elsewhere)</label><input id="trk" value={code} onChange={(e) => setCode(e.target.value)} /></div>
            <button className="btn-ghost" disabled={!!busy || !code} onClick={() => run("manual_ship", { tracking_code: code })} style={{ alignSelf: "end" }}>Save & mark Shipped</button>
          </div>
        ) : <button className="mini" style={{ alignSelf: "start" }} onClick={() => setManual(true)}>I bought the label somewhere else</button>
      )}
      {refundable && ["paid", "printing", "shipped", "delivered"].includes(status) && (
        confirmRefund ? (
          <div className="row"><span className="note">Refund {total} to the customer's card{cases > 1 ? " for this case only (the other cases stay paid)" : ""}? This can't be undone. Stripe keeps its original fee.</span>
            <button className="mini danger" disabled={!!busy} onClick={() => run("refund", {}, "Refunding…")}>{busy || "Yes, refund"}</button><button className="mini" onClick={() => setConfirmRefund(false)}>Keep it</button></div>
        ) : <button className="mini danger" style={{ alignSelf: "start" }} onClick={() => setConfirmRefund(true)}>Refund {total}</button>
      )}
      {status !== "shipped" && status !== "delivered" && status !== "cancelled" && status !== "refunded" && (
        confirmCancel ? (
          <div className="row"><span className="note">Cancel this order? Refund the payment in Stripe afterwards.</span>
            <button className="mini danger" onClick={() => run("cancel")}>Yes, cancel</button><button className="mini" onClick={() => setConfirmCancel(false)}>Keep it</button></div>
        ) : <button className="mini danger" style={{ alignSelf: "start" }} onClick={() => setConfirmCancel(true)}>Cancel order</button>
      )}
    </div>
  );
}
