import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { setStatusMany } from "@/lib/server/orders";
import { getTracker } from "@/lib/server/easypost";

// In EasyPost → Webhooks, add: https://printphonecover.com/api/easypost/webhook
// The tracker in the call is re-read from EasyPost with our API key, so a fake call can't change orders.
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  if (body?.description !== "tracker.updated" || typeof body?.result?.id !== "string") return NextResponse.json({ received: true });

  let tracker;
  try { tracker = await getTracker(body.result.id); }
  catch { return NextResponse.json({ error: "Could not confirm tracker with EasyPost" }, { status: 400 }); }

  if (tracker.status === "delivered" && tracker.tracking_code) {
    // One package can hold several cases from the same cart; they all share this tracking number.
    const { data: rows } = await db().from("orders").select("id,status").eq("tracking_code", tracker.tracking_code).eq("status", "shipped");
    if (rows?.length) await setStatusMany(rows.map((r) => r.id), "delivered", {}, "Carrier shows delivered");
  }
  return NextResponse.json({ received: true });
}

export function GET() {
  return NextResponse.json({ ok: true, endpoint: "easypost-webhook" });
}
