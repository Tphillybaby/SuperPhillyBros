import { sql } from "drizzle-orm";
import { z } from "zod";

// Keep PostgreSQL's full precision regardless of how the driver parses dates.
// A null version marks a listing as protected, including older and pending orders.
export const inventoryStatement = sql`
  select p.*, w.product_id is not null as whatnot_linked, case when not exists (
    select 1 from public.order_items i where i.product_id = p.id
  ) and w.product_id is null then to_char(p.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  end as delete_version
  from public.products p left join public.whatnot_links w on w.product_id=p.id
  order by p.created_at desc limit 500
`;

const selection = z
  .array(
    z.strictObject({ id: z.uuid(), version: z.iso.datetime({ precision: 6 }) }),
  )
  .min(1)
  .max(500)
  .refine((rows) => new Set(rows.map((p) => p.id)).size === rows.length);

export function deleteProductsStatement(input: unknown) {
  const rows = selection.parse(input);
  // Recheck the version and order history in the same statement as the delete.
  return sql`
    delete from public.products as p
    using jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
      as requested(id uuid, version timestamptz)
    where p.id = requested.id and p.updated_at = requested.version
      and not exists (
        select 1 from public.order_items i where i.product_id = p.id
      )
      and not exists (select 1 from public.whatnot_links w where w.product_id=p.id)
    returning p.id
  `;
}
