import { randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import type { Product } from "../types";
import {
  ChannelError,
  SellerApi,
  matchesPrice,
  listingBody,
  message,
  type Change,
  type RemoteOrder,
} from "./api";

export type ReadRows = <T extends Record<string, unknown>>(
  statement: SQL,
) => Promise<T[]>;
export type LinkRow = {
  product_id: string;
  remote_id: string | null;
  variant_id: string | null;
  profile: string | null;
  published: boolean;
  creating: boolean;
  last_qty: number;
  deficit: number;
  pending: (Change & { before: number }) | null;
  checked_at: string | null;
  problem: string | null;
};
export type ImportedOrder = {
  id: string;
  status: string;
  total: string;
  currency: string;
  ordered_at: string | null;
};
export type Preferences = {
  profiles: Record<string, string>;
  orders_at: string | null;
  orders_cursor: string | null;
  order_error: string | null;
};
export const pauseMessage = "Another sync is running. Try again shortly.";

export class WhatnotSync {
  private identity?: Promise<{ id: string; username: string }>;
  constructor(
    readonly db: ReadRows,
    readonly api: SellerApi,
  ) {}
  account() {
    return (this.identity ??= this.api.me().then(async (account) => {
      const [match] = await this.db(
        sql`update public.whatnot_settings set seller_id=${account.id} where seller_id is null or seller_id=${account.id} returning singleton`,
      );
      if (!match)
        throw new ChannelError(
          "This key belongs to a different Whatnot seller. Restore the original key before syncing.",
        );
      return { id: account.id, username: account.username };
    }));
  }
  async preferences() {
    return (
      await this.db<Preferences>(
        sql`select profiles,orders_at,orders_cursor,order_error from public.whatnot_settings`,
      )
    )[0];
  }
  async queue(id: string, profile: string) {
    await this.account();
    const shipping = await this.api.getProfile(profile);
    if (shipping.id !== profile || shipping.active === false)
      throw new ChannelError("Choose an active shipping profile.");
    const [inserted] = await this
      .db(sql`insert into public.whatnot_links(product_id,profile)
      select id,${profile} from public.products where id=${id} and active and stock>0
      on conflict do nothing returning product_id`);
    if (!inserted)
      throw new ChannelError(
        "Refresh the list and choose an unlinked, published item with stock.",
      );
    await this.sync(id);
  }
  async link(id: string, remote: string) {
    await this.account();
    const merch = await this.api.merchandising(remote);
    if (merch.transaction_type !== "buy_it_now")
      throw new ChannelError(
        "Only link a Buy It Now listing. Auctions keep their own price.",
      );
    const v = await this.api.single(remote);
    const [p] = await this.db<Product>(
      sql`select * from public.products where id=${id} and active`,
    );
    if (
      !p ||
      !matchesPrice(v.price, p.price_cents) ||
      p.stock !== v.inventory.available_quantity
    )
      throw new ChannelError(
        "Match the website price and quantity to Whatnot first. Whatnot shows " +
          (v.price ? v.price.currency + " " + v.price.amount : "no price") +
          " and " +
          v.inventory.available_quantity +
          " available.",
      );
    const [created] = await this
      .db(sql`insert into public.whatnot_links(product_id,remote_id,variant_id,published,last_qty,checked_at)
      select id,${remote},${v.id},true,stock,now() from public.products where id=${id} and active and stock=${p.stock} and price_cents=${p.price_cents}
      on conflict do nothing returning product_id`);
    if (!created)
      throw new ChannelError(
        "This product changed or is already linked. Refresh and try again.",
      );
  }

  async unlink(id: string) {
    await this.account();
    // Only a verified empty remote or an unstarted draft may be disconnected.
    // Never strand an in-flight checkout or an uncertain marketplace write.
    const [row] = await this
      .db(sql`delete from public.whatnot_links w using public.products p
      where w.product_id=p.id and p.id=${id} and not w.creating and w.lease is null
        and w.pending is null and w.deficit=0 and w.last_qty=0
        and (w.remote_id is null or (not p.active and w.problem is null))
        and not exists(select 1 from public.order_items i join public.orders o on i.order_id=o.id where i.product_id=p.id and o.status='pending')
      returning w.product_id`);
    if (!row)
      throw new ChannelError(
        "Wait for open checkouts and sync to finish. Archive the listing and verify zero Whatnot stock before unlinking.",
      );
  }

  // Never retry an ambiguous create. Recover the original by external_id instead.
  private async draft(p: Product, l: LinkRow, lease: string) {
    if (l.remote_id) return l.remote_id;
    if (!l.profile || !p.active || !p.stock)
      throw new ChannelError(
        "Waiting for a published product with available stock.",
      );
    listingBody(p, l.profile); // Validate before persisting an ambiguous-create marker.
    const matches = (await this.api.products()).filter(
      (item) => item.external_id === "spb:" + p.id,
    );
    if (matches.length === 1 && l.creating) return matches[0].id;
    if (matches.length || l.creating)
      throw new ChannelError(
        "Can’t confirm a unique draft. Check Whatnot for a previous creation before retrying.",
      );
    const [locked] = await this.db(
      sql`update public.whatnot_links set creating=true where product_id=${p.id} and lease=${lease} returning product_id`,
    );
    if (!locked) throw new ChannelError(pauseMessage);
    try {
      return (await this.api.create(p, l.profile)).id;
    } catch (error) {
      if (
        error instanceof ChannelError &&
        [400, 401, 403, 404, 422, 429].includes(error.status)
      )
        await this.db(
          sql`update public.whatnot_links set creating=false where product_id=${p.id} and lease=${lease}`,
        );
      throw error;
    }
  }

  async sync(id: string) {
    const lease = randomUUID();
    const [l] = await this
      .db<LinkRow>(sql`update public.whatnot_links set lease=${lease},lease_until=now()+interval '90 seconds'
      where product_id=${id} and (lease_until is null or lease_until<now()) returning *`);
    if (!l) throw new ChannelError(pauseMessage);
    try {
      await this.account();
      const [p] = await this.db<Product>(
        sql`select * from public.products where id=${id}`,
      );
      const remote = await this.draft(p, l, lease);
      if (!l.remote_id)
        await this.db(
          sql`update public.whatnot_links set remote_id=${remote},creating=false where product_id=${id} and lease=${lease}`,
        );
      const v = await this.api.single(remote);
      if (l.variant_id && v.id !== l.variant_id)
        throw new ChannelError(
          "The Whatnot variant changed. Check the listing before syncing.",
        );
      if (!l.variant_id)
        await this.db(
          sql`update public.whatnot_links set variant_id=${v.id} where product_id=${id} and lease=${lease}`,
        );
      if (
        l.published &&
        p.active &&
        (await this.api.merchandising(remote)).transaction_type !== "buy_it_now"
      )
        throw new ChannelError(
          "This product’s sale format changed. Restore Buy It Now to resume syncing.",
        );
      if (p.active && !matchesPrice(v.price, p.price_cents))
        await this.api.price(remote, v.id, p.price_cents);

      // last_qty is the shared baseline. Only send the local change. A Whatnot
      // sale is reflected once by the new balance, never again on order import.
      const before = v.inventory.available_quantity;
      const local = p.stock - l.deficit;
      const delta = p.active ? local - l.last_qty : -l.last_qty;
      const op = l.pending ?? {
        key: randomUUID(),
        base: l.last_qty,
        delta,
        archive: !p.active,
        before,
      };
      let after = before,
        correction = before - l.last_qty;
      if (l.pending || delta !== 0 || (!p.active && before !== 0)) {
        if (!l.pending) {
          const [saved] = await this
            .db(sql`update public.whatnot_links set pending=${JSON.stringify(op)}::jsonb
            where product_id=${id} and lease=${lease} returning product_id`);
          if (!saved) throw new ChannelError(pauseMessage);
        }
        const result = await this.api.change(v.id, op);
        const previous = result.previous_quantity ?? op.before;
        after = (await this.api.single(remote)).inventory.available_quantity;
        const shortfall = Math.max(0, -(previous + op.delta));
        correction = op.archive
          ? previous - op.base
          : after - (op.base + op.delta) - shortfall;
      }
      // Apply the remote difference to today's stock, keeping any intervening
      // local hold. A deficit is carried until a rejected checkout releases it.
      const [state] = await this.db<{
        stock: number;
        active: boolean;
        deficit: number;
        price_cents: number;
      }>(sql`
        with current_stock as (
          select id,stock+${correction}::int-${l.deficit}::int as balance from public.products where id=${id} for update
        ), adjusted as (
          update public.products p set stock=greatest(0,c.balance)
          from current_stock c where p.id=c.id and exists(select 1 from public.whatnot_links where product_id=p.id and lease=${lease})
          returning p.stock,p.active,p.price_cents,c.balance
        )
        update public.whatnot_links w set pending=null,last_qty=${after},deficit=greatest(0,-a.balance)
        from adjusted a where w.product_id=${id} and w.lease=${lease}
        returning a.stock,a.active,a.price_cents,w.deficit`);
      if (
        !state ||
        state.deficit > 0 ||
        state.active !== p.active ||
        state.price_cents !== p.price_cents ||
        (state.active ? state.stock : 0) !== after
      )
        throw new ChannelError(
          "Stock changed during sync. Recheck available stock and sync again.",
        );
      if (!l.published && state.active && after > 0) {
        await this.api.merchandise(remote);
        await this.db(
          sql`update public.whatnot_links set published=true where product_id=${id} and lease=${lease}`,
        );
      }
      await this.db(
        sql`update public.whatnot_links set lease=null,lease_until=null,problem=null,checked_at=now() where product_id=${id} and lease=${lease}`,
      );
    } catch (error) {
      await this.db(
        sql`update public.whatnot_links set lease=null,lease_until=null,problem=${message(error)},checked_at=now() where product_id=${id} and lease=${lease}`,
      );
      throw error;
    }
  }

  async importOrders(older = false) {
    await this.account();
    const { orders_cursor } = await this.preferences();
    if (older && !orders_cursor) return 0;
    try {
      const page = await this.api.orders(older ? orders_cursor : null);
      await this.saveOrders(page.data);
      await this
        .db(sql`update public.whatnot_settings set orders_at=now(),order_error=null,
        orders_cursor=case when ${older} or orders_cursor is null then ${page.next_cursor ?? null} else orders_cursor end`);
      return page.data.length;
    } catch (e) {
      await this.db(
        sql`update public.whatnot_settings set order_error=${message(e)}`,
      );
      throw e;
    }
  }
  async saveOrders(rows: RemoteOrder[]) {
    if (!rows.length) return;
    const summaries = rows.map((o) => ({
      id: o.id,
      status: o.status,
      total: o.amounts.total.amount,
      currency: o.amounts.total.currency,
      ordered_at: o.created_at,
      updated_at: o.updated_at,
    }));
    await this
      .db(sql`insert into public.whatnot_orders(id,status,total,currency,ordered_at,updated_at)
      select * from jsonb_to_recordset(${JSON.stringify(summaries)}::jsonb) as imported(id text,status text,total text,currency text,ordered_at timestamptz,updated_at timestamptz)
      on conflict (id) do update set status=excluded.status,total=excluded.total,currency=excluded.currency,updated_at=excluded.updated_at
      where whatnot_orders.updated_at is null or excluded.updated_at>=whatnot_orders.updated_at`);
  }
  async batch() {
    const links = await this.db<{
      product_id: string;
    }>(sql`select product_id from public.whatnot_links
      where lease_until is null or lease_until<now() order by checked_at asc nulls first limit 20`);
    let failed = 0,
      checked = 0;
    const started = Date.now();
    for (const { product_id } of links) {
      if (Date.now() - started > 35000) break;
      try {
        await this.sync(product_id);
      } catch {
        failed++;
      }
      checked++;
    }
    return { failed, checked };
  }
}
