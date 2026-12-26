-- Connect apps: bills, swaps paid from a Klyro account, schedules a person approves, and reading an account that its owner shared.

-- A bill an app opened. It is paid either by its payment request (a Klyro account) or by the app's own deposit (deposit_memo).
alter table bill_orders add column app_id text references dev_apps (id);
alter table bill_orders add column app_customer_ref text;
alter table bill_orders add column idempotency_key text;
alter table bill_orders add column metadata jsonb;
alter table bill_orders add column deposit_memo bigint unique;
alter table bill_orders add column fee_usdc text;       -- Klyro's fee, only on a bill paid by deposit
alter table bill_orders add column deposit_tx text;     -- the app's payment to the deposit account
alter table bill_orders add column forwarded_tx text;   -- the same money moved to the account that pays the provider; set once, just before buying
alter table bill_orders add column expires_at timestamptz;
alter table bill_orders add column app_told text;       -- the last status its webhook carried
create unique index bill_orders_app_key on bill_orders (app_id, idempotency_key) where app_id is not null;
create index bill_orders_by_app on bill_orders (app_id, created_at desc) where app_id is not null;

-- A swap whose coin comes from a Klyro account: an ordinary order to another network, paid by a payment request.
alter table bridge_orders add column via_app_id text references dev_apps (id);
alter table app_swaps add column bridge_out_id text references bridge_orders (id);
alter table app_swaps add column pay_request_id text;
alter table app_swaps add column pay_amount text;
alter table app_swaps add column pay_fee text;
create index app_swaps_bridge_out on app_swaps (bridge_out_id) where bridge_out_id is not null;

-- Payments an app asks a person to approve once and Klyro then sends on time. Approving makes the stellar_recurring row.
create table app_schedules (
  id               text primary key,
  app_id           text not null references dev_apps (id),
  customer_ref     text,
  idempotency_key  text not null,
  metadata         jsonb,
  to_address       text not null,
  asset            text not null check (asset in ('XLM', 'USDC')),
  amount           text not null,
  every_secs       integer not null check (every_secs >= 3600),
  payments         integer not null check (payments between 1 and 720),
  label            text not null,
  status           text not null default 'awaiting_approval' check (status in ('awaiting_approval', 'active', 'completed', 'cancelled', 'expired')),
  address          text,
  recurring_id     text unique,
  runs             integer not null default 0,
  last_tx          text,
  last_error       text,
  approve_by       timestamptz not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (app_id, idempotency_key)
);
create index app_schedules_by_app on app_schedules (app_id, created_at desc);
create index app_schedules_open on app_schedules (approve_by) where status in ('awaiting_approval', 'active');

-- Apps an account's owner lets see its balance and payments. Taking it back deletes the row.
create table app_account_access (
  app_id      text not null references dev_apps (id),
  address     text not null,
  created_at  timestamptz not null default now(),
  primary key (app_id, address)
);
create index app_account_access_address on app_account_access (address);
