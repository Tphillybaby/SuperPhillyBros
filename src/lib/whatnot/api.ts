import { z } from "zod";
import type { Product } from "../types";

export class ChannelError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}
export function message(error: unknown) {
  return error instanceof ChannelError
    ? error.message
    : "Couldn’t verify Whatnot’s response. Refresh and check again.";
}

export const numericId = z.string().regex(/^[1-9][0-9]{0,18}$/);
const variantId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const amount = z.object({
  amount: z.string().regex(/^\d+(\.\d+)?$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
const moment = z.iso.datetime({ offset: true }).nullish();
const link = z
  .url()
  .refine((s) => s.startsWith("https://"))
  .nullish();
const variant = z.object({
  id: variantId,
  product_id: numericId,
  price: amount.nullable(),
  inventory: z.object({ available_quantity: z.int().nonnegative() }),
});
const profile = z.object({
  id: numericId,
  name: z.string().nullish(),
  active: z.boolean().nullish(),
  weight: z.object({ value: z.number(), unit: z.string() }).nullish(),
});
const product = z.object({
  id: numericId,
  title: z.string(),
  external_id: z.string().nullish(),
  dimension_profile: profile.nullish().catch(null),
});
const show = z.object({
  id: z.uuid(),
  title: z.string(),
  status: z.string(),
  scheduled_start_at: moment,
});
const order = z.object({
  id: numericId,
  status: z.string(),
  amounts: z.object({ total: amount }),
  created_at: moment,
  updated_at: moment,
});
const orderItem = z.object({
  id: numericId,
  order_id: numericId,
  quantity: z.int(),
  unit_price: amount,
  purchased_item: z.object({ title: z.string().nullish() }).nullish(),
  shipment_id: numericId.nullish(),
});
const shipment = z.object({
  id: numericId,
  status: z.string(),
  fulfillment_method: z.string(),
  required_actions: z.array(z.string()),
  tracking: z
    .object({
      tracking_code: z.string().nullish(),
      carrier: z.string().nullish(),
    })
    .nullish(),
  documents: z.object({ label_url: link, bundled_url: link }).nullish(),
  seller_paid_shipping_cost: amount.nullish(),
  url: link,
  ship_after: moment,
});
export type Shipment = z.infer<typeof shipment>;
export type Profile = z.infer<typeof profile>;
export type Show = z.infer<typeof show>;
export type RemoteProduct = z.infer<typeof product>;
export type RemoteOrder = z.infer<typeof order>;
export type OrderItem = z.infer<typeof orderItem>;
export type Change = {
  key: string;
  base: number;
  delta: number;
  archive: boolean;
};

// The profiles endpoint only returns seller-owned presets. Listings can also
// reference Whatnot's built-in profiles, which are valid for reuse by ID.
export function shippingProfiles(
  profiles: Profile[],
  products: RemoteProduct[],
) {
  const unique = new Map<string, Profile>();
  for (const item of [
    ...products.map((p) => p.dimension_profile),
    ...profiles,
  ]) {
    if (item && item.active !== false) unique.set(item.id, item);
  }
  return [...unique.values()].sort((a, b) =>
    (a.name ?? "").localeCompare(b.name ?? "", undefined, { numeric: true }),
  );
}

export function listingBody(p: Product, profileId: string) {
  const description = [p.condition, p.description].join("\n\n");
  if (!p.image_url.startsWith("https://") || description.length > 5000)
    throw new ChannelError(
      "Use an HTTPS photo and at most 5,000 characters including condition.",
    );
  // Whatnot taxonomy leaf IDs for Diecast Cars and Pokémon Cards.
  return {
    title: p.name,
    description,
    external_id: "spb:" + p.id,
    category: { id: p.category === "Diecast" ? "635" : "2" },
    dimension_profile: { id: numericId.parse(profileId) },
    media: [{ url: p.image_url, alt: p.name }],
  };
}

export class SellerApi {
  private nextRequest = 0;
  constructor(
    private key: string | undefined,
    private request: typeof fetch = fetch,
    private interval = 115,
  ) {}
  private async send<T>(
    path: string,
    schema: z.ZodType<T>,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const token = this.key?.trim();
    if (!token || !/^wn_pat_tk_\S+$/.test(token))
      throw new ChannelError("Check the Whatnot token in Vercel.");
    const start = Math.max(this.nextRequest, Date.now());
    this.nextRequest = start + this.interval;
    if (start > Date.now())
      await new Promise((resolve) => setTimeout(resolve, start - Date.now()));
    let response: Response;
    try {
      response = await this.request(
        "https://api.whatnot.com/seller-api/rest/v2" + path,
        {
          method,
          headers: {
            Authorization: "Bearer " + token,
            Accept: "application/json",
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        },
      );
    } catch {
      throw new ChannelError(
        "Whatnot didn’t confirm the request. Check its status before retrying.",
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      const s = response.status;
      const feature = path.startsWith("/merchandising")
        ? "merchandising"
        : path.startsWith("/shipments")
          ? "shipments"
          : path.startsWith("/orders")
            ? "orders"
            : path.startsWith("/shows")
              ? "shows"
              : "inventory";
      throw new ChannelError(
        s === 401
          ? "Whatnot rejected the token. Check its expiration."
          : s === 403
            ? "Check Whatnot’s " +
              (method === "GET" ? "read" : "write") +
              " permission for " +
              feature +
              "."
            : s === 429
              ? "Whatnot’s request limit was reached. Try again shortly."
              : s === 404
                ? "Whatnot couldn’t find this record. Check Seller Hub."
                : s === 422 && feature === "merchandising"
                  ? "Publishing needs a price, available stock, shipping profile and a processed photo. Check the draft in Seller Hub and retry."
                  : "Whatnot rejected the " +
                    feature +
                    " request (" +
                    s +
                    "). Check Seller Hub.",
        s,
      );
    }
    // Never pass arbitrary upstream payloads, credentials or error text to the browser.
    if (response.status === 204) return schema.parse(undefined);
    return schema.parse(await response.json());
  }
  private page<T>(path: string, item: z.ZodType<T>, cursor?: string | null) {
    return this.send(
      path +
        (path.includes("?") ? "&" : "?") +
        new URLSearchParams({ limit: "50", ...(cursor ? { cursor } : {}) }),
      z.object({ data: z.array(item), next_cursor: z.string().nullish() }),
    );
  }
  private async all<T>(path: string, item: z.ZodType<T>) {
    const rows: T[] = [];
    const cursors = new Set<string>();
    let cursor: string | null | undefined;
    do {
      if (cursor && (cursors.has(cursor) || cursors.size >= 50))
        throw new ChannelError(
          "Whatnot returned an incomplete list. Check Seller Hub.",
        );
      if (cursor) cursors.add(cursor);
      const page = await this.page(path, item, cursor);
      rows.push(...page.data);
      cursor = page.next_cursor;
      if (cursor && rows.length >= 2500)
        throw new ChannelError(
          "Too many results to verify safely. Check Seller Hub.",
        );
    } while (cursor);
    return rows;
  }
  me() {
    return this.send(
      "/users/me",
      z.object({
        id: z.string().min(1),
        username: z.string(),
        seller_currency: z.literal("USD"),
      }),
    );
  }
  profiles() {
    return this.all("/shipping/dimension_profiles", profile);
  }
  getProfile(id: string) {
    return this.send(
      "/shipping/dimension_profiles/" + numericId.parse(id),
      profile,
    );
  }
  products() {
    return this.all("/products", product);
  }
  create(p: Product, id: string) {
    return this.send("/products", product, "POST", listingBody(p, id));
  }
  async single(id: string) {
    const list = await this.page(
      "/products/" + numericId.parse(id) + "/variants",
      variant,
    );
    if (
      list.data.length !== 1 ||
      list.next_cursor ||
      list.data[0].product_id !== id
    )
      throw new ChannelError("Link a single-variant Whatnot product.");
    return list.data[0];
  }
  async price(id: string, v: string, cents: number) {
    const result = await this.send(
      "/products/" + numericId.parse(id) + "/variants",
      z.object({
        variants: z.array(variant),
        errors: z.array(z.unknown()).nullish(),
      }),
      "PATCH",
      {
        variants: [
          {
            id: variantId.parse(v),
            price: { amount: (cents / 100).toFixed(2), currency: "USD" },
          },
        ],
        allow_partial_updates: false,
      },
    );
    const updated = result.variants[0];
    if (
      result.errors?.length ||
      updated?.id !== v ||
      updated.product_id !== id ||
      !matchesPrice(updated.price, cents)
    )
      throw new ChannelError("Whatnot did not confirm the new price.");
  }
  async change(v: string, op: Change) {
    const result = await this.send(
      op.archive ? "/inventory/set" : "/inventory/adjust",
      z.object({
        results: z.array(
          z.object({
            variant_id: variantId,
            idempotency_key: z.string(),
            status: z.string(),
            previous_quantity: z.int().nullish(),
            new_quantity: z.int().nullish(),
            warnings: z.array(z.string()).optional(),
          }),
        ),
      }),
      "POST",
      {
        items: [
          {
            variant_id: variantId.parse(v),
            idempotency_key: op.key,
            ...(op.archive ? { quantity: 0 } : { delta: op.delta }),
          },
        ],
      },
    );
    const entry = result.results[0];
    if (
      entry?.variant_id !== v ||
      entry.idempotency_key !== op.key ||
      !["applied", "already_applied"].includes(entry.status)
    )
      throw new ChannelError(
        "Whatnot didn’t accept this stock change. Check that the variant is editable.",
      );
    return entry;
  }
  merchandising(id: string) {
    return this.send(
      "/merchandising/products/" + numericId.parse(id),
      z.object({
        transaction_type: z.string().nullable(),
        reserved_for_live: z.boolean(),
      }),
    );
  }
  async merchandise(id: string, showId?: string) {
    const result = await this.send(
      "/merchandising/products/" + numericId.parse(id),
      z.object({
        product_id: numericId,
        transaction_type: z.string().nullable(),
        reserved_for_live: z.boolean(),
      }),
      "POST",
      showId
        ? { shows: { strategy: "ADD", show_ids: [z.uuid().parse(showId)] } }
        : { transaction_type: "buy_it_now", reserve_for_live: false },
    );
    if (
      result.product_id !== id ||
      (!showId &&
        (result.transaction_type !== "buy_it_now" || result.reserved_for_live))
    )
      throw new ChannelError("Check the product’s sale format in Seller Hub.");
  }
  shows() {
    return this.all("/shows?status=scheduled&reverse=false", show);
  }
  show(id: string) {
    return this.send("/shows/" + z.uuid().parse(id), show);
  }
  orders(cursor?: string | null) {
    return this.page("/orders", order, cursor);
  }
  order(id: string) {
    return this.send("/orders/" + numericId.parse(id), order);
  }
  items(id: string) {
    return this.all("/orders/" + numericId.parse(id) + "/items", orderItem);
  }
  shipment(id: string) {
    return this.send("/shipments/" + numericId.parse(id), shipment);
  }
  shipmentItems(id: string) {
    return this.all(
      "/shipments/" + numericId.parse(id) + "/items",
      z.object({ order_item_id: numericId.nullish(), shipment_id: numericId }),
    );
  }
  async label(id: string) {
    const result = await this.send(
      "/shipments/" + numericId.parse(id) + "/generate_label",
      z.object({ shipment_id: numericId }),
      "POST",
    );
    if (result.shipment_id !== id)
      throw new ChannelError("Check the label request in Seller Hub.");
  }
  track(items: string[], carrier: string, code: string) {
    return this.send("/shipments/add_tracking_code", z.undefined(), "POST", {
      order_item_ids: z.array(numericId).min(1).max(100).parse(items),
      carrier,
      tracking_code: code,
    });
  }
}
export function matchesPrice(
  price: z.infer<typeof amount> | null,
  cents: number,
) {
  return price?.currency === "USD" && Number(price.amount) === cents / 100;
}
