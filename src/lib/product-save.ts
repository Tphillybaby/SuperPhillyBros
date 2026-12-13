import { sql } from "drizzle-orm";
import { productSchema } from "./validation";

// Save the preference with the publication itself so the database trigger
// sees it before any worker can claim a new Whatnot listing.
export function saveProductStatement(input: unknown) {
  const p = productSchema.parse(input);
  if (p.id) {
    return sql`update public.products set
      slug=${p.slug}, name=${p.name}, category=${p.category}, brand=${p.brand},
      price_cents=${p.price_cents}, stock=${p.stock}, condition=${p.condition},
      description=${p.description}, image_url=${p.image_url}, featured=${p.featured},
      active=${p.active}, details=${JSON.stringify(p.details)}::jsonb,
      skip_whatnot=coalesce(${p.skip_whatnot ?? null}::boolean, skip_whatnot)
      where id=${p.id} and stock=${p.expected_stock} returning id`;
  }
  return sql`insert into public.products
    (slug,name,category,brand,price_cents,stock,condition,description,image_url,featured,active,details,skip_whatnot)
    values (${p.slug},${p.name},${p.category},${p.brand},${p.price_cents},${p.stock},${p.condition},
      ${p.description},${p.image_url},${p.featured},${p.active},${JSON.stringify(p.details)}::jsonb,${p.skip_whatnot ?? false})
    returning id`;
}
