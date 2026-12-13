-- Persist the choice on drafts. Only automatic publication is suppressed.
alter table public.products add column skip_whatnot boolean not null default false;

create or replace function public.queue_whatnot_listing() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.active and not new.skip_whatnot and (tg_op = 'INSERT' or not old.active) then
    insert into public.whatnot_links (product_id, profile)
      select new.id, profiles->>new.category from public.whatnot_settings
      where profiles->>new.category is not null and seller_id is not null
      on conflict do nothing;
  end if;
  return new;
end; $$;
