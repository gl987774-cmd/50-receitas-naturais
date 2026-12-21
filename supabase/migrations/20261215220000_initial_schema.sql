create table public.products (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  description text not null default '',
  image_url text,
  price_cents integer not null check (price_cents > 0),
  original_price_cents integer check (
    original_price_cents is null or original_price_cents >= price_cents
  ),
  currency text not null default 'BRL' check (currency = 'BRL'),
  active boolean not null default false,
  delivery_object_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  public_token uuid not null unique default gen_random_uuid(),
  idempotency_key uuid not null unique,
  external_reference text not null unique,
  product_id uuid not null references public.products (id),
  buyer_name text not null,
  buyer_email text not null,
  currency text not null default 'BRL' check (currency = 'BRL'),
  total_cents integer not null check (total_cents > 0),
  payment_method text not null check (payment_method in ('pix', 'card')),
  status text not null default 'pending' check (
    status in ('pending', 'approved', 'rejected', 'cancelled', 'expired', 'refunded', 'failed')
  ),
  mp_order_id text unique,
  mp_status text,
  mp_status_detail text,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  product_id uuid not null references public.products (id),
  product_name text not null,
  quantity integer not null default 1 check (quantity > 0),
  unit_price_cents integer not null check (unit_price_cents > 0),
  line_total_cents integer not null check (line_total_cents > 0),
  created_at timestamptz not null default now()
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  payment_method text not null check (payment_method in ('pix', 'card')),
  mp_payment_id text unique,
  status text not null default 'pending' check (
    status in ('pending', 'approved', 'rejected', 'cancelled', 'expired', 'refunded', 'failed')
  ),
  status_detail text,
  amount_cents integer not null check (amount_cents > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.webhook_events (
  id text primary key,
  topic text not null,
  resource_id text not null,
  processed_at timestamptz,
  received_at timestamptz not null default now()
);

create table public.site_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

create table public.checkout_rate_limits (
  key_hash text not null,
  window_start timestamptz not null,
  request_count integer not null check (request_count > 0),
  primary key (key_hash, window_start)
);

insert into storage.buckets (id, name, public)
values ('digital-products', 'digital-products', false)
on conflict (id) do update set public = false;

create index orders_status_created_at_idx
  on public.orders (status, created_at desc);
create index orders_buyer_email_idx
  on public.orders (buyer_email);
create index payments_order_id_idx
  on public.payments (order_id);
create index checkout_rate_limits_window_start_idx
  on public.checkout_rate_limits (window_start);

alter table public.products enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.payments enable row level security;
alter table public.webhook_events enable row level security;
alter table public.site_settings enable row level security;
alter table public.checkout_rate_limits enable row level security;

insert into public.products (
  slug,
  name,
  description,
  price_cents,
  original_price_cents,
  active
) values (
  '50-remedios-naturais',
  '50 Remédios Naturais',
  'Material digital em PDF.',
  3490,
  9900,
  false
)
on conflict (slug) do nothing;

create or replace function public.create_pending_checkout_order(
  p_idempotency_key uuid,
  p_product_slug text,
  p_buyer_name text,
  p_buyer_email text,
  p_payment_method text
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_product public.products%rowtype;
  v_order public.orders%rowtype;
  v_order_id uuid;
begin
  if p_payment_method not in ('pix', 'card') then
    raise exception 'invalid_payment_method';
  end if;

  select *
    into v_product
    from public.products
   where slug = p_product_slug
     and active = true
   for share;

  if not found then
    raise exception 'product_not_available';
  end if;

  if v_product.delivery_object_path is null then
    raise exception 'product_not_deliverable';
  end if;

  select *
    into v_order
    from public.orders
   where idempotency_key = p_idempotency_key;

  if found then
    if v_order.product_id <> v_product.id
       or v_order.buyer_name <> trim(p_buyer_name)
       or v_order.buyer_email <> lower(trim(p_buyer_email))
       or v_order.payment_method <> p_payment_method then
      raise exception 'idempotency_key_conflict';
    end if;
    return v_order;
  end if;

  v_order_id := gen_random_uuid();

  insert into public.orders (
    id,
    idempotency_key,
    external_reference,
    product_id,
    buyer_name,
    buyer_email,
    total_cents,
    payment_method
  ) values (
    v_order_id,
    p_idempotency_key,
    v_order_id::text,
    v_product.id,
    trim(p_buyer_name),
    lower(trim(p_buyer_email)),
    v_product.price_cents,
    p_payment_method
  )
  returning * into v_order;

  insert into public.order_items (
    order_id,
    product_id,
    product_name,
    quantity,
    unit_price_cents,
    line_total_cents
  ) values (
    v_order.id,
    v_product.id,
    v_product.name,
    1,
    v_product.price_cents,
    v_product.price_cents
  );

  return v_order;
exception
  when unique_violation then
    select *
      into v_order
      from public.orders
     where idempotency_key = p_idempotency_key;

    if found
       and v_order.product_id = v_product.id
       and v_order.buyer_name = trim(p_buyer_name)
       and v_order.buyer_email = lower(trim(p_buyer_email))
       and v_order.payment_method = p_payment_method then
      return v_order;
    end if;

    raise;
end;
$$;

revoke all on function public.create_pending_checkout_order(uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_pending_checkout_order(uuid, text, text, text, text)
  to service_role;

create or replace function public.consume_checkout_rate_limit(
  p_key_hash text,
  p_max_requests integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_window_start timestamptz;
  v_request_count integer;
begin
  if p_max_requests < 1 or p_max_requests > 100
     or p_window_seconds < 1 or p_window_seconds > 3600 then
    raise exception 'invalid_rate_limit_configuration';
  end if;

  delete from public.checkout_rate_limits
   where window_start < now() - interval '1 day';

  v_window_start := to_timestamp(
    floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds
  );

  insert into public.checkout_rate_limits as rate_limit (
    key_hash,
    window_start,
    request_count
  )
  values (p_key_hash, v_window_start, 1)
  on conflict (key_hash, window_start)
  do update set request_count = rate_limit.request_count + 1
  returning request_count into v_request_count;

  return v_request_count <= p_max_requests;
end;
$$;

revoke all on function public.consume_checkout_rate_limit(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_checkout_rate_limit(text, integer, integer)
  to service_role;
