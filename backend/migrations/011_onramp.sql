-- Buying USDC with naira for a Klyro account on Stellar, through Linq (B2B onramp).

-- One Linq customer per Klyro account. The NIN is sent to Linq and never stored here.
create table linq_customers (
  address       text primary key,
  customer_ref  text not null unique,
  first_name    text not null,
  last_name     text not null,
  email         text not null,
  phone         text not null,
  verified_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table onramp_orders (
  id                text primary key,
  address           text not null,
  network           text not null,
  customer_ref      text not null,
  linq_order_id     text unique,
  amount_usdc       text not null,
  fee_usdc          text not null,
  deliver_usdc      text not null,
  amount_ngn        text not null,
  linq_fee_ngn      text,
  rate              text not null,
  pay_bank          text not null,
  pay_account       text not null,
  pay_account_name  text not null,
  expires_at        timestamptz not null,
  status            text not null default 'awaiting_payment' check (status in ('awaiting_payment', 'processing', 'received', 'delivered', 'failed', 'expired', 'refunding', 'refunded')),
  linq_status       text,
  received_tx       text unique,
  delivered_tx      text,
  error             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index onramp_orders_by_account on onramp_orders (address, created_at desc);
create index onramp_orders_open on onramp_orders (status) where status in ('awaiting_payment', 'processing', 'received', 'refunding');
