"use server";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireSeller } from "@/lib/auth/server";
import { query, sql } from "@/lib/database";
import { channel } from "@/lib/whatnot/server";
import {
  ChannelError,
  message,
  numericId,
  shippingProfiles,
} from "@/lib/whatnot/api";
import {
  dispatch,
  dispatchInput,
  orderDetails,
} from "@/lib/whatnot/fulfillment";
import type { ImportedOrder, LinkRow } from "@/lib/whatnot/sync";

const command = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("profiles"),
    Diecast: numericId.nullable(),
    Pokémon: numericId.nullable(),
  }),
  z.strictObject({
    kind: z.literal("publish"),
    product: z.uuid(),
    profile: numericId,
  }),
  z.strictObject({
    kind: z.literal("link"),
    product: z.uuid(),
    remote: numericId,
  }),
  z.strictObject({ kind: z.literal("unlink"), product: z.uuid() }),
  z.strictObject({ kind: z.literal("sync"), product: z.uuid() }),
  z.strictObject({ kind: z.literal("refresh") }),
  z.strictObject({ kind: z.literal("older") }),
  z.strictObject({
    kind: z.literal("show"),
    product: z.uuid(),
    show: z.uuid(),
  }),
  ...dispatchInput.options,
]);
export type Command = z.infer<typeof command>;

export async function runWhatnot(input: Command) {
  await requireSeller();
  const parsed = command.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      message: "Check your selection and tracking information.",
    };
  const action = parsed.data;
  const seller = channel();
  try {
    await seller.account();
    let result = "Price and available stock checked.";
    switch (action.kind) {
      case "profiles": {
        const profiles: Record<string, string> = {};
        for (const category of ["Diecast", "Pokémon"] as const) {
          const profile = action[category];
          if (profile) {
            const found = await seller.api.getProfile(profile);
            if (found.id !== profile || found.active === false)
              throw new ChannelError("Choose an active shipping profile.");
            profiles[category] = profile;
          }
        }
        await query(
          sql`update public.whatnot_settings set profiles=${JSON.stringify(profiles)}::jsonb`,
        );
        result =
          "Preferences saved. Changes apply to future website publications.";
        break;
      }
      case "publish":
        await seller.queue(action.product, action.profile);
        result = "Published to your Whatnot shop as Buy It Now.";
        break;
      case "link":
        await seller.link(action.product, action.remote);
        result = "Linked. Website prices and shared quantities will now sync.";
        break;
      case "unlink":
        await seller.unlink(action.product);
        result = "Sync stopped. Both stores keep their own products.";
        break;
      case "sync":
        await seller.sync(action.product);
        break;
      case "refresh": {
        const { checked, failed } = await seller.batch();
        const count = await seller.importOrders();
        result =
          checked +
          " listings checked. " +
          count +
          " recent orders checked." +
          (failed ? " Review " + failed + " listing errors below." : "");
        break;
      }
      case "older":
        result = (await seller.importOrders(true)) + " older orders checked.";
        break;
      case "show": {
        const [l] = await query<{ remote_id: string }>(
          sql`select w.remote_id from public.whatnot_links w join public.products p on p.id=w.product_id where p.id=${action.product} and p.active and p.stock>0 and w.published and w.problem is null`,
        );
        if (!l)
          throw new ChannelError(
            "Choose a published, linked product with stock.",
          );
        const show = await seller.api.show(action.show);
        if (show.id !== action.show || show.status !== "scheduled")
          throw new ChannelError("Choose an upcoming show.");
        await seller.api.merchandise(l.remote_id, show.id);
        result =
          "Whatnot accepted the show assignment. Existing shows are unchanged.";
        break;
      }
      case "label":
      case "track":
        await dispatch(seller, action);
        result =
          action.kind === "label"
            ? "Label queued. Refresh this order to open it when ready."
            : "Tracking submitted. Refresh to check the new shipment.";
        break;
    }
    revalidatePath("/admin");
    return { ok: true, message: result };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export async function whatnotOrder(id: string) {
  await requireSeller();
  try {
    return { data: await orderDetails(channel(), numericId.parse(id)) };
  } catch (e) {
    return { error: message(e) };
  }
}

export async function whatnotDashboard() {
  await requireSeller();
  const seller = channel();
  const warnings: string[] = [];
  async function optional<T>(fn: () => Promise<T[]>) {
    try {
      return await fn();
    } catch (e) {
      warnings.push(message(e));
      return [] as T[];
    }
  }
  try {
    const { username } = await seller.account();
    const [prefs, links, orders, profiles, shows, remote] = await Promise.all([
      seller.preferences(),
      query<
        Pick<
          LinkRow,
          | "product_id"
          | "remote_id"
          | "published"
          | "last_qty"
          | "checked_at"
          | "problem"
        >
      >(
        sql`select product_id,remote_id,published,last_qty,checked_at,problem from public.whatnot_links`,
      ),
      query<ImportedOrder>(
        sql`select id,status,total,currency,ordered_at from public.whatnot_orders order by ordered_at desc nulls last limit 500`,
      ),
      optional(() => seller.api.profiles()),
      optional(() => seller.api.shows()),
      optional(() => seller.api.products()),
    ]);
    if (prefs.order_error) warnings.push(prefs.order_error);
    return {
      data: {
        username,
        settings: prefs.profiles,
        more: !!prefs.orders_cursor,
        ordersAt: prefs.orders_at,
        links,
        orders,
        profiles: shippingProfiles(profiles, remote),
        shows: shows.filter((s) => s.status === "scheduled"),
        remote: remote
          .filter((p) => !links.some((l) => l.remote_id === p.id))
          .map(({ id, title }) => ({ id, title })),
        warnings: [...new Set(warnings)],
      },
    };
  } catch (e) {
    return { error: message(e) };
  }
}
export type Dashboard = NonNullable<
  Awaited<ReturnType<typeof whatnotDashboard>>["data"]
>;
