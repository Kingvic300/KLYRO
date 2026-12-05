-- A Connect app paying a Klyro user: the app funds Klyro's deposit account with this payout's memo,
-- and Klyro delivers the amount to the user's wallet.
create table klyro_payouts (
  id               text primary key,
  app_id           text not null references dev_apps (id),
  network          text not null,
  to_address       text not null,
  username         text,
  asset            text not null check (asset in ('XLM', 'USDC')),
  amount           text not null,
  deposit_memo     bigint not null unique default nextval('order_deposit_memo_seq'),
  status           text not null default 'awaiting_deposit',
  idempotency_key  text not null,
  customer_ref     text,
  metadata         jsonb,
  deposit_tx       text,
  delivered_tx     text,
  refund_tx        text,
  error            text,
  expires_at       timestamptz not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (app_id, idempotency_key)
);
create index klyro_payouts_open on klyro_payouts (expires_at) where status = 'awaiting_deposit';
