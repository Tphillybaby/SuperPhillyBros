import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  deleteProductsStatement,
  inventoryStatement,
} from "../src/lib/product-deletion";

test("product deletion requires a bounded selection of unique, versioned IDs", () => {
  const row = { id: randomUUID(), version: "2026-01-01T00:00:00.123456Z" };
  for (const invalid of [
    null,
    [],
    [row, row],
    [row.id],
    [{ id: row.id }],
    [{ ...row, id: "*" }],
    [{ ...row, version: "today" }],
    [{ ...row, force: true }],
    Array.from({ length: 501 }, () => ({ ...row, id: randomUUID() })),
  ])
    assert.throws(() => deleteProductsStatement(invalid));
});

test("single and bulk deletes protect order history and stale inventory", async () => {
  const pg = new PGlite();
  try {
    const db = drizzle(pg);
    await pg.exec(
      readFileSync(
        new URL("../drizzle/0000_store.sql", import.meta.url),
        "utf8",
      ),
    );
    await pg.exec(
      readFileSync(
        new URL("../drizzle/0001_whatnot.sql", import.meta.url),
        "utf8",
      ),
    );
    const inventory = async (id: string) => {
      const { rows } = await db.execute<{
        id: string;
        delete_version: string | null;
      }>(inventoryStatement);
      const item = rows.find((p) => p.id === id);
      assert.ok(item);
      return item.delete_version;
    };
    const add = async (slug: string, active = true) => {
      const id = randomUUID();
      await pg.query(
        `insert into public.products(id, slug, name, category, price_cents, stock, condition, active, updated_at)
         values ($1, $2, $2, 'Diecast', 5000, 2, 'New', $3, '2026-01-01 01:00:00.123456+01')`,
        [id, slug, active],
      );
      const version = await inventory(id);
      assert.equal(version, "2026-01-01T00:00:00.123456Z");
      return { id, version };
    };
    const remove = async (...rows: Awaited<ReturnType<typeof add>>[]) =>
      (await db.execute<{ id: string }>(deleteProductsStatement(rows))).rows
        .map((r) => r.id)
        .sort();

    const single = await add("single");
    assert.deepEqual(await remove(single), [single.id]);
    assert.deepEqual(await remove(single), []);
    const draft = await add("draft", false);
    const active = await add("active");
    const stale = await add("edited");
    const held = await add("reserved");
    const other = await add("unselected");
    await pg.query("update public.products set name='New name' where id=$1", [
      stale.id,
    ]);
    const order = (
      await pg.query<{ id: string }>(
        "select public.reserve_order($1::jsonb, $2, $3) as id",
        [
          JSON.stringify([{ id: held.id, quantity: 1 }]),
          randomUUID(),
          "b".repeat(64),
        ],
      )
    ).rows[0];
    // Even a request with the current timestamp cannot override order protection.
    const snapshot = async () => {
      assert.equal(await inventory(held.id), null);
      const {
        rows: [row],
      } = await pg.query<{ version: string }>(
        `select to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as version
         from public.products where id=$1`,
        [held.id],
      );
      return { id: held.id, version: row.version };
    };
    assert.deepEqual(
      await remove(active, draft, stale, held),
      [active.id, draft.id].sort(),
    );
    assert.deepEqual(await remove(await snapshot()), []);
    await pg.query("select public.release_order($1)", [order.id]);
    assert.deepEqual(await remove(await snapshot()), []);
    assert.deepEqual(
      (await pg.query("select product_id from public.order_items")).rows,
      [{ product_id: held.id }],
    );
    assert.deepEqual(
      (await pg.query("select id, stock from public.products order by slug"))
        .rows,
      [stale, held, other].map((p) => ({ id: p.id, stock: 2 })),
    );
  } finally {
    await pg.close();
  }
});
