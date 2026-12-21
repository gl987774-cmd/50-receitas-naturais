insert into public.products (
  slug,
  name,
  description,
  price_cents,
  currency,
  active,
  delivery_object_path
) values (
  'lista-de-compras-receitas',
  'Lista de Compras',
  'Lista organizada de ingredientes, locais para encontrar cada um e alternativas de compra.',
  1990,
  'BRL',
  false,
  'Lista-de-Compras-Receitas-Indigenas.pdf'
)
on conflict (slug) do update
  set name = excluded.name,
      description = excluded.description,
      price_cents = excluded.price_cents,
      currency = excluded.currency,
      delivery_object_path = excluded.delivery_object_path,
      updated_at = now();

create function public.create_pending_checkout_order(
  p_idempotency_key uuid,
  p_product_slug text,
  p_buyer_name text,
  p_buyer_email text,
  p_buyer_whatsapp text,
  p_payment_method text,
  p_include_order_bump boolean
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_product public.products%rowtype;
  v_order_bump public.products%rowtype;
  v_order public.orders%rowtype;
  v_order_id uuid;
  v_total_cents integer;
  v_order_has_bump boolean;
begin
  if p_payment_method not in ('pix', 'card') then
    raise exception 'invalid_payment_method';
  end if;

  if p_buyer_whatsapp is null
     or p_buyer_whatsapp !~ '^[+]55[1-9][0-9]{9,10}$' then
    raise exception 'invalid_buyer_whatsapp';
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

  v_total_cents := v_product.price_cents;
  if p_include_order_bump then
    if p_product_slug <> '50-remedios-naturais' then
      raise exception 'order_bump_not_available';
    end if;

    select *
      into v_order_bump
      from public.products
     where slug = 'lista-de-compras-receitas'
       and active = true
     for share;

    if not found or v_order_bump.delivery_object_path is null then
      raise exception 'product_not_available';
    end if;

    v_total_cents := v_total_cents + v_order_bump.price_cents;
  end if;

  select *
    into v_order
    from public.orders
   where idempotency_key = p_idempotency_key;

  if found then
    select exists (
      select 1
        from public.order_items
       where order_id = v_order.id
         and product_id = v_order_bump.id
    )
      into v_order_has_bump;

    if v_order.product_id is distinct from v_product.id
       or v_order.buyer_name is distinct from trim(p_buyer_name)
       or v_order.buyer_email is distinct from lower(trim(p_buyer_email))
       or v_order.buyer_whatsapp is distinct from p_buyer_whatsapp
       or v_order.payment_method is distinct from p_payment_method
       or v_order.total_cents is distinct from v_total_cents
       or v_order_has_bump is distinct from p_include_order_bump then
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
    buyer_whatsapp,
    total_cents,
    payment_method
  ) values (
    v_order_id,
    p_idempotency_key,
    v_order_id::text,
    v_product.id,
    trim(p_buyer_name),
    lower(trim(p_buyer_email)),
    p_buyer_whatsapp,
    v_total_cents,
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

  if p_include_order_bump then
    insert into public.order_items (
      order_id,
      product_id,
      product_name,
      quantity,
      unit_price_cents,
      line_total_cents
    ) values (
      v_order.id,
      v_order_bump.id,
      v_order_bump.name,
      1,
      v_order_bump.price_cents,
      v_order_bump.price_cents
    );
  end if;

  return v_order;
exception
  when unique_violation then
    select *
      into v_order
      from public.orders
     where idempotency_key = p_idempotency_key;

    if found then
      select exists (
        select 1
          from public.order_items
         where order_id = v_order.id
           and product_id = v_order_bump.id
      )
        into v_order_has_bump;

      if v_order.product_id is not distinct from v_product.id
         and v_order.buyer_name is not distinct from trim(p_buyer_name)
         and v_order.buyer_email is not distinct from lower(trim(p_buyer_email))
         and v_order.buyer_whatsapp is not distinct from p_buyer_whatsapp
         and v_order.payment_method is not distinct from p_payment_method
         and v_order.total_cents is not distinct from v_total_cents
         and v_order_has_bump is not distinct from p_include_order_bump then
        return v_order;
      end if;
    end if;

    raise;
end;
$$;

create or replace function public.create_pending_checkout_order(
  p_idempotency_key uuid,
  p_product_slug text,
  p_buyer_name text,
  p_buyer_email text,
  p_buyer_whatsapp text,
  p_payment_method text
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return public.create_pending_checkout_order(
    p_idempotency_key,
    p_product_slug,
    p_buyer_name,
    p_buyer_email,
    p_buyer_whatsapp,
    p_payment_method,
    false
  );
end;
$$;

revoke all on function public.create_pending_checkout_order(
  uuid,
  text,
  text,
  text,
  text,
  text,
  boolean
)
  from public, anon, authenticated;
grant execute on function public.create_pending_checkout_order(
  uuid,
  text,
  text,
  text,
  text,
  text,
  boolean
)
  to service_role;
revoke all on function public.create_pending_checkout_order(
  uuid,
  text,
  text,
  text,
  text,
  text
)
  from public, anon, authenticated;
grant execute on function public.create_pending_checkout_order(
  uuid,
  text,
  text,
  text,
  text,
  text
)
  to service_role;
