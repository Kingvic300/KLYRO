-- Swaps a Connect app opens for its users: any coin to any coin, from the user's own wallet through the bridge to the address
-- the app gives. Klyro only follows it, except into a Klyro account (bridge_in_id).
create table app_swaps (
  id               text primary key,
  app_id           text not null references dev_apps (id),
  customer_ref     text,
  idempotency_key  text not null,
  metadata         jsonb,
  from_chain       text not null,
  from_symbol      text not null,
  from_decimals    integer not null,
  amount_in        text not null,
  to_chain         text not null,
  to_symbol        text not null,
  to_decimals      integer not null,
  recipient        text not null,
  refund_to        text not null,
  expected_out     text not null,
  min_out          text not null,
  amount_out       text,
  usd_in           numeric,
  deposit_address  text not null,
  deposit_memo     text,
  status           text not null default 'awaiting_deposit' check (status in ('awaiting_deposit', 'processing', 'incomplete', 'completed', 'refunded', 'failed', 'expired', 'cancelled')),
  -- Set when the coin goes to a Klyro account: the bridge can't pay one, so Klyro's own receiving order credits it.
  bridge_in_id     text references bridge_in_orders (id),
  deposit_tx       text,
  delivered_tx     text,
  refund_tx        text,
  error            text,
  deadline         timestamptz not null,
  checked_at       timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (app_id, idempotency_key)
);
create unique index app_swaps_deposit on app_swaps (deposit_address, coalesce(deposit_memo, ''));
create index app_swaps_bridge_in on app_swaps (bridge_in_id) where bridge_in_id is not null;
create index app_swaps_by_app on app_swaps (app_id, created_at desc);
create index app_swaps_open on app_swaps (checked_at) where status in ('awaiting_deposit', 'processing', 'incomplete', 'expired', 'cancelled');
