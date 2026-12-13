import "server-only";
import { after } from "next/server";
import { query, sql } from "../database";
import { SellerApi } from "./api";
import { WhatnotSync } from "./sync";

export function channel() {
  return new WhatnotSync(query, new SellerApi(process.env.WHATNOT_API_KEY));
}

export function pushChanges(productId?: string, orderId?: string) {
  if (!process.env.WHATNOT_API_KEY) return;
  after(async () => {
    try {
      const links = await query<{
        product_id: string;
      }>(sql`select product_id from public.whatnot_links where
        product_id=${productId ?? null}::uuid or product_id in (select product_id from public.order_items where order_id=${orderId ?? null}::uuid)`);
      const seller = channel();
      for (const l of links) await seller.sync(l.product_id).catch(() => {});
    } catch {
      console.error("Whatnot stock refresh deferred.");
    }
  });
}

// Only one storefront visit per minute can start a poll. Scheduled reconciliation
// and the Studio refresh also run without a shopper visiting the store.
export function refreshOnVisit() {
  if (!process.env.WHATNOT_API_KEY) return;
  after(async () => {
    try {
      const [due] =
        await query(sql`update public.whatnot_settings set next_poll=now()+interval '60 seconds'
        where seller_id is not null and next_poll<now() returning singleton`);
      if (!due) return;
      const seller = channel();
      await seller.batch();
      await seller.importOrders();
    } catch {
      console.error("Whatnot refresh deferred.");
    }
  });
}

export async function holdLinkedStock(orderId: string) {
  const links = await query<{ product_id: string }>(
    sql`select w.product_id from public.whatnot_links w join public.order_items i on i.product_id=w.product_id where i.order_id=${orderId} order by w.product_id`,
  );
  if (!links.length) return true;
  const [claim] = await query(
    sql`insert into public.whatnot_holds(order_id) values (${orderId}) on conflict do nothing returning order_id`,
  );
  if (!claim) return false;
  const seller = channel();
  try {
    for (const l of links) await seller.sync(l.product_id);
    return true;
  } catch {
    // No Stripe session has been opened for this new reservation.
    await query(sql`select public.release_order(${orderId}::uuid)`);
    pushChanges(undefined, orderId);
    return false;
  }
}
