/**
 * @file route.ts
 * @description Raw-body pass-through for Stripe & Razorpay webhooks (`POST /api/billing/webhook`).
 */

import { NextResponse, type NextRequest } from "next/server";

export async function POST(req: NextRequest) {
  const base = process.env.FASTAPI_INTERNAL_URL?.trim();
  if (!base) {
    return NextResponse.json(
      { error: "FastAPI backend is not configured for billing webhooks." },
      { status: 503 },
    );
  }

  const rawBody = await req.arrayBuffer();
  const headers = new Headers();
  const ct = req.headers.get("content-type");
  if (ct) headers.set("content-type", ct);
  const stripeSig = req.headers.get("stripe-signature");
  if (stripeSig) headers.set("stripe-signature", stripeSig);
  const razorpaySig = req.headers.get("x-razorpay-signature");
  if (razorpaySig) headers.set("x-razorpay-signature", razorpaySig);
  const razorpayEvt = req.headers.get("x-razorpay-event-id");
  if (razorpayEvt) headers.set("x-razorpay-event-id", razorpayEvt);

  const upstream = await fetch(
    `${base.replace(/\/+$/, "")}/api/billing/webhook`,
    {
      method: "POST",
      headers,
      body: rawBody,
    },
  );
  const text = await upstream.text();
  return new NextResponse(text, {
    status: upstream.status,
    headers: {
      "content-type":
        upstream.headers.get("content-type") ?? "application/json",
    },
  });
}
