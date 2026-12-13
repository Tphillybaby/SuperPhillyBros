import test from "node:test";
import assert from "node:assert/strict";
import { checkWhatnotInventory } from "../src/lib/whatnot";

const token = "wn_pat_tk_test_fixture";
test("Whatnot setup skips missing and malformed credentials", async () => {
  let requests = 0;
  for (const key of [
    undefined,
    " ",
    "not-a-key",
    "Bearer " + token,
    token + "\nextra",
  ]) {
    const result = await checkWhatnotInventory(key, async () => {
      requests++;
      return Response.json({});
    });
    assert.equal(result.ok, false);
  }
  assert.equal(requests, 0);
});

test("Whatnot check reads products with the token only in the auth header", async () => {
  const result = await checkWhatnotInventory(
    " " + token + "\n",
    async (url, options) => {
      assert.equal(url, "https://api.whatnot.com/seller-api/rest/v2/products");
      assert.equal(options?.method, "GET");
      assert.equal(options?.cache, "no-store");
      assert.equal(options?.redirect, "error");
      assert.ok(options?.signal);
      assert.equal(
        new Headers(options.headers).get("authorization"),
        "Bearer " + token,
      );
      return Response.json({ data: [{ title: "Private listing" }] });
    },
  );
  assert.equal(result.ok, true);
  assert.doesNotMatch(JSON.stringify(result), /Private listing|wn_pat_tk_/);
});

test("Whatnot failures are actionable and never expose upstream errors", async () => {
  for (const [status, message] of [
    [401, /expired/],
    [403, /Read inventory/],
    [429, /limiting/],
    [500, /try again/i],
  ] as const) {
    const result = await checkWhatnotInventory(
      token,
      async () => new Response(token, { status }),
    );
    assert.equal(result.ok, false);
    assert.match(result.message, message);
    assert.ok(!JSON.stringify(result).includes(token));
  }
  for (const response of [
    new Response("Please sign in"),
    Response.json({ error: token }),
    Response.json({ errors: [token] }),
    new Response("invalid", {
      headers: { "Content-Type": "application/json" },
    }),
    null,
  ]) {
    const result = await checkWhatnotInventory(token, async () => {
      if (!response) throw new Error(token);
      return response;
    });
    assert.equal(result.ok, false);
    assert.ok(!JSON.stringify(result).includes(token));
  }
});
