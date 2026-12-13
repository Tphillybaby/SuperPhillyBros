-- A separate seller ledger keeps marketplace orders out of Stripe reconciliation.
create table public.whatnot_settings (
  singleton boolean primary key default true check (singleton),
  seller_id text,
  profiles jsonb not null default '{}',
  orders_cursor text,
  orders_at timestamptz,
  next_poll timestamptz not null default now(),
  order_error text
);
insert into public.whatnot_settings default values;
create table public.whatnot_links (
  product_id uuid primary key references public.products(id) on delete restrict,
  profile text,
  remote_id text unique,
  variant_id text unique,
  published boolean not null default false,
  creating boolean not null default false,
  last_qty integer not null default 0,
  deficit integer not null default 0 check (deficit >= 0),
  pending jsonb,
  lease uuid,
  lease_until timestamptz,
  checked_at timestamptz,
  problem text
);
create table public.whatnot_orders (
  id text primary key,
  status text not null,
  total text not null,
  currency text not null,
  ordered_at timestamptz,
  updated_at timestamptz
);
create index whatnot_recent on public.whatnot_orders (ordered_at desc);
create table public.whatnot_holds (
  order_id uuid primary key references public.orders(id) on delete cascade
);
create table public.whatnot_dispatch (
  shipment_id text primary key,
  operation text not null,
  requested_at timestamptz not null default now()
);
alter table public.whatnot_links enable row level security;
alter table public.whatnot_settings enable row level security;
alter table public.whatnot_orders enable row level security;
alter table public.whatnot_holds enable row level security;
alter table public.whatnot_dispatch enable row level security;
revoke all on public.whatnot_links, public.whatnot_settings, public.whatnot_orders,
  public.whatnot_holds, public.whatnot_dispatch from public;
-- Only a new publication (including a draft becoming live) opts into defaults.
create function public.queue_whatnot_listing() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.active and (tg_op = 'INSERT' or not old.active) then
    insert into public.whatnot_links (product_id, profile)
      select new.id, profiles->>new.category from public.whatnot_settings
      where profiles->>new.category is not null and seller_id is not null
      on conflict do nothing;
  end if;
  return new;
end; $$;
create trigger queue_whatnot after insert or update of active on public.products
for each row execute function public.queue_whatnot_listing();
revoke all on function public.queue_whatnot_listing() from public;
