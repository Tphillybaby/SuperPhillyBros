import { timingSafeEqual } from "node:crypto";
import { trustedSchedule } from "@/lib/whatnot/scheduler";
import { channel } from "@/lib/whatnot/server";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  const header = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from("Bearer " + process.env.CRON_SECRET);
  if (
    !process.env.CRON_SECRET ||
    header.length !== expected.length ||
    !timingSafeEqual(header, expected)
  )
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  return poll();
}
export async function POST(request: Request) {
  if (!(await trustedSchedule(request.headers.get("authorization"))))
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  return poll();
}
async function poll() {
  if (!process.env.WHATNOT_API_KEY) return Response.json({ skipped: true });
  const seller = channel();
  try {
    const batch = await seller.batch();
    const orders = await seller.importOrders();
    return Response.json(
      { ...batch, orders },
      { status: batch.failed ? 503 : 200 },
    );
  } catch {
    return Response.json(
      { error: "Check Whatnot in Seller Studio." },
      { status: 503 },
    );
  }
}
