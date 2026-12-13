"use server";
import { pushChanges } from "@/lib/whatnot/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSeller } from "@/lib/auth/server";
import { deleteProductsStatement } from "@/lib/product-deletion";
import { query, sql } from "@/lib/database";
import { saveProductStatement } from "@/lib/product-save";
import { checkWhatnotInventory } from "@/lib/whatnot";
import { sendTrackingEmail } from "@/lib/tracking-email";
import { setShippingRate } from "@/lib/shipping";

export async function saveShippingRate(value: unknown) {
  await requireSeller();
  const cents = await setShippingRate(value);
  revalidatePath("/admin");
  return cents;
}

export async function testWhatnotConnection() {
  await requireSeller();
  return checkWhatnotInventory(process.env.WHATNOT_API_KEY);
}

export async function saveProduct(input: unknown) {
  await requireSeller();
  const statement = saveProductStatement(input);
  try {
    const [result] = await query<{ id: string }>(statement);
    if (!result) throw new Error("Product missing");
    revalidatePath("/");
    revalidatePath("/admin");
    revalidatePath("/products", "layout");
    pushChanges(result.id);
    return result;
  } catch {
    throw new Error(
      "The product could not be saved. Reload the product if inventory changed, check its fields, and choose a unique product URL.",
    );
  }
}
export async function archiveProduct(id: string) {
  await requireSeller();
  z.uuid().parse(id);
  await query(sql`update public.products set active=false where id=${id}`);
  pushChanges(id);
  revalidatePath("/");
  revalidatePath("/admin");
  revalidatePath("/products", "layout");
}
export async function deleteProducts(input: unknown) {
  await requireSeller();
  const deleted = await query<{ id: string }>(deleteProductsStatement(input));
  revalidatePath("/");
  revalidatePath("/admin");
  revalidatePath("/products", "layout");
  return deleted.map((p) => p.id);
}
export async function shipOrder(input: unknown) {
  await requireSeller();
  const p = z
    .object({
      id: z.uuid(),
      tracking: z.string().trim().min(3).max(100),
      carrier: z.string().trim().min(2).max(50),
    })
    .parse(input);
  try {
    await query(
      sql`select public.ship_order(${p.id}::uuid,${p.tracking},${p.carrier})`,
    );
  } catch {
    throw new Error(
      "Could not update shipment. Only paid orders can be shipped.",
    );
  }
  const message = await sendTrackingEmail(p.id);
  revalidatePath("/admin");
  return { message };
}
