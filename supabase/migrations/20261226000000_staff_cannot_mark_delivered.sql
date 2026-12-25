-- Only an admin may mark an order as Delivered.
--
-- WHY
-- ---
-- Staff create and edit orders (RLS orders_insert / orders_update allow any
-- member; create_order / update_order from 20261119000100 accept staff), and
-- nothing stopped them from setting status 'Delivered'. The owner decided
-- that marking an order Delivered is an admin action.
--
-- WHAT
-- ----
--   public.orders_staff_cannot_mark_delivered(): BEFORE INSERT / UPDATE
--   trigger function on public.orders. When the request carries a signed-in
--   user (auth.uid() is not null) whose public.users.role is not 'admin', it
--   raises 42501 'Forbidden - Only an admin can mark an order as Delivered'
--   if:
--     - INSERT: the new row's status is 'Delivered';
--     - UPDATE: the status becomes 'Delivered' from anything else.
--   An order that is ALREADY Delivered may still be updated by staff: it may
--   stay Delivered (so editing comments, items or dates keeps working) or
--   move to another status. Staff cannot then move it back to Delivered.
--
-- Because it is a trigger, it covers every write path that carries the
-- caller's JWT: the SECURITY DEFINER functions create_order / update_order
-- (auth.uid() still reads the request's claims inside them), and direct
-- PostgREST inserts / updates from the browser client.
--
-- NOT COVERED (on purpose)
-- ------------------------
-- auth.uid() is null for the service role, migrations, backfills, seeds and
-- admin scripts, so they are unaffected. PATCH /api/orders/[id] writes with
-- the service role (src/lib/database.ts updateOrder); that route checks the
-- caller's role itself (src/lib/order-status.ts) and answers 403. The ledger
-- MCP does not write orders.
--
-- The WHEN clauses keep the trigger off every write that does not make an
-- order Delivered (and off the balance-only recalculation updates).
--
-- Idempotent (CREATE OR REPLACE, DROP TRIGGER IF EXISTS). One transaction.
-- Verify with supabase/tests/staff_cannot_mark_delivered_check.sql.

begin;

create or replace function public.orders_staff_cannot_mark_delivered()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_role text;
begin
  -- No signed-in user: service role, migrations, scripts. Not restricted.
  if v_uid is null then
    return new;
  end if;
  if new.status::text is distinct from 'Delivered' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status::text = 'Delivered' then
    return new;
  end if;

  select u.role into v_role from public.users u where u.id = v_uid;
  if v_role is distinct from 'admin' then
    raise exception 'Forbidden - Only an admin can mark an order as Delivered' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.orders_staff_cannot_mark_delivered() from public, anon, authenticated;

-- "trg_0b_" runs right after the business-scope guard (trg_0a_) and before
-- the balance and snapshot triggers.
drop trigger if exists trg_0b_staff_cannot_mark_delivered_ins on public.orders;
drop trigger if exists trg_0b_staff_cannot_mark_delivered_upd on public.orders;
create trigger trg_0b_staff_cannot_mark_delivered_ins before insert on public.orders
  for each row when (new.status::text = 'Delivered')
  execute function public.orders_staff_cannot_mark_delivered();
create trigger trg_0b_staff_cannot_mark_delivered_upd before update on public.orders
  for each row when (new.status::text = 'Delivered' and old.status::text is distinct from 'Delivered')
  execute function public.orders_staff_cannot_mark_delivered();

-- ---------------------------------------------------------------- self-check
do $$
declare
  t text;
begin
  foreach t in array array[
    'trg_0b_staff_cannot_mark_delivered_ins',
    'trg_0b_staff_cannot_mark_delivered_upd'
  ] loop
    if not exists (
      select 1 from pg_trigger
       where tgrelid = 'public.orders'::regclass and tgname = t and not tgisinternal and tgenabled <> 'D'
    ) then
      raise exception 'trigger % on public.orders is missing or disabled', t;
    end if;
  end loop;

  if not (select p.prosecdef from pg_proc p
           where p.oid = 'public.orders_staff_cannot_mark_delivered()'::regprocedure) then
    raise exception 'orders_staff_cannot_mark_delivered is not SECURITY DEFINER';
  end if;
  if has_function_privilege('authenticated', 'public.orders_staff_cannot_mark_delivered()', 'EXECUTE')
     or has_function_privilege('anon', 'public.orders_staff_cannot_mark_delivered()', 'EXECUTE') then
    raise exception 'orders_staff_cannot_mark_delivered is executable by a client role';
  end if;

  raise notice 'only admins can mark an order Delivered';
end;
$$;

commit;
