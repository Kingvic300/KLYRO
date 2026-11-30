-- Bills (airtime, data, electricity, TV) paid in USDC on Stellar, and the merchant registry.
create table bill_orders (
  id           text primary key,
  address      text not null,
  request_id   text not null unique references payment_requests (id),
  category     text not null,
  product_id   text not null,
  product_name text not null,
  customer_id  text not null,
  amount_ngn   integer not null check (amount_ngn > 0),
  amount_usdc  text not null,
  status       text not null default 'awaiting_payment' check (status in ('awaiting_payment', 'paid', 'delivered', 'failed', 'refunded')),
  token        text,
  provider_ref text,
  error        text,
  refund_tx    text,
  paid_by      text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index bill_orders_by_account on bill_orders (address, created_at desc);

create table merchants (
  id         text primary key,
  owner      text not null,
  address    text not null unique,
  name       text not null,
  category   text not null,
  website    text,
  logo_url   text,
  status     text not null default 'pending' check (status in ('pending', 'verified', 'rejected')),
  note       text,
  created_at timestamptz not null default now()
);
