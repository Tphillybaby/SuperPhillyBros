import { databaseConfigured, query, sql } from "@/lib/database";
import { inventoryStatement } from "@/lib/product-deletion";
import { requireSeller } from "@/lib/auth/server";
import {
  AdminStudio,
  SellerLogin,
  type Order,
} from "@/components/admin-studio";
import { demoProducts } from "@/lib/demo";
import type { Product } from "@/lib/types";
import { trackingEmailConfigured } from "@/lib/tracking-email";
import { getShippingCents } from "@/lib/shipping";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Seller Studio | Super Philly Bros",
  robots: { index: false, follow: false },
};
export default async function Admin() {
  if (!databaseConfigured())
    return (
      <AdminStudio
        products={demoProducts}
        orders={[]}
        demo
        email="Store preview"
        live={false}
      />
    );
  let account;
  try {
    account = await requireSeller();
  } catch (error) {
    return <SellerLogin reason={(error as Error).message} />;
  }
  const [products, orders, shipping] = await Promise.all([
    query<Product & { delete_version: string | null }>(inventoryStatement),
    query<Order>(
      sql`select o.*, coalesce((select json_agg(i) from public.order_items i where i.order_id = o.id), '[]'::json) as order_items from public.orders o order by o.created_at desc limit 200`,
    ),
    getShippingCents(),
  ]);
  return (
    <AdminStudio
      products={products}
      orders={orders}
      shippingCents={shipping}
      emailReady={trackingEmailConfigured()}
      demo={false}
      email={account.user.email}
      live={process.env.STORE_LIVE === "true"}
    />
  );
}
