import { ready } from "./ready";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { ChannelError, numericId } from "./api";
import type { WhatnotSync } from "./sync";

export const dispatchInput = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("label"),
    order: numericId,
    shipment: numericId,
  }),
  z.strictObject({
    kind: z.literal("track"),
    order: numericId,
    shipment: numericId,
    carrier: z.enum(["usps", "ups", "fedex", "dhl"]),
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9 -]{5,80}$/),
  }),
]);

export async function orderDetails(seller: WhatnotSync, id: string) {
  await seller.account();
  const order = await seller.api.order(id);
  if (order.id !== id) throw new ChannelError("Unable to verify this order.");
  await seller.saveOrders([order]);
  const items = await seller.api.items(id);
  if (items.some((i) => i.order_id !== id))
    throw new ChannelError("Unable to verify the order items.");
  const shipments = [];
  for (const shipmentId of new Set(items.map((i) => i.shipment_id))) {
    if (!shipmentId) continue;
    const shipment = await seller.api.shipment(shipmentId);
    if (shipment.id !== shipmentId)
      throw new ChannelError("Unable to verify the shipment.");
    const [request] = await seller.db<{ operation: string }>(
      sql`select operation from public.whatnot_dispatch where shipment_id=${shipmentId}`,
    );
    shipments.push({ ...shipment, request: request?.operation });
  }
  return { order, items, shipments };
}
export type Details = Awaited<ReturnType<typeof orderDetails>>;

export async function dispatch(
  seller: WhatnotSync,
  action: z.infer<typeof dispatchInput>,
) {
  const details = await orderDetails(seller, action.order);
  const parcel = details.shipments.find((s) => s.id === action.shipment);
  if (!parcel || !ready(parcel, details.order.status))
    throw new ChannelError(
      "Shipment unavailable or already requested. Refresh the order and check Seller Hub.",
    );
  const ids = details.items
    .filter((i) => i.shipment_id === parcel.id)
    .map((i) => i.id);
  if (action.kind === "track") {
    const all = await seller.api.shipmentItems(parcel.id);
    if (
      !ids.length ||
      all.length !== ids.length ||
      all.some(
        (i) =>
          i.shipment_id !== parcel.id ||
          !i.order_item_id ||
          !ids.includes(i.order_item_id),
      )
    )
      throw new ChannelError(
        "Use Seller Hub to add tracking to a package containing multiple orders.",
      );
  }
  const [claim] = await seller.db(
    sql`insert into public.whatnot_dispatch(shipment_id,operation) values(${parcel.id},${action.kind}) on conflict do nothing returning shipment_id`,
  );
  if (!claim)
    throw new ChannelError(
      "Already requested. Check Whatnot before taking further action.",
    );
  try {
    if (action.kind === "label") await seller.api.label(parcel.id);
    else await seller.api.track(ids, action.carrier, action.code);
  } catch (e) {
    // Only a definitive rejection is safe to retry. Never buy a second label
    // automatically after a timeout or an ambiguous response.
    if (
      e instanceof ChannelError &&
      [400, 401, 403, 404, 409, 422, 429].includes(e.status)
    ) {
      await seller.db(
        sql`delete from public.whatnot_dispatch where shipment_id=${parcel.id}`,
      );
      throw e;
    }
    throw new ChannelError(
      "Whatnot didn’t confirm this request. Check the shipment in Seller Hub before retrying.",
    );
  }
}
