-- Self-contained check for 20261226000000_staff_cannot_mark_delivered.sql.
--
-- Runs in one transaction and ROLLS BACK: nothing it creates is kept.
-- Run as a role that can switch to `authenticated` (e.g. postgres in the SQL
-- editor or psql), against a database where the migration is applied. Same
-- fixtures as order_payment_functions_check.sql:
--   admin: refine-disposable-admin-20261119@arstudio.test
--   staff: refine-disposable-staff-20261119@arstudio.test
-- in the business named 'Ahsan Tariq Couture', using one of its customers.
--
-- Each "as user" step runs as `authenticated` with that user's JWT claims
-- (what PostgREST does for a browser request), then returns to the original
-- role. Every assertion raises a NOTICE; the first failure raises an exception.

begin;

do $$
declare
  c_admin_email constant text := 'refine-disposable-admin-20261119@arstudio.test';
  c_staff_email constant text := 'refine-disposable-staff-20261119@arstudio.test';
  c_business    constant text := 'Ahsan Tariq Couture';

  v_admin    uuid;
  v_staff    uuid;
  v_business uuid;
  v_customer uuid;
  v_order_id uuid;
  v_ok       boolean;
  v_today    date := (now() at time zone 'utc')::date;
  v_orig_role text := current_user;
begin
  -- ------------------------------------------------------------- fixtures
  select id into v_admin from public.users where email = c_admin_email;
  select id into v_staff from public.users where email = c_staff_email;
  select id into v_business from public.businesses where name = c_business;
  if v_admin is null or v_staff is null or v_business is null then
    raise exception 'fixtures missing: admin %, staff %, business %', v_admin, v_staff, v_business;
  end if;
  if (select role from public.users where id = v_admin) <> 'admin'
     or (select role from public.users where id = v_staff) <> 'staff' then
    raise exception 'fixture roles are wrong (expected admin and staff)';
  end if;
  select id into v_customer from public.customers where business_id = v_business order by created_at limit 1;
  if v_customer is null then raise exception 'no customer in %', c_business; end if;

  -- ------------------------------------------------------------- 1. staff create_order Delivered -> 42501
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.create_order(v_business,
      jsonb_build_object('customer_id', v_customer, 'booking_date', v_today, 'delivery_date', v_today,
                         'status', 'Delivered'),
      null, null);
    v_ok := false;
  exception when insufficient_privilege then
    v_ok := true;
  end;
  perform set_config('role', v_orig_role, true);
  if not v_ok then raise exception 'staff created a Delivered order through create_order'; end if;
  raise notice 'ok: staff cannot create a Delivered order (create_order)';

  -- ------------------------------------------------------------- 2. staff create_order In Process -> ok
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_order_id := (public.create_order(v_business,
    jsonb_build_object('customer_id', v_customer, 'booking_date', v_today, 'delivery_date', v_today,
                       'status', 'In Process', 'comments', 'delivered check'),
    null, null) ->> 'id')::uuid;
  perform set_config('role', v_orig_role, true);
  raise notice 'ok: staff created an In Process order %', v_order_id;

  -- ------------------------------------------------------------- 3. staff update_order -> Delivered: 42501
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.update_order(v_order_id, '{"status":"Delivered"}'::jsonb, null);
    v_ok := false;
  exception when insufficient_privilege then
    v_ok := true;
  end;
  perform set_config('role', v_orig_role, true);
  if not v_ok then raise exception 'staff marked an order Delivered through update_order'; end if;
  raise notice 'ok: staff cannot mark Delivered (update_order)';

  -- ------------------------------------------------------------- 4. staff direct UPDATE (PostgREST) -> 42501
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    update public.orders set status = 'Delivered' where id = v_order_id;
    v_ok := false;
  exception when insufficient_privilege then
    v_ok := true;
  end;
  perform set_config('role', v_orig_role, true);
  if not v_ok then raise exception 'staff marked an order Delivered with a direct update'; end if;
  raise notice 'ok: staff cannot mark Delivered (direct update)';

  -- ------------------------------------------------------------- 5. staff direct INSERT Delivered -> 42501
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    insert into public.orders (business_id, order_number, customer_id, booking_date, delivery_date, status)
    values (v_business, 'DLVCHK-' || substr(md5(random()::text), 1, 8), v_customer, v_today, v_today, 'Delivered');
    v_ok := false;
  exception when insufficient_privilege then
    v_ok := true;
  end;
  perform set_config('role', v_orig_role, true);
  if not v_ok then raise exception 'staff inserted a Delivered order directly'; end if;
  raise notice 'ok: staff cannot insert a Delivered order (direct insert)';

  if (select status::text from public.orders where id = v_order_id) <> 'In Process' then
    raise exception 'order status changed although every staff attempt failed';
  end if;

  -- ------------------------------------------------------------- 6. admin update_order -> Delivered: ok
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.update_order(v_order_id, '{"status":"Delivered"}'::jsonb, null);
  perform set_config('role', v_orig_role, true);
  if (select status::text from public.orders where id = v_order_id) <> 'Delivered' then
    raise exception 'admin could not mark the order Delivered';
  end if;
  raise notice 'ok: admin marks Delivered';

  -- ------------------------------------------------------------- 7. staff edits an already Delivered order
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.update_order(v_order_id, '{"status":"Delivered","comments":"edited by staff"}'::jsonb, null);
  update public.orders set comments = 'edited directly by staff' where id = v_order_id;
  perform set_config('role', v_orig_role, true);
  if (select comments from public.orders where id = v_order_id) <> 'edited directly by staff'
     or (select status::text from public.orders where id = v_order_id) <> 'Delivered' then
    raise exception 'staff could not edit an already Delivered order';
  end if;
  raise notice 'ok: staff can edit an already Delivered order (status kept)';

  -- ------------------------------------------------------------- 8. staff moves it away, then cannot move it back
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.update_order(v_order_id, '{"status":"In Process"}'::jsonb, null);
  begin
    perform public.update_order(v_order_id, '{"status":"Delivered"}'::jsonb, null);
    v_ok := false;
  exception when insufficient_privilege then
    v_ok := true;
  end;
  perform set_config('role', v_orig_role, true);
  if not v_ok then raise exception 'staff moved an order back to Delivered'; end if;
  if (select status::text from public.orders where id = v_order_id) <> 'In Process' then
    raise exception 'staff could not move a Delivered order to In Process';
  end if;
  raise notice 'ok: staff can move a Delivered order away, not back';

  -- ------------------------------------------------------------- 9. no JWT (service role / scripts): ok
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', v_orig_role, true);
  update public.orders set status = 'Delivered' where id = v_order_id;
  if (select status::text from public.orders where id = v_order_id) <> 'Delivered' then
    raise exception 'a write without a signed-in user was blocked';
  end if;
  raise notice 'ok: writes without a signed-in user (service role, scripts) are not restricted';

  raise notice 'all staff_cannot_mark_delivered checks passed';
end;
$$;

rollback;
