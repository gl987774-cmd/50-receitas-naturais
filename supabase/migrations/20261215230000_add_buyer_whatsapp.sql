alter table public.orders
  add column buyer_whatsapp text,
  add constraint orders_buyer_whatsapp_format_check check (
    buyer_whatsapp is null or buyer_whatsapp ~ '^[+]55[1-9][0-9]{9,10}$'
  );

update public.products
   set description = 'Reúne 50 preparações tradicionais, organizadas em 7 temas, mais um capítulo bônus com 8 receitas. Material digital em PDF.'
 where slug = '50-remedios-naturais'
   and description = 'Material digital em PDF.';

drop function if exists public.create_pending_checkout_order(uuid, text, text, text, text);

create function public.create_pending_checkout_order(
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
declare
  v_product public.products%rowtype;
  v_order public.orders%rowtype;
  v_order_id uuid;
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

  select *
    into v_order
    from public.orders
   where idempotency_key = p_idempotency_key;

  if found then
    if v_order.product_id is distinct from v_product.id
       or v_order.buyer_name is distinct from trim(p_buyer_name)
       or v_order.buyer_email is distinct from lower(trim(p_buyer_email))
       or v_order.buyer_whatsapp is distinct from p_buyer_whatsapp
       or v_order.payment_method is distinct from p_payment_method then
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
       and v_order.product_id is not distinct from v_product.id
       and v_order.buyer_name is not distinct from trim(p_buyer_name)
       and v_order.buyer_email is not distinct from lower(trim(p_buyer_email))
       and v_order.buyer_whatsapp is not distinct from p_buyer_whatsapp
       and v_order.payment_method is not distinct from p_payment_method then
      return v_order;
    end if;

    raise;
end;
$$;

revoke all on function public.create_pending_checkout_order(uuid, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_pending_checkout_order(uuid, text, text, text, text, text)
  to service_role;
