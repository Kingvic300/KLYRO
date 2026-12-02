-- Klyro Connect apps collecting naira from their users (through Linq), settled in USDC to the app.

-- Where an app's naira collections are paid out (a Stellar G with a USDC trustline, or a Klyro wallet).
alter table dev_apps add column settlement_address text;

-- An app's own end customers, verified with Linq once. The NIN is never stored.
create table connect_naira_customers (
  app_id        text not null references dev_apps (id) on delete cascade,
  customer_ref  text not null,
  linq_ref      text not null unique,
  first_name    text not null,
  last_name     text not null,
  email         text not null,
  phone         text not null,
  verified_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (app_id, customer_ref)
);

-- App orders share the onramp pipeline (and its rule that a payment is claimed by one order only).
alter table onramp_orders add column app_id text references dev_apps (id);
alter table onramp_orders add column app_customer_ref text;
alter table onramp_orders add column metadata jsonb;
alter table onramp_orders add column idempotency_key text;
create unique index onramp_orders_app_idem on onramp_orders (app_id, idempotency_key) where app_id is not null and idempotency_key is not null;
create index onramp_orders_by_app on onramp_orders (app_id, created_at desc) where app_id is not null;
