-- Requests to be paid in any listed coin on its own network, straight to the app's own address (service/connect/receives.ts).
create table app_receives (
  id               text primary key,
  app_id           text not null references dev_apps (id),
  customer_ref     text,
  idempotency_key  text not null,
  metadata         jsonb,
  chain            text not null,
  asset            text not null,
  amount           text not null,
  address          text not null,
  payer            text,
  status           text not null default 'awaiting_payment' check (status in ('awaiting_payment', 'confirming', 'paid', 'expired', 'cancelled')),
  tx_hash          text,
  submitted_at     timestamptz,
  paid_amount      text,
  paid_at          timestamptz,
  error            text,
  expires_at       timestamptz not null,
  checked_at       timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (app_id, idempotency_key)
);
create index app_receives_by_app on app_receives (app_id, created_at desc);
create index app_receives_open on app_receives (expires_at) where status in ('awaiting_payment', 'confirming');
-- One payment pays one request, whichever app asks.
create unique index app_receives_payment on app_receives (chain, tx_hash, address, asset) where tx_hash is not null;
