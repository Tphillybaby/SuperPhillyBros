import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { SellerApi, ChannelError } from "../src/lib/whatnot/api";
import { WhatnotSync, type ReadRows } from "../src/lib/whatnot/sync";
import { dispatch, orderDetails } from "../src/lib/whatnot/fulfillment";
import { inventoryStatement } from "../src/lib/product-deletion";

test("Whatnot production-shaped flows with isolated PostgreSQL and mocked HTTP", async (t) => {
  const pg = new PGlite();
  t.after(() => pg.close());
  for (const migration of ["0000_store", "0001_whatnot"])
    await pg.exec(
      readFileSync(
        new URL("../drizzle/" + migration + ".sql", import.meta.url),
        "utf8",
      ),
    );
  const orm = drizzle(pg);
  const db: ReadRows = async <T extends Record<string, unknown>>(
    s: Parameters<ReadRows>[0],
  ) => (await orm.execute<T>(s)).rows as T[];
  const id = randomUUID(),
    other = randomUUID(),
    variant = randomUUID(),
    show = randomUUID();
  const insert = async (key: string, active: boolean) =>
    db(sql`insert into public.products(id,slug,name,category,price_cents,stock,condition,description,image_url,active)
values(${key},${key},'Hot Wheels','Diecast',6485,10,'New','Mint card','https://shop.test/image.jpg',${active})`);
  const local = async () =>
    Number(
      (await db(sql`select stock from public.products where id=${id}`))[0]
        .stock,
    );
  const writes: { path: string; body: any }[] = [];
  const keys = new Map<string, object>();
  let stock = 0,
    price: null | { currency: string; amount: string } = null,
    failAfterWrite = false,
    publishFails = true,
    seller = "34",
    multi = false,
    creates = 0;
  const getVariant = () => ({
    id: variant,
    product_id: "12",
    price,
    inventory: { available_quantity: stock },
  });
  const total = { amount: "64.85", currency: "USD" };
  const order = {
    id: "61",
    status: "pending_fulfillment",
    amounts: { total },
    buyer: { username: "private buyer" },
    created_at: "2026-10-12T20:00:00.000Z",
    updated_at: "2026-10-12T20:00:00.000Z",
  };
  const request: typeof fetch = async (url, init) => {
    const u = new URL(String(url));
    assert.equal(u.origin, "https://api.whatnot.com");
    assert.equal(init?.redirect, "error");
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      "Bearer wn_pat_tk_fixture",
    );
    const path = u.pathname.replace("/seller-api/rest/v2", ""),
      body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const json = (data: unknown, status = 200) =>
      Response.json(data, { status });
    const page = (...data: unknown[]) => json({ data, next_cursor: null });
    if (init?.method !== "GET") writes.push({ path, body });
    switch (path) {
      case "/users/me":
        return json({ id: seller, username: "store", seller_currency: "USD" });
      case "/shipping/dimension_profiles/9":
        return json({ id: "9", name: "Cars", active: true });
      case "/products":
        if (!body)
          return u.searchParams.has("cursor")
            ? page()
            : json({ data: [], next_cursor: "next + id" });
        creates++;
        return json({ ...body, id: "12" }, 201);
      case "/products/12/variants":
        if (body) {
          price = body.variants[0].price;
          return json({ variants: [getVariant()] }, 207);
        }
        return multi ? page(getVariant(), getVariant()) : page(getVariant());
      case "/inventory/adjust":
      case "/inventory/set": {
        const item = body.items[0],
          key = item.idempotency_key;
        if (keys.has(key))
          return json(
            { results: [{ ...keys.get(key), status: "already_applied" }] },
            207,
          );
        const previous = stock;
        stock = item.quantity ?? Math.max(0, stock + item.delta);
        const result = {
          ...item,
          previous_quantity: previous,
          new_quantity: stock,
          status: "applied",
        };
        keys.set(key, result);
        if (failAfterWrite) {
          failAfterWrite = false;
          throw new Error("ambiguous");
        }
        return json({ results: [result] }, 207);
      }
      case "/merchandising/products/12":
        if (publishFails && body) {
          publishFails = false;
          return json({ secret: "not for clients" }, 422);
        }
        return json({
          product_id: "12",
          transaction_type: "buy_it_now",
          reserved_for_live: false,
        });
      case "/orders":
        return page(order);
      case "/orders/61":
        return json(order);
      case "/orders/61/items":
        return page({
          id: "91",
          order_id: "61",
          unit_price: total,
          quantity: 1,
          shipment_id: "88",
          purchased_item: { title: "Hot Wheels" },
        });
      case "/shipments/88":
        return json({
          id: "88",
          status: "created",
          fulfillment_method: "shipping",
          required_actions: [],
          recipient: { username: "private buyer" },
        });
      case "/shipments/88/items":
        return page({ order_item_id: "91", shipment_id: "88" });
      case "/shipments/88/generate_label":
        return json({ shipment_id: "88" });
      case "/shipments/add_tracking_code":
        return new Response(null, { status: 204 });
      default:
        throw new Error("unexpected URL");
    }
  };
  const api = new SellerApi("wn_pat_tk_fixture", request, 0);
  const channel = new WhatnotSync(db, api);
  await insert(other, true);
  await channel.account();
  await db(sql`update public.whatnot_settings set profiles='{"Diecast":"9"}'`);
  await insert(id, false);
  assert.equal((await db(sql`select * from public.whatnot_links`)).length, 0);
  await db(sql`update public.products set active=true where id=${id}`);
  assert.equal((await db(sql`select * from public.whatnot_links`)).length, 1);
  await assert.rejects(channel.sync(id), /processed photo/);
  await channel.sync(id);
  assert.equal(creates, 1);
  assert.equal(writes[0].body.category.id, "635");
  assert.equal(writes[0].body.dimension_profile.id, "9");
  assert.equal(writes[0].body.external_id, "spb:" + id);
  assert.equal(writes[0].body.media[0].url, "https://shop.test/image.jpg");
  assert.deepEqual(price, total);
  assert.equal(stock, 10);
  assert.equal(
    (await db(inventoryStatement)).find((p) => p.id === id)?.delete_version,
    null,
  );
  await t.test(
    "add to a show without resetting other assignments",
    async () => {
      await api.merchandise("12", show);
      assert.deepEqual(writes.at(-1)?.body, {
        shows: { strategy: "ADD", show_ids: [show] },
      });
    },
  );
  await t.test(
    "combine simultaneous sales, price changes and retries without double deduction",
    async () => {
      stock -= 3;
      await db(
        sql`update public.products set stock=stock-2,price_cents=5999 where id=${id}`,
      );
      failAfterWrite = true;
      await assert.rejects(channel.sync(id), ChannelError);
      assert.equal(stock, 5);
      await channel.sync(id);
      assert.equal(await local(), 5);
      assert.equal(stock, 5);
      assert.deepEqual(price, { currency: "USD", amount: "59.99" });
      const length = writes.length;
      await channel.sync(id);
      assert.equal(writes.length, length);
    },
  );
  await t.test(
    "a remote sale can exhaust inventory while a website checkout holds units",
    async () => {
      stock = 0;
      await db(sql`update public.products set stock=stock-1 where id=${id}`);
      await assert.rejects(channel.sync(id), /Stock changed/);
      await db(sql`update public.products set stock=stock+1 where id=${id}`);
      await channel.sync(id);
      assert.equal(await local(), 0);
      assert.equal(stock, 0);
    },
  );
  await t.test(
    "a released checkout returns exactly its units and archiving keeps local stock",
    async () => {
      await db(sql`update public.products set stock=3 where id=${id}`);
      await channel.sync(id);
      const [receipt] = await db(
        sql`select public.reserve_order(${JSON.stringify([{ id, quantity: 1 }])}::jsonb,gen_random_uuid(),repeat('a',64)) as id`,
      );
      await channel.sync(id);
      assert.equal(stock, 2);
      await db(sql`select public.release_order(${receipt.id}::uuid)`);
      await channel.sync(id);
      assert.equal(stock, 3);
      await db(sql`update public.products set active=false where id=${id}`);
      await channel.sync(id);
      assert.equal(stock, 0);
      assert.equal(await local(), 3);
      await db(sql`update public.products set active=true where id=${id}`);
      await channel.sync(id);
      assert.equal(stock, 3);
    },
  );
  await t.test(
    "a repeated order import is private and never changes stock or Stripe orders",
    async () => {
      await channel.importOrders();
      await channel.importOrders();
      const stored = await db(sql`select * from public.whatnot_orders`);
      assert.equal(stored.length, 1);
      assert.ok(!JSON.stringify(stored).includes("private buyer"));
      assert.equal(await local(), 3);
      const detail = await orderDetails(channel, "61");
      assert.ok(!JSON.stringify(detail).includes("private buyer"));
      assert.equal(detail.items.length, 1);
    },
  );
  await t.test("shipment ownership and duplicate label requests", async () => {
    await assert.rejects(
      dispatch(channel, { kind: "label", order: "61", shipment: "89" }),
    );
    await dispatch(channel, { kind: "label", order: "61", shipment: "88" });
    await assert.rejects(
      dispatch(channel, { kind: "label", order: "61", shipment: "88" }),
    );
    assert.equal(
      writes.filter((x) => x.path.endsWith("generate_label")).length,
      1,
    );
    await db(sql`delete from public.whatnot_dispatch`);
    await dispatch(channel, {
      kind: "track",
      order: "61",
      shipment: "88",
      carrier: "usps",
      code: "TEST12345",
    });
    assert.deepEqual(writes.at(-1)?.body, {
      carrier: "usps",
      order_item_ids: ["91"],
      tracking_code: "TEST12345",
    });
  });
  await t.test("account, shared link and variant guards", async () => {
    const count = writes.length;
    multi = true;
    await assert.rejects(channel.sync(id), /single-variant/);
    multi = false;
    await assert.rejects(channel.link(other, "12"), /Match the website/);
    seller = "55";
    await assert.rejects(
      new WhatnotSync(db, api).sync(id),
      /different Whatnot/,
    );
    assert.equal(writes.length, count);
    seller = "34";
  });
  await t.test(
    "release an archived link only after zero stock is verified",
    async () => {
      await assert.rejects(channel.unlink(id));
      await db(sql`update public.products set active=false where id=${id}`);
      await assert.rejects(channel.unlink(id));
      await channel.sync(id);
      assert.equal(stock, 0);
      await channel.unlink(id);
      assert.equal(
        (await db(sql`select * from public.whatnot_links`)).length,
        0,
      );
      assert.equal(await local(), 3);
      await db(
        sql`update public.products set stock=0,price_cents=5999 where id=${other}`,
      );
      await channel.link(other, "12");
      stock = 4;
      await channel.sync(other);
      assert.equal(
        (await db(sql`select stock from public.products where id=${other}`))[0]
          .stock,
        4,
      );
    },
  );
});

test("only the trusted scheduler can trigger a background sync", async () => {
  const { trustedSchedule } = await import("../src/lib/whatnot/scheduler");
  const { SignJWT, generateKeyPair } = await import("jose");
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const sign = async (extra: Record<string, unknown>) =>
    "Bearer " +
    (await new SignJWT({
      repository_id: "1366561402",
      ref: "refs/heads/main",
      event_name: "schedule",
      workflow_ref:
        "Tphillybaby/SuperPhillyBros/.github/workflows/whatnot.yml@refs/heads/main",
      ...extra,
    })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuedAt()
      .setExpirationTime("4m")
      .setIssuer("https://token.actions.githubusercontent.com")
      .setAudience("https://superphillybros.com/api/cron/whatnot")
      .sign(privateKey));
  const keys = async () => publicKey;
  assert.equal(await trustedSchedule(null, keys), false);
  assert.equal(await trustedSchedule(await sign({}), keys), true);
  for (const claim of [
    { repository_id: "1" },
    { ref: "refs/heads/fork" },
    { event_name: "pull_request" },
    { workflow_ref: "different" },
  ])
    assert.equal(await trustedSchedule(await sign(claim), keys), false);
});

test("combine active seller and Whatnot profiles without duplicates", async () => {
  const { shippingProfiles } = await import("../src/lib/whatnot/api");
  const presets = shippingProfiles(
    [{ id: "2", name: "Custom" }],
    [
      { id: "10", title: "One", dimension_profile: { id: "1", name: "4 oz" } },
      { id: "11", title: "Two", dimension_profile: { id: "1", name: "4 oz" } },
      {
        id: "12",
        title: "Three",
        dimension_profile: { id: "3", name: "8 oz", active: false },
      },
      { id: "13", title: "Four", dimension_profile: { id: "2", name: "Old" } },
    ],
  );
  assert.deepEqual(
    presets.map((p) => p.name),
    ["4 oz", "Custom"],
  );
});
