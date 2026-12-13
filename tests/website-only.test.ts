import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { saveProductStatement } from "../src/lib/product-save";
import { inventoryStatement } from "../src/lib/product-deletion";

test("Website only overrides automatic Whatnot listing per product, including drafts", async (t) => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  for (const name of ["0000_store", "0001_whatnot", "0002_website_only"])
    await pg.exec(
      readFileSync(
        new URL("../drizzle/" + name + ".sql", import.meta.url),
        "utf8",
      ),
    );
  await pg.exec(
    `update public.whatnot_settings set seller_id='42', profiles='{"Diecast":"9","Pokémon":"10"}'`,
  );
  const listing = {
    name: "Test collectible",
    slug: "one",
    category: "Diecast",
    brand: "Hot Wheels",
    stock: 3,
    price_cents: 1800,
    condition: "New",
    description: "Sealed on the card.",
    image_url: "https://example.org/photo.jpg",
    featured: false,
    active: true,
    details: {},
  };
  const save = async (changes: Record<string, unknown>) => {
    const result = await db.execute<{ id: string }>(
      saveProductStatement({ ...listing, ...changes }),
    );
    assert.equal(result.rows.length, 1);
    return result.rows[0].id;
  };
  const check = async (
    id: string,
    active: boolean,
    skip: boolean,
    linked: boolean,
  ) => {
    const product = (await db.execute(inventoryStatement)).rows.find(
      (p) => p.id === id,
    );
    assert.ok(product);
    assert.equal(product.active, active);
    assert.equal(product.skip_whatnot, skip);
    assert.equal(product.whatnot_linked, linked);
    assert.equal(product.delete_version === null, linked);
  };
  await t.test(
    "checked direct publication stays on the website, unchecked follows its category",
    async () => {
      const one = await save({ skip_whatnot: true });
      await check(one, true, true, false);
      const two = await save({ slug: "two", skip_whatnot: false });
      await check(two, true, false, true);
      const three = await save({ slug: "three", category: "Pokémon" });
      await check(three, true, false, true);
      assert.throws(() =>
        saveProductStatement({ ...listing, skip_whatnot: "false" }),
      );
    },
  );
  await t.test(
    "draft opt-out persists through edits and republishing until cleared",
    async () => {
      const base = { slug: "draft", category: "Pokémon" };
      const id = await save({ ...base, active: false, skip_whatnot: true });
      const edit = { ...base, id, expected_stock: 3 };
      await check(id, false, true, false);
      await save({ ...edit, active: true });
      await check(id, true, true, false);
      await save({ ...edit, active: false, skip_whatnot: true });
      await save({ ...edit, active: true, skip_whatnot: true });
      await check(id, true, true, false);
      await save({ ...edit, active: false });
      await save({ ...edit, active: true, skip_whatnot: false });
      await check(id, true, false, true);
    },
  );
  await t.test(
    "a seller can opt out on the same save that publishes a draft",
    async () => {
      const id = await save({ slug: "last-minute", active: false });
      await save({
        id,
        slug: "last-minute",
        expected_stock: 3,
        active: true,
        skip_whatnot: true,
      });
      await check(id, true, true, false);
    },
  );
});
