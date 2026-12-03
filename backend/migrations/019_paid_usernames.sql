-- Usernames are paid for a year at a time (USERNAME_PRICE_USDC, paid to Klyro). A name that is not
-- renewed stays with its wallet for a 30-day grace period, then anyone may buy it.
alter table stellar_usernames add column expires_at timestamptz not null default now() + interval '1 year';

create table username_orders (
  id          text primary key,
  address     text not null,
  name        text not null,
  -- 'buy' a new name (replacing the wallet's current one) or 'renew' the current one.
  kind        text not null check (kind in ('buy', 'renew')),
  price_usdc  text not null,
  request_id  text not null unique references payment_requests (id),
  status      text not null default 'awaiting_payment' check (status in ('awaiting_payment', 'granted', 'refunded', 'failed')),
  paid_by     text,
  refund_tx   text,
  error       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index username_orders_open on username_orders (name) where status = 'awaiting_payment';
